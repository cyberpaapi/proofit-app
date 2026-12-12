/**
 * Per-browser bookkeeping about how each locally stored report relates to the
 * cloud copy. Kept in localStorage (tiny, synchronous, shared by tabs).
 *
 * baseRevision – cloud revision the local copy was loaded from / last synced to.
 * dirty        – the local copy has edits that are not in the cloud yet.
 * stamp        – id of the last local save (lets a finished upload tell whether
 *                newer local edits arrived while it was uploading).
 * session      – the browser tab that made the last local save.
 */
export interface ReportSyncMeta {
  baseRevision: number;
  dirty: boolean;
  stamp?: string;
  session?: string;
  savedAt?: string;
}

const SYNC_META_KEY = 'reportSyncMeta';
const DEVICE_NAME_KEY = 'proofitDeviceName';

const randomId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().split('-')[0]
    : Math.random().toString(36).slice(2, 10);

/** Unique per page load (per browser tab). */
export const SESSION_ID = randomId();
export const createSaveStamp = () => `${Date.now()}-${randomId()}`;

const readAll = (): Record<string, ReportSyncMeta> => {
  try {
    const parsed = JSON.parse(localStorage.getItem(SYNC_META_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
};

const writeAll = (value: Record<string, ReportSyncMeta>) => {
  try {
    localStorage.setItem(SYNC_META_KEY, JSON.stringify(value));
  } catch (error) {
    console.error('Unable to store report sync state', error);
  }
};

export const getSyncMeta = (reportId: string | undefined): ReportSyncMeta | null => {
  if (!reportId) return null;
  const meta = readAll()[reportId];
  if (!meta || typeof meta !== 'object') return null;
  return {
    baseRevision: Number.isFinite(Number(meta.baseRevision)) ? Number(meta.baseRevision) : 0,
    dirty: Boolean(meta.dirty),
    stamp: typeof meta.stamp === 'string' ? meta.stamp : undefined,
    session: typeof meta.session === 'string' ? meta.session : undefined,
    savedAt: typeof meta.savedAt === 'string' ? meta.savedAt : undefined,
  };
};

export const setSyncMeta = (reportId: string, meta: ReportSyncMeta) => {
  writeAll({ ...readAll(), [reportId]: meta });
};

export const removeSyncMeta = (reportId: string | undefined) => {
  if (!reportId) return;
  const all = readAll();
  if (!(reportId in all)) return;
  delete all[reportId];
  writeAll(all);
};

export const listUnsyncedReportIds = () =>
  Object.entries(readAll())
    .filter(([, meta]) => Boolean(meta?.dirty))
    .map(([reportId]) => reportId);

const describeBrowser = () => {
  const agent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const os = /Windows/i.test(agent) ? 'Windows' : /Mac OS X|Macintosh/i.test(agent) ? 'Mac' : /Android/i.test(agent) ? 'Android' : /iPhone|iPad/i.test(agent) ? 'iOS' : /Linux/i.test(agent) ? 'Linux' : 'Computer';
  const browser = /Edg\//i.test(agent) ? 'Edge' : /Chrome\//i.test(agent) ? 'Chrome' : /Firefox\//i.test(agent) ? 'Firefox' : /Safari\//i.test(agent) ? 'Safari' : 'Browser';
  return `${os} ${browser}`;
};

/** Human label for this computer, shown to colleagues in version history and conflict messages. */
export const getDeviceName = () => {
  try {
    const stored = localStorage.getItem(DEVICE_NAME_KEY);
    if (stored && stored.trim()) return stored.trim();
    const generated = `${describeBrowser()} ${randomId().slice(0, 4)}`;
    localStorage.setItem(DEVICE_NAME_KEY, generated);
    return generated;
  } catch {
    return describeBrowser();
  }
};

export const setDeviceName = (name: string) => {
  const trimmed = name.trim().slice(0, 40);
  if (!trimmed) return getDeviceName();
  try {
    localStorage.setItem(DEVICE_NAME_KEY, trimmed);
  } catch {
    /* ignore */
  }
  return trimmed;
};
