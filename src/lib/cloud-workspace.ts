import { upload } from "@vercel/blob/client";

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
      ...(init?.headers || {}),
    },
  });
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(body?.error || `Request failed (${response.status}).`);
  return body as T;
};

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
  };
};

export const saveCloudWorkspace = async (workspace: CloudWorkspace): Promise<CloudWorkspace> =>
  apiJson<CloudWorkspace>("/api/workspace", {
    method: "PUT",
    body: JSON.stringify(workspace),
  });

export const updateCloudWorkspace = async (
  update: (workspace: CloudWorkspace) => CloudWorkspace | Promise<CloudWorkspace>
) => {
  const current = await loadCloudWorkspace();
  return saveCloudWorkspace(await update(current));
};

const safePathSegment = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100) || "file";

export const uploadPrivateBlob = async (pathname: string, blob: Blob) =>
  upload(pathname, blob, {
    access: "private",
    handleUploadUrl: "/api/blob/upload",
    contentType: blob.type || "application/octet-stream",
    multipart: blob.size >= 5 * 1024 * 1024,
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

export const uploadCloudReport = async (report: any) => {
  const reportId = safePathSegment(String(report?.reportId || "draft"));
  const pathname = `proofit/reports/${reportId}.json`;
  const payload = new Blob([JSON.stringify(report)], { type: "application/json" });
  const uploaded = await uploadPrivateBlob(pathname, payload);
  return uploaded.pathname;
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

export const loadCloudReport = async (pathname: string) => {
  const blob = await fetchPrivateBlob(pathname);
  return JSON.parse(await blob.text());
};

export const deleteCloudBlobs = async (pathnames: string[]) => {
  if (pathnames.length === 0) return;
  await apiJson("/api/blob/delete", {
    method: "POST",
    body: JSON.stringify({ pathnames }),
  });
};

let pendingReport: { report: any; historyEntry: any; branding: Record<string, any> } | null = null;
let syncTimer: number | null = null;
let syncInFlight = false;

const emitSyncState = (state: "syncing" | "synced" | "offline" | "error") => {
  window.dispatchEvent(new CustomEvent("proofit-cloud-sync-state", { detail: { state } }));
};

const runPendingReportSync = async () => {
  if (syncInFlight || !pendingReport) return;
  const status = await getCloudStatus();
  if (!status.available || !status.enabled || !status.authenticated) {
    emitSyncState("offline");
    return;
  }

  const current = pendingReport;
  pendingReport = null;
  syncInFlight = true;
  emitSyncState("syncing");

  try {
    const cloudPath = await uploadCloudReport(current.report);
    await updateCloudWorkspace((workspace) => {
      const historyEntry = {
        ...current.historyEntry,
        cloudPath,
        updatedAt: new Date().toISOString(),
      };
      const reports = workspace.reports.some((entry) => entry.id === historyEntry.id)
        ? workspace.reports.map((entry) => (entry.id === historyEntry.id ? historyEntry : entry))
        : [historyEntry, ...workspace.reports];
      return { ...workspace, reports, branding: current.branding };
    });
    emitSyncState("synced");
  } catch (error) {
    console.error("Cloud report sync failed", error);
    pendingReport = current;
    emitSyncState("error");
  } finally {
    syncInFlight = false;
    if (pendingReport) {
      syncTimer = window.setTimeout(() => void runPendingReportSync(), 2500);
    }
  }
};

export const queueCloudReportSync = (
  report: any,
  historyEntry: any,
  branding: Record<string, any>
) => {
  if (typeof window === "undefined") return;
  pendingReport = { report, historyEntry, branding };
  if (syncTimer !== null) window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    syncTimer = null;
    void runPendingReportSync();
  }, 1800);
};

export const flushCloudReportSync = async () => {
  if (syncTimer !== null) {
    window.clearTimeout(syncTimer);
    syncTimer = null;
  }
  await runPendingReportSync();
};
