import { put as putWithToken, upload } from "@vercel/blob/client";
import { collectLocalPhotos, hasAssetRefs, restoreReportPhotos, slimReportForCloud, type AssetBackend } from "./cloud-assets";
import { SESSION_ID, getDeviceName, getSyncMeta, setSyncMeta } from "./sync-meta";

/** Bumped when the cloud data layout changes; the server refuses writes from older tabs. */
export const CLIENT_VERSION = 3;
/** Saved copies kept per report (the current one plus older ones that can be restored). */
export const MAX_REPORT_VERSIONS = 5;
/** Rejected "this computer was out of date" copies kept per report. */
export const MAX_CONFLICT_VERSIONS = 5;
/** One editing session keeps at most one saved copy per this many milliseconds. */
export const VERSION_SLOT_MS = 15 * 60 * 1000;

export interface ReportVersion {
  path: string;
  savedAt: string;
  revision: number;
  by?: string;
  session?: string;
  slotStart?: string;
  size?: number;
  /** A copy that was NOT accepted as the current report because the cloud already held newer work. */
  conflict?: boolean;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Thrown when this computer's copy of a report is based on an older revision than the cloud's. */
export class ReportConflictError extends Error {
  entry: any;
  constructor(entry: any) {
    super("This report was changed on another computer after it was opened here.");
    this.entry = entry;
  }
}

export interface CloudStatus {
  available: boolean;
  enabled: boolean;
  authenticated: boolean;
}

export interface WorkspaceDocument {
  id: string;
  name: string;
  pathname: string;
  contentType: string;
  size: number;
  uploadedAt: string;
}

export interface CloudWorkspace {
  version: 1;
  reports: any[];
  documents: WorkspaceDocument[];
  branding: Record<string, any>;
  updatedAt: string;
  /** Identifies the exact copy that was loaded; required to write it back. */
  etag?: string;
}

const emptyWorkspace = (): CloudWorkspace => ({
  version: 1,
  reports: [],
  documents: [],
  branding: {},
  updatedAt: new Date(0).toISOString(),
});

const apiJson = async <T,>(url: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      "x-proofit-client": String(CLIENT_VERSION),
      ...(init?.headers || {}),
    },
  });
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new ApiError(body?.error || `Request failed (${response.status}).`, response.status, body?.code);
  return body as T;
};

let cloudEverEnabled = false;
let statusCache: { value: CloudStatus; expiresAt: number } | null = null;

export const getCloudStatus = async (force = false): Promise<CloudStatus> => {
  if (!force && statusCache && statusCache.expiresAt > Date.now()) return statusCache.value;

  try {
    const response = await fetch("/api/auth/status", { credentials: "same-origin", cache: "no-store" });
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok || !contentType.includes("application/json")) {
      return { available: false, enabled: false, authenticated: false };
    }
    const body = await response.json();
    const value = {
      available: true,
      enabled: Boolean(body.enabled),
      authenticated: Boolean(body.authenticated),
    };
    statusCache = { value, expiresAt: Date.now() + 30_000 };
    if (value.enabled) cloudEverEnabled = true;
    return value;
  } catch {
    return { available: false, enabled: false, authenticated: false };
  }
};

export const loginCloudSession = async (password: string) => {
  await apiJson("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) });
  statusCache = null;
  return getCloudStatus(true);
};

export const logoutCloudSession = async () => {
  await apiJson("/api/auth/logout", { method: "POST", body: JSON.stringify({}) });
  statusCache = null;
};

export const loadCloudWorkspace = async (): Promise<CloudWorkspace> => {
  const workspace = await apiJson<CloudWorkspace>("/api/workspace", { cache: "no-store" });
  return {
    ...emptyWorkspace(),
    ...workspace,
    reports: Array.isArray(workspace?.reports) ? workspace.reports : [],
    documents: Array.isArray(workspace?.documents) ? workspace.documents : [],
    branding: workspace?.branding && typeof workspace.branding === "object" ? workspace.branding : {},
    etag: typeof workspace?.etag === "string" ? workspace.etag : "",
  };
};

const saveCloudWorkspace = async (workspace: CloudWorkspace, baseEtag: string): Promise<CloudWorkspace> =>
  apiJson<CloudWorkspace>("/api/workspace", {
    method: "PUT",
    body: JSON.stringify({
      version: 1,
      reports: workspace.reports,
      documents: workspace.documents,
      branding: workspace.branding,
      baseEtag,
      clientVersion: CLIENT_VERSION,
    }),
  });

/**
 * Read-modify-write of the shared workspace index. The write only succeeds if
 * nobody else changed the index since it was read; otherwise the change is
 * re-applied on top of the latest copy. `update` may therefore run several
 * times and must be free of side effects.
 */
export const updateCloudWorkspace = async (
  update: (workspace: CloudWorkspace) => CloudWorkspace | Promise<CloudWorkspace>
): Promise<CloudWorkspace> => {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const current = await loadCloudWorkspace();
    const next = await update(current);
    try {
      return await saveCloudWorkspace(next, current.etag || "");
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 412) throw error;
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 150 + Math.random() * 350 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("The workspace is busy. Please try again.");
};

const safePathSegment = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100) || "file";

export const uploadPrivateBlob = async (pathname: string, blob: Blob, onProgress?: (percentage: number) => void) =>
  upload(pathname, blob, {
    access: "private",
    handleUploadUrl: "/api/blob/upload",
    contentType: blob.type || "application/octet-stream",
    multipart: blob.size >= 5 * 1024 * 1024,
    // Lets the server refuse report uploads from tabs still running older code.
    clientPayload: String(CLIENT_VERSION),
    ...(onProgress ? { onUploadProgress: (event: { percentage: number }) => onProgress(event.percentage) } : {}),
  });

export const uploadWorkspaceDocument = async (file: File): Promise<WorkspaceDocument> => {
  const id = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const pathname = `proofit/documents/${safePathSegment(id)}/${safePathSegment(file.name)}`;
  const uploaded = await uploadPrivateBlob(pathname, file);
  return {
    id,
    name: file.name,
    pathname: uploaded.pathname,
    contentType: file.type || uploaded.contentType || "application/octet-stream",
    size: file.size,
    uploadedAt: new Date().toISOString(),
  };
};

const uniqueSuffix = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().split("-")[0]
    : Math.random().toString(36).slice(2, 10);

/**
 * Uploads a report as a brand-new file. Saved copies are never overwritten in
 * place, so an out-of-date computer cannot destroy newer work: the worst it can
 * do is add a copy that the index then refuses to make current.
 */
// --- photos stored once (see cloud-assets.ts) ------------------------------

const KNOWN_ASSETS_KEY = "proofitKnownAssets";
const MAX_KNOWN_ASSETS = 12000;
let knownAssets: Set<string> | null = null;
const loadKnownAssets = () => {
  if (knownAssets) return knownAssets;
  try {
    knownAssets = new Set((localStorage.getItem(KNOWN_ASSETS_KEY) || "").split(",").filter(Boolean));
  } catch {
    knownAssets = new Set();
  }
  return knownAssets;
};

const assetBackend: AssetBackend = {
  requestUploadTokens: async (assets) =>
    (await apiJson<{ tokens: { id: string; pathname: string; token: string }[] }>("/api/blob/upload", {
      method: "POST",
      body: JSON.stringify({ type: "proofit.asset-tokens", assets }),
    })).tokens,
  uploadWithToken: async (pathname, body, token, contentType) => {
    await putWithToken(pathname, body, { access: "private", token, contentType } as any);
  },
  getDownloadUrls: async (pathnames) =>
    (await apiJson<{ urls: Record<string, string> }>("/api/blob/url", {
      method: "POST",
      body: JSON.stringify({ pathnames }),
    })).urls,
  fetchBytes: async (url) => {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error("Unable to download a photo of this report.");
    return new Uint8Array(await response.arrayBuffer());
  },
  isKnown: (id) => loadKnownAssets().has(id),
  markKnown: (ids) => {
    const known = loadKnownAssets();
    ids.forEach((id) => known.add(id));
    try {
      const all = [...known];
      localStorage.setItem(KNOWN_ASSETS_KEY, (all.length > MAX_KNOWN_ASSETS ? all.slice(all.length - MAX_KNOWN_ASSETS) : all).join(","));
    } catch {
      /* the list is only an optimisation */
    }
  },
};

/**
 * Uploads a report as a brand-new file. Saved copies are never overwritten in
 * place, so an out-of-date computer cannot destroy newer work: the worst it can
 * do is add a copy that the index then refuses to make current.
 *
 * Photos are uploaded separately, once each; the report file itself only holds
 * the text and references to its photos.
 */
export const uploadCloudReport = async (report: any, onProgress?: (percentage: number, sizeBytes: number) => void) => {
  const reportId = safePathSegment(String(report?.reportId || "draft"));
  const pathname = `proofit/reports/${reportId}/${Date.now()}-${uniqueSuffix()}.json`;
  onProgress?.(0, 0);
  // Photo uploads count for the first 90% of the bar when there are any; the report file is the rest.
  const slim = await slimReportForCloud(report, assetBackend, ({ doneBytes, totalBytes }) => {
    if (totalBytes > 0) onProgress?.(Math.min(90, (doneBytes / totalBytes) * 90), totalBytes);
  });
  const payload = new Blob([JSON.stringify(slim.report)], { type: "application/json" });
  const totalBytes = slim.uploadedBytes + payload.size;
  const photoShare = slim.uploadedBytes > 0 ? 90 : 0;
  onProgress?.(photoShare, totalBytes);
  const uploaded = await uploadPrivateBlob(pathname, payload, onProgress ? (percentage) => onProgress(photoShare + (percentage * (100 - photoShare)) / 100, totalBytes) : undefined);
  return { pathname: uploaded.pathname, size: payload.size, photos: slim.photoCount, uploadedPhotos: slim.uploadedPhotos };
};

export const getPrivateBlobUrl = async (pathname: string) => {
  const query = new URLSearchParams({ pathname });
  const response = await apiJson<{ url: string }>(`/api/blob/url?${query.toString()}`, { cache: "no-store" });
  return response.url;
};

export const fetchPrivateBlob = async (pathname: string) => {
  const url = await getPrivateBlobUrl(pathname);
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`Unable to load ${pathname}.`);
  return response.blob();
};

/**
 * Downloads a report and puts its photos back in. Pass `reuseFrom` (a copy of
 * the report already on this computer) so photos it already holds are not
 * downloaded again.
 */
export const loadCloudReport = async (pathname: string, options?: { reuseFrom?: any }) => {
  const blob = await fetchPrivateBlob(pathname);
  const data = JSON.parse(await blob.text());
  if (!hasAssetRefs(data)) return data;
  const reuse = options?.reuseFrom ? await collectLocalPhotos(options.reuseFrom) : undefined;
  return restoreReportPhotos(data, assetBackend, { reuse });
};

/** A report stored on this computer that still holds photo references (saved by a tab running older code) gets its photos back. */
export const restoreLocalReportPhotos = async (report: any) =>
  report && hasAssetRefs(report) ? restoreReportPhotos(report, assetBackend) : report;


export const deleteCloudBlobs = async (pathnames: string[]) => {
  if (pathnames.length === 0) return;
  await apiJson("/api/blob/delete", {
    method: "POST",
    body: JSON.stringify({ pathnames }),
  });
};

// ---------------------------------------------------------------------------
// Report versions and revision checks
// ---------------------------------------------------------------------------

export const getEntryRevision = (entry: any) =>
  Number.isFinite(Number(entry?.revision)) ? Number(entry.revision) : 0;

/** Saved copies of a report, newest first. Reports saved before versioning expose their single file. */
export const getEntryVersions = (entry: any): ReportVersion[] => {
  const versions: ReportVersion[] = Array.isArray(entry?.versions)
    ? entry.versions.filter((version: any) => version && typeof version.path === "string")
    : [];
  if (versions.length === 0 && typeof entry?.cloudPath === "string") {
    return [{
      path: entry.cloudPath,
      savedAt: entry.updatedAt || entry.uploadDate || new Date(0).toISOString(),
      revision: getEntryRevision(entry),
      by: entry.updatedBy,
    }];
  }
  return versions;
};

interface ReportSaveInput {
  entry: any;
  path: string;
  size?: number;
  baseRevision: number;
  device: string;
  session: string;
  now?: string;
}

/**
 * Makes an uploaded copy the current version of a report — but only if the
 * computer that uploaded it was working from the revision that is still current.
 * Pure: returns the next workspace plus the files that are no longer needed.
 */
export const applyReportSave = (workspace: CloudWorkspace, input: ReportSaveInput) => {
  const now = input.now || new Date().toISOString();
  const existing = workspace.reports.find((entry) => entry.id === input.entry.id);
  const currentRevision = getEntryRevision(existing);
  if (existing && currentRevision !== input.baseRevision) throw new ReportConflictError(existing);

  const previous = getEntryVersions(existing);
  const conflicts = previous.filter((version) => version.conflict);
  const accepted = previous.filter((version) => !version.conflict);
  const removedPaths: string[] = [];
  const version: ReportVersion = {
    path: input.path,
    savedAt: now,
    revision: currentRevision + 1,
    by: input.device,
    session: input.session,
    slotStart: now,
    size: input.size,
  };

  // Autosave uploads every few seconds; keep one copy per editing session per time slot.
  const newest = accepted[0];
  const newestSlotStart = newest ? Date.parse(newest.slotStart || newest.savedAt) : NaN;
  if (
    newest &&
    newest.session === input.session &&
    newest.path !== input.path &&
    Number.isFinite(newestSlotStart) &&
    Date.parse(now) - newestSlotStart < VERSION_SLOT_MS
  ) {
    version.slotStart = newest.slotStart || newest.savedAt;
    removedPaths.push(newest.path);
    accepted.shift();
  }

  accepted.unshift(version);
  while (accepted.length > MAX_REPORT_VERSIONS) removedPaths.push(accepted.pop()!.path);

  const nextEntry = {
    ...existing,
    ...input.entry,
    cloudPath: input.path,
    revision: currentRevision + 1,
    updatedAt: now,
    updatedBy: input.device,
    versions: [...accepted, ...conflicts],
  };
  const reports = existing
    ? workspace.reports.map((entry) => (entry.id === nextEntry.id ? nextEntry : entry))
    : [nextEntry, ...workspace.reports];

  return { workspace: { ...workspace, reports }, entry: nextEntry, removedPaths };
};

/** Files an uploaded copy next to a report as a recovery copy without making it current. */
export const applyReportConflictCopy = (
  workspace: CloudWorkspace,
  input: { reportId: string; path: string; size?: number; baseRevision: number; device: string; session: string; now?: string }
) => {
  const existing = workspace.reports.find((entry) => entry.id === input.reportId);
  if (!existing) return { workspace, removedPaths: [] as string[] };

  const previous = getEntryVersions(existing);
  const accepted = previous.filter((version) => !version.conflict);
  const conflicts: ReportVersion[] = [
    {
      path: input.path,
      savedAt: input.now || new Date().toISOString(),
      revision: input.baseRevision,
      by: input.device,
      session: input.session,
      size: input.size,
      conflict: true,
    },
    ...previous.filter((version) => version.conflict && version.path !== input.path),
  ];
  const removedPaths: string[] = [];
  while (conflicts.length > MAX_CONFLICT_VERSIONS) removedPaths.push(conflicts.pop()!.path);

  const nextEntry = { ...existing, versions: [...accepted, ...conflicts] };
  return {
    workspace: { ...workspace, reports: workspace.reports.map((entry) => (entry.id === nextEntry.id ? nextEntry : entry)) },
    removedPaths,
  };
};

const deleteQuietly = (pathnames: string[]) => {
  if (pathnames.length === 0) return;
  void deleteCloudBlobs(pathnames).catch((error) => console.warn("Unable to remove old report copies", error));
};

/**
 * Uploads `report` and keeps it as a recovery copy of an existing cloud report
 * (shown under "Previous versions"), without changing the current version.
 */
export const saveReportRecoveryCopy = async (reportId: string, report: any, baseRevision: number) => {
  const uploaded = await uploadCloudReport(report);
  let removedPaths: string[] = [];
  await updateCloudWorkspace((workspace) => {
    const result = applyReportConflictCopy(workspace, {
      reportId,
      path: uploaded.pathname,
      size: uploaded.size,
      baseRevision,
      device: getDeviceName(),
      session: SESSION_ID,
    });
    removedPaths = result.removedPaths;
    return result.workspace;
  });
  deleteQuietly(removedPaths);
  return uploaded.pathname;
};

export const pushCloudBranding = async (branding: Record<string, any>) => {
  const status = await getCloudStatus();
  if (!status.available || !status.enabled || !status.authenticated) return null;
  return updateCloudWorkspace((workspace) => ({ ...workspace, branding }));
};

// ---------------------------------------------------------------------------
// Background sync of edited reports
// ---------------------------------------------------------------------------

export type CloudSyncState = "syncing" | "synced" | "offline" | "error" | "auth" | "conflict" | "reload";
export interface ReportConflictInfo { reportId: string; by?: string; at?: string; }

interface PendingReport { report: any; historyEntry: any; stamp?: string; /** The browser could not store this save; its local copy is older. */ cloudOnly?: boolean; }

const CLOUD_SYNC_DEBOUNCE_MS = 1800;
const pendingReports = new Map<string, PendingReport>();
const conflictedReports = new Map<string, ReportConflictInfo>();
const sessionRevisions = new Map<string, number>();
let syncTimer: number | null = null;
let syncRunning = false;
let inFlightReportId: string | null = null;
let consecutiveSyncFailures = 0;
let lastSyncState: CloudSyncState = "synced";

/** What the most recent failed cloud save looked like, so the screen can say why instead of only "retrying". */
export interface SyncFailure {
  at: string;
  reportId: string;
  /** "upload" = sending the report file; "index" = recording it in the shared list. */
  stage: "upload" | "index";
  message: string;
  sizeBytes: number;
  uploadedPercent: number;
  elapsedMs: number;
  attempt: number;
}

let lastSyncFailure: SyncFailure | null = null;
let currentSync = { stage: "upload" as "upload" | "index", sizeBytes: 0, uploadedPercent: 0, startedAt: 0 };
let lastFailureReportAt = 0;

export const getLastSyncFailure = () => lastSyncFailure;

const describeError = (error: unknown) => {
  const anyError = error as any;
  const name = anyError?.constructor?.name && anyError.constructor.name !== "Error" ? `${anyError.constructor.name}: ` : "";
  return `${name}${String(anyError?.message || error || "Unknown error")}`.slice(0, 400);
};

/**
 * Records a problem seen in this browser (failed cloud save, failed save to the
 * browser's own storage) so the cause can be looked up later. Best effort; never blocks or throws.
 */
export const reportClientProblem = (problem: Record<string, unknown>) => {
  if (Date.now() - lastFailureReportAt < 20_000) return;
  lastFailureReportAt = Date.now();
  try {
    const connection = (navigator as any)?.connection;
    void fetch("/api/client-log", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...problem,
        device: getDeviceName(),
        session: SESSION_ID,
        clientVersion: CLIENT_VERSION,
        online: typeof navigator !== "undefined" ? navigator.onLine : null,
        network: connection ? { type: connection.effectiveType, downlinkMbps: connection.downlink, rttMs: connection.rtt } : null,
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 200) : null,
        page: typeof location !== "undefined" ? location.pathname : null,
      }),
    }).catch(() => undefined);
  } catch {
    /* ignore */
  }
};

const reportSyncFailure = (failure: SyncFailure) => reportClientProblem({ ...failure });

/** Fingerprint and size of a file in the cloud, computed by the server without downloading it here. */
export const getCloudFileDigest = async (pathname: string) =>
  apiJson<{ sha256: string; size: number }>("/api/blob/url", { method: "POST", body: JSON.stringify({ digest: pathname }) });

const emitSyncState = (state: CloudSyncState, detail?: Record<string, unknown>) => {
  lastSyncState = state;
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("proofit-cloud-sync-state", { detail: { state, ...detail } }));
};

export const getCloudSyncState = () => lastSyncState;

/** True while edits exist that have not finished uploading to the cloud. */
export const hasPendingCloudSync = () => cloudEverEnabled && (syncRunning || pendingReports.size > 0);

/** True when this tab already has an upload of the report waiting or running. */
export const isReportSyncQueued = (reportId: string) =>
  pendingReports.has(reportId) || inFlightReportId === reportId;

export const getReportConflict = (reportId: string | undefined) =>
  (reportId && conflictedReports.get(reportId)) || null;

/**
 * Records which cloud revision this browser tab's copy of a report is based on.
 * Called whenever a report is (re)loaded from the cloud.
 */
export const setSessionRevision = (reportId: string, revision: number) => {
  sessionRevisions.set(reportId, revision);
  conflictedReports.delete(reportId);
};

export const getSessionRevision = (reportId: string) =>
  sessionRevisions.get(reportId) ?? getSyncMeta(reportId)?.baseRevision ?? 0;

const scheduleSync = (delayMs: number) => {
  if (typeof window === "undefined") return;
  if (syncTimer !== null) window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    syncTimer = null;
    void runPendingReportSync();
  }, delayMs);
};

const syncReport = async (item: PendingReport) => {
  const reportId: string = item.historyEntry.id;
  const baseRevision = getSessionRevision(reportId);
  const device = getDeviceName();
  currentSync = { stage: "upload", sizeBytes: 0, uploadedPercent: 0, startedAt: Date.now() };
  let lastProgressEmit = 0;
  const uploaded = await uploadCloudReport(item.report, (percentage, sizeBytes) => {
    currentSync.sizeBytes = sizeBytes;
    currentSync.uploadedPercent = Math.round(percentage);
    // Large reports take a while: show how far the upload is, at most twice a second.
    if (Date.now() - lastProgressEmit > 500 || percentage >= 100) {
      lastProgressEmit = Date.now();
      emitSyncState("syncing", { reportId, progress: Math.round(percentage), sizeBytes });
    }
  });
  currentSync.stage = "index";

  try {
    let savedEntry: any = null;
    let removedPaths: string[] = [];
    await updateCloudWorkspace((workspace) => {
      const result = applyReportSave(workspace, {
        entry: item.historyEntry,
        path: uploaded.pathname,
        size: uploaded.size,
        baseRevision,
        device,
        session: SESSION_ID,
      });
      savedEntry = result.entry;
      removedPaths = result.removedPaths;
      return result.workspace;
    });

    const revision = getEntryRevision(savedEntry);
    sessionRevisions.set(reportId, revision);
    const meta = getSyncMeta(reportId);
    if (item.cloudOnly && (!meta || meta.stamp === item.stamp || !meta.dirty)) {
      // This save never reached this browser's storage, so the copy here is older than the cloud:
      // mark it one revision behind, and the next open takes the cloud version.
      setSyncMeta(reportId, { baseRevision: Math.max(0, revision - 1), dirty: false, session: SESSION_ID, savedAt: savedEntry.updatedAt });
    } else if (!meta || meta.stamp === item.stamp) {
      // Nothing newer was saved locally while this upload was running.
      setSyncMeta(reportId, { baseRevision: revision, dirty: false, session: SESSION_ID, savedAt: savedEntry.updatedAt });
    } else if (meta.session === SESSION_ID) {
      // This tab saved again meanwhile; that newer save is still waiting to upload.
      setSyncMeta(reportId, { ...meta, baseRevision: revision });
    }
    deleteQuietly(removedPaths);
    window.dispatchEvent(new CustomEvent("proofit-cloud-report-saved", { detail: { entry: savedEntry } }));
  } catch (error) {
    if (error instanceof ReportConflictError) {
      // The cloud already holds newer work. Never overwrite it — keep this copy beside it instead.
      let removedPaths: string[] = [];
      try {
        await updateCloudWorkspace((workspace) => {
          const result = applyReportConflictCopy(workspace, {
            reportId,
            path: uploaded.pathname,
            size: uploaded.size,
            baseRevision,
            device,
            session: SESSION_ID,
          });
          removedPaths = result.removedPaths;
          return result.workspace;
        });
        deleteQuietly(removedPaths);
        // The rejected edits are now safe in the cloud as a recovery copy.
        const meta = getSyncMeta(reportId);
        if (meta && meta.stamp === item.stamp) setSyncMeta(reportId, { ...meta, dirty: false });
      } catch (copyError) {
        console.error("Unable to file the recovery copy", copyError);
      }
      conflictedReports.set(reportId, { reportId, by: error.entry?.updatedBy, at: error.entry?.updatedAt });
    } else {
      // The index was not updated, so nothing points at the uploaded file.
      deleteQuietly([uploaded.pathname]);
    }
    throw error;
  }
};

const runPendingReportSync = async () => {
  if (syncRunning || pendingReports.size === 0) return;
  syncRunning = true;
  let retryDelay: number | null = null;

  try {
    const status = await getCloudStatus();
    if (!status.available || !status.enabled || !status.authenticated) {
      if (status.available && status.enabled) {
        emitSyncState("auth");
        retryDelay = 15_000;
      } else {
        emitSyncState("offline");
        // Local-only installs never sync; a cloud workspace that dropped off the network retries.
        if (cloudEverEnabled) retryDelay = 15_000;
        else pendingReports.clear();
      }
      return;
    }

    while (pendingReports.size > 0) {
      const [reportId, item] = pendingReports.entries().next().value as [string, PendingReport];
      pendingReports.delete(reportId);
      const knownConflict = conflictedReports.get(reportId);
      if (knownConflict) {
        emitSyncState("conflict", { ...knownConflict });
        continue;
      }

      emitSyncState("syncing", { reportId });
      inFlightReportId = reportId;
      try {
        await syncReport(item);
      } catch (error) {
        inFlightReportId = null;
        if (error instanceof ReportConflictError) {
          emitSyncState("conflict", { ...conflictedReports.get(reportId) });
          continue;
        }
        console.error("Cloud report sync failed", error);
        lastSyncFailure = {
          at: new Date().toISOString(),
          reportId,
          stage: currentSync.stage,
          message: describeError(error),
          sizeBytes: currentSync.sizeBytes,
          uploadedPercent: currentSync.uploadedPercent,
          elapsedMs: currentSync.startedAt ? Date.now() - currentSync.startedAt : 0,
          attempt: consecutiveSyncFailures + 1,
        };
        reportSyncFailure(lastSyncFailure);
        // Keep the edit queued unless an even newer save of the same report arrived meanwhile.
        if (!pendingReports.has(reportId)) pendingReports.set(reportId, item);
        if (error instanceof ApiError && error.code === "reload") {
          emitSyncState("reload");
          retryDelay = 60_000;
        } else if (error instanceof ApiError && error.status === 401) {
          statusCache = null;
          emitSyncState("auth");
          retryDelay = 15_000;
        } else {
          statusCache = null;
          emitSyncState("error", { failure: lastSyncFailure });
          // Back off (5s, 10s, 20s … up to 60s) so a persistent failure does not re-upload in a tight loop.
          retryDelay = Math.min(60_000, 5_000 * 2 ** consecutiveSyncFailures);
          consecutiveSyncFailures += 1;
        }
        return;
      }
      inFlightReportId = null;
      consecutiveSyncFailures = 0;
    }

    if (conflictedReports.size === 0 || lastSyncState !== "conflict") emitSyncState("synced");
  } finally {
    inFlightReportId = null;
    syncRunning = false;
    if (pendingReports.size > 0) scheduleSync(retryDelay ?? 0);
  }
};

/**
 * Queues a locally saved report for upload. `stamp` identifies the local save
 * so the upload can tell whether it is still the newest one when it finishes.
 */
export const queueCloudReportSync = (report: any, historyEntry: any, stamp?: string, options?: { cloudOnly?: boolean }) => {
  if (typeof window === "undefined" || !historyEntry?.id) return;
  const knownConflict = conflictedReports.get(historyEntry.id);
  if (knownConflict) {
    emitSyncState("conflict", { ...knownConflict });
    return;
  }
  pendingReports.set(historyEntry.id, { report, historyEntry, stamp, cloudOnly: options?.cloudOnly });
  if (cloudEverEnabled && !syncRunning) emitSyncState("syncing", { reportId: historyEntry.id });
  scheduleSync(CLOUD_SYNC_DEBOUNCE_MS);
};

export const flushCloudReportSync = async () => {
  if (syncTimer !== null) {
    window.clearTimeout(syncTimer);
    syncTimer = null;
  }
  await runPendingReportSync();
};
