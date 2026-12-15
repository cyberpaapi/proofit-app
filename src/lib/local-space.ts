import { reportClientProblem } from './cloud-workspace';
import {
  describeLocalCopies,
  freeLocalSpace,
  getStorageEstimate,
  isStorageFullError,
  saveCurrentReport,
  saveReportToCloudOnly,
  type LocalCopy,
} from './report-storage';

export const formatMegabytes = (megabytes: number) =>
  megabytes >= 1024 ? `${(megabytes / 1024).toFixed(1)} GB` : `${Math.round(megabytes)} MB`;

export const countLocalCopies = (copies: LocalCopy[]) => ({
  total: copies.length,
  inCloud: copies.filter((copy) => copy.state === 'in-cloud').length,
  unverified: copies.filter((copy) => copy.state === 'unverified').length,
  unsynced: copies.filter((copy) => copy.state === 'unsynced' || copy.state === 'current').length,
  localOnly: copies.filter((copy) => copy.state === 'local-only').length,
});

const describeError = (error: unknown) => {
  const anyError = error as any;
  const name = anyError?.name && anyError.name !== 'Error' ? `${anyError.name}: ` : '';
  return `${name}${String(anyError?.message || error || 'Unknown error')}`.slice(0, 300);
};

/** Comparing older copies with the cloud takes a while; do it at most this often when saves keep failing. */
const OLDER_COPY_CHECK_INTERVAL_MS = 5 * 60 * 1000;
let lastOlderCopyCheckAt = 0;

/**
 * Called when saving a draft in the browser failed. If the browser's storage is
 * full, drops copies of other reports that are safely in the cloud and tries
 * again. Returns whether the draft ended up saved and, if not, an accurate message.
 */
export const recoverFromSaveFailure = async (
  error: unknown,
  report: any,
  showProgress: (message: string) => void
): Promise<{ saved: boolean; message: string; cloudOnly?: boolean; reason?: string }> => {
  const full = isStorageFullError(error);
  let lastError = error;
  let saved = false;
  let freed = 0;

  const retry = async () => {
    try {
      await saveCurrentReport(report);
      saved = true;
    } catch (retryError) {
      lastError = retryError;
    }
  };

  if (full) {
    showProgress("This browser's storage is full. Making room…");
    try {
      const quick = await freeLocalSpace({ keepRecent: 0 });
      freed += quick.removed;
      if (quick.removed > 0) await retry();
      if (!saved && quick.keptUnverified > 0 && Date.now() - lastOlderCopyCheckAt > OLDER_COPY_CHECK_INTERVAL_MS) {
        lastOlderCopyCheckAt = Date.now();
        const thorough = await freeLocalSpace({
          keepRecent: 0,
          checkOlderCopies: true,
          onProgress: (done, total) => showProgress(`This browser's storage is full. Checking older copies against the cloud (${done} of ${total})…`),
        });
        freed += thorough.removed;
        if (thorough.removed > 0) await retry();
      }
    } catch (freeError) {
      console.error('Unable to free browser storage', freeError);
    }
  }

  const [estimate, copies] = await Promise.all([getStorageEstimate(), describeLocalCopies().catch(() => [] as LocalCopy[])]);
  reportClientProblem({
    at: new Date().toISOString(),
    stage: 'local',
    reportId: report?.reportId,
    errorName: String((lastError as any)?.name || ''),
    message: describeError(lastError),
    storage: estimate,
    localCopies: countLocalCopies(copies),
    freed,
    recovered: saved,
  });

  if (saved) return { saved, message: '' };
  // Never leave the work only in this tab: send it to the cloud even though this browser could not store it.
  let cloudOnly = false;
  try {
    cloudOnly = saveReportToCloudOnly(report);
  } catch (cloudError) {
    console.error('Unable to queue the cloud save', cloudError);
  }
  const usage = full && estimate ? `: ${formatMegabytes(estimate.usedMB)} used of ${formatMegabytes(estimate.quotaMB)} allowed` : '';
  const reason = full ? `this browser's storage is full${usage}` : describeError(lastError);
  return {
    saved,
    cloudOnly,
    reason,
    message: cloudOnly
      ? `Not stored on this computer: ${reason}. Your work is being saved to the cloud instead.`
      : `Draft not saved: ${reason}.`,
  };
};

/** True when the browser is close enough to its limit that copies should be dropped before a save fails. */
export const isStorageUnderPressure = (estimate: { usedMB: number; quotaMB: number } | null) =>
  Boolean(estimate && estimate.quotaMB > 0 && (estimate.usedMB / estimate.quotaMB > 0.8 || estimate.quotaMB - estimate.usedMB < 1024));
