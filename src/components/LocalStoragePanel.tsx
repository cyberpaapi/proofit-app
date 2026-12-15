import { useCallback, useEffect, useState } from "react";
import { HardDrive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { describeLocalCopies, freeLocalSpace, getStorageEstimate, type LocalCopy } from "@/lib/report-storage";
import { countLocalCopies, formatMegabytes, isStorageUnderPressure } from "@/lib/local-space";

/**
 * Shows how much of this browser's storage the app uses and lets the user drop
 * report copies that are safely in the cloud. Nothing is ever removed from the cloud.
 */
export function LocalStoragePanel({ cloudReady }: { cloudReady: boolean }) {
  const [estimate, setEstimate] = useState<{ usedMB: number; quotaMB: number } | null>(null);
  const [copies, setCopies] = useState<LocalCopy[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [nextEstimate, nextCopies] = await Promise.all([getStorageEstimate(), describeLocalCopies().catch(() => [] as LocalCopy[])]);
    setEstimate(nextEstimate);
    setCopies(nextCopies);
    return nextEstimate;
  }, []);

  useEffect(() => {
    if (!cloudReady) return;
    let cancelled = false;
    void (async () => {
      const current = await refresh();
      // Close to the limit: make room now, before a save fails. The three most recent reports stay for quick opening.
      if (cancelled || !isStorageUnderPressure(current)) return;
      const result = await freeLocalSpace({ keepRecent: 3 }).catch(() => null);
      if (cancelled || !result || result.removed === 0) return;
      setNote(`Storage on this computer was nearly full, so ${result.removed} report ${result.removed === 1 ? "copy" : "copies"} already saved in the cloud ${result.removed === 1 ? "was" : "were"} removed from this browser.`);
      await refresh();
    })();
    return () => { cancelled = true; };
  }, [cloudReady, refresh]);

  const run = async (options: Parameters<typeof freeLocalSpace>[0], describe: (removed: number, kept: number) => string) => {
    setBusy(true);
    setNote("Working…");
    try {
      const result = await freeLocalSpace({ ...options, onProgress: (done, total) => setNote(`Checking older copies against the cloud (${done} of ${total})…`) });
      setNote(describe(result.removed, result.keptUnverified));
    } catch (error: any) {
      setNote(`Could not free space: ${String(error?.message || error)}`);
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  if (!cloudReady) return null;
  const counts = countLocalCopies(copies);
  const plural = (n: number) => (n === 1 ? "copy" : "copies");

  return (
    <div className="mt-4 rounded-xl bg-slate-50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-sm font-semibold text-slate-900"><HardDrive className="size-4" /> Storage on this computer</p>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            {estimate ? `${formatMegabytes(estimate.usedMB)} used of ${formatMegabytes(estimate.quotaMB)} this browser allows. ` : ""}
            {counts.total} report {plural(counts.total)} kept here: {counts.inCloud} safely in the cloud, {counts.unverified} older {plural(counts.unverified)} not yet checked, {counts.unsynced + counts.localOnly} with work only on this computer.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={busy || counts.inCloud + counts.unverified === 0}
            onClick={() => void run({ keepRecent: 0, checkOlderCopies: true }, (removed, kept) =>
              `${removed} ${plural(removed)} removed from this browser.${kept > 0 ? ` ${kept} older ${plural(kept)} differ from the cloud or could not be checked, so they were kept.` : ""} Reports reopen from the cloud.`)}
          >
            Free up space
          </Button>
          {counts.unverified > 0 && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`Remove ${counts.unverified} older ${plural(counts.unverified)} from this browser without checking them? The cloud versions stay. Only do this if nobody typed work into these reports on this computer that never showed as saved.`)) return;
                void run({ keepRecent: 0, removeUnverified: true }, (removed) => `${removed} ${plural(removed)} removed from this browser. Reports reopen from the cloud.`);
              }}
            >
              Remove unchecked copies
            </Button>
          )}
        </div>
      </div>
      {note && <p className="mt-2 text-xs leading-5 text-slate-700">{note}</p>}
      <p className="mt-2 text-xs leading-5 text-slate-500">Reports with work that has not reached the cloud are never removed.</p>
    </div>
  );
}
