import {
  flushCloudReportSync,
  getCloudStatus,
  getEntryRevision,
  loadCloudReport,
  loadCloudWorkspace,
  restoreLocalReportPhotos,
  saveReportRecoveryCopy,
  setSessionRevision,
  type CloudWorkspace,
  type ReportVersion,
} from './cloud-workspace';
import {
  loadReportRecord,
  resumeReportCloudSync,
  saveCurrentReport,
  openReportWithoutLocalCopy,
  saveReportRecord,
  setCurrentReportById,
} from './report-storage';
import { getSyncMeta, listUnsyncedReportIds, removeSyncMeta } from './sync-meta';

export interface PreparedReport {
  /** The report to edit, already stored as this browser's current report (null if it does not exist anywhere). */
  report: any | null;
  /** Latest shared workspace index, when the cloud was reachable. */
  workspace: CloudWorkspace | null;
  /** Where the returned copy came from. */
  source: 'local' | 'cloud';
  /** True when unsynced edits on this computer were set aside as a recovery copy because the cloud held newer work. */
  recoveryCopySaved: boolean;
}

const sameReportContent = (first: any, second: any) => {
  try {
    return JSON.stringify(first) === JSON.stringify(second);
  } catch {
    return false;
  }
};

/** Makes the copy on this computer the current report, restoring its photos first if it only holds references to them. */
const useLocalCopy = async (reportId: string) => {
  const local = await setCurrentReportById(reportId);
  if (!local) return local;
  const restored = await restoreLocalReportPhotos(local);
  if (restored === local) return local;
  await saveReportRecord(restored);
  return setCurrentReportById(reportId);
};

const isCloudOn = async () => {
  const status = await getCloudStatus();
  return status.available && status.enabled && status.authenticated;
};

/**
 * Decides which copy of a report this computer should edit, and makes it the
 * current report. The rules, in order:
 *
 *  1. Edits on this computer that never reached the cloud are never thrown away.
 *     If the cloud has not changed since, they are kept and uploaded.
 *     If the cloud HAS changed, they are filed as a recovery copy first.
 *  2. Otherwise the cloud's current revision is used, so a computer never
 *     starts editing an out-of-date copy.
 */
export const prepareReportForEditing = async (reportId: string): Promise<PreparedReport> => {
  if (!(await isCloudOn())) {
    return { report: await setCurrentReportById(reportId), workspace: null, source: 'local', recoveryCopySaved: false };
  }

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const workspace = await loadCloudWorkspace();
    const entry = workspace.reports.find((item) => item.id === reportId);
    const meta = getSyncMeta(reportId);

    if (!entry || typeof entry.cloudPath !== 'string') {
      // Not in the cloud (yet): the copy on this computer is the only one.
      const local = await useLocalCopy(reportId);
      if (local && (meta?.dirty || !entry)) resumeReportCloudSync(local);
      return { report: local, workspace, source: 'local', recoveryCopySaved: false };
    }

    const cloudRevision = getEntryRevision(entry);
    let recoveryCopySaved = false;

    if (meta && meta.baseRevision === cloudRevision) {
      // This computer already holds the current revision (plus, possibly, edits not uploaded yet).
      const local = await useLocalCopy(reportId);
      if (local) {
        setSessionRevision(reportId, cloudRevision);
        if (meta.dirty) resumeReportCloudSync(local);
        return { report: local, workspace, source: 'local', recoveryCopySaved: false };
      }
    } else if (meta?.dirty) {
      // Unsynced edits here AND newer work in the cloud. Keep both: file ours as a recovery copy.
      const local = await loadReportRecord(reportId);
      if (local) {
        await saveReportRecoveryCopy(reportId, local, meta.baseRevision);
        recoveryCopySaved = true;
      }
    }

    let data: any;
    try {
      // Photos already on this computer are reused; only new ones are downloaded.
      data = await loadCloudReport(entry.cloudPath, { reuseFrom: await loadReportRecord(reportId) });
    } catch (error) {
      // The file may have been replaced by a newer save between reading the index and downloading.
      lastError = error;
      continue;
    }

    if (!meta) {
      // A copy stored on this computer by the app before revisions existed: there is no record of
      // whether it holds edits that never reached the cloud (for example typed in a tab that was
      // still running the old code). If it differs from the cloud copy, keep it as a recovery copy
      // rather than dropping it. If filing the copy fails, this throws and the local copy is left untouched.
      const local = await loadReportRecord(reportId);
      if (local && !sameReportContent(local, data)) {
        await saveReportRecoveryCopy(reportId, local, cloudRevision);
        recoveryCopySaved = true;
      }
    }

    let report: any;
    try {
      report = await saveCurrentReport({ ...data, reportId }, { fromCloudRevision: cloudRevision });
    } catch (error) {
      // The browser could not store it (storage full or unavailable). Still open the latest version,
      // never an older copy: it is edited from memory and saved straight to the cloud.
      console.error('Unable to store the latest version in this browser', error);
      report = openReportWithoutLocalCopy({ ...data, reportId }, cloudRevision);
    }
    return { report, workspace, source: 'cloud', recoveryCopySaved };
  }

  throw lastError instanceof Error ? lastError : new Error('Unable to load the latest version of this report.');
};

/**
 * Makes an older saved copy the current report. It is saved as a new revision
 * on top of the latest one, so the copy it replaces stays in the version list.
 */
export const restoreReportVersion = async (reportId: string, version: ReportVersion) => {
  const current = await prepareReportForEditing(reportId);
  const data = await loadCloudReport(version.path, { reuseFrom: current.report });
  const report = await saveCurrentReport({ ...data, reportId });
  await flushCloudReportSync();
  return report;
};

/**
 * Uploads reports whose edits on this computer never reached the cloud and
 * that nobody else has changed since. Returns the ids that could not be
 * uploaded automatically because the cloud holds newer work.
 */
export const resumeUnsyncedReports = async (workspace: CloudWorkspace) => {
  const diverged: string[] = [];
  let resumed = 0;

  for (const reportId of listUnsyncedReportIds()) {
    const meta = getSyncMeta(reportId);
    if (!meta?.dirty) continue;
    const entry = workspace.reports.find((item) => item.id === reportId);
    if (entry && getEntryRevision(entry) !== meta.baseRevision) {
      diverged.push(reportId);
      continue;
    }
    const local = await loadReportRecord(reportId);
    if (!local) {
      removeSyncMeta(reportId);
      continue;
    }
    if (resumeReportCloudSync(local)) resumed += 1;
  }

  return { resumed, diverged };
};
