import { Outlet, NavLink, useLocation, useNavigate } from "react-router-dom";
import React, { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { loadCurrentReport } from "@/lib/report-storage";
import { useCloud } from "@/components/CloudGate";
import { requestPersistentStorage } from "@/lib/report-storage";
import { getCloudSyncState, getLastSyncFailure, hasPendingCloudSync, type CloudSyncState, type SyncFailure } from "@/lib/cloud-workspace";
import { Cloud, CloudOff, DoorOpen, FileText, List, LogOut, Ruler, Save, Zap } from "lucide-react";

export function Layout() {
  const location = useLocation();
  const navigate = useNavigate();
  const isDashboard = location.pathname === "/";
  const [reportData, setReportData] = useState<any>(null);
  const [syncState, setSyncState] = useState<CloudSyncState>(() => getCloudSyncState());
  const [syncFailure, setSyncFailure] = useState<SyncFailure | null>(() => getLastSyncFailure());
  const [syncProgress, setSyncProgress] = useState<number | null>(null);
  const cloud = useCloud();
  const effectiveSyncState = cloud.available ? syncState : "offline";

  useEffect(() => {
    const handleSyncState = (event: Event) => {
      const detail = (event as CustomEvent)?.detail || {};
      if (detail.state) setSyncState(detail.state);
      if (detail.state === "error") setSyncFailure(detail.failure || getLastSyncFailure());
      if (detail.state === "syncing") setSyncProgress(typeof detail.progress === "number" ? detail.progress : null);
      if (detail.state === "synced") { setSyncFailure(null); setSyncProgress(null); }
    };
    // Ask before closing the tab while a report is still uploading to the cloud.
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasPendingCloudSync()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    requestPersistentStorage();
    window.addEventListener("proofit-cloud-sync-state", handleSyncState);
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("proofit-cloud-sync-state", handleSyncState);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const data = await loadCurrentReport();
        if (!cancelled) {
          setReportData(data);
        }
      } catch (error) {
        console.error("Failed to load report data", error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [location.pathname]);

  const requestEditorSave = () =>
    new Promise<void>((resolve) => {
      if (location.pathname !== "/editor") {
        resolve();
        return;
      }

      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        resolve();
      };

      window.dispatchEvent(
        new CustomEvent("proofit-request-save-draft", {
          detail: {
            onSaved: finish,
          },
        })
      );

      window.setTimeout(finish, 300);
    });

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 font-sans text-slate-900">
      {/* Top Navigation Bar */}
      <header className="bg-white border-b border-slate-200 flex justify-between items-center px-4 sm:px-6 h-16 shrink-0 sticky top-0 z-50">
        <div className="flex items-center gap-8 h-full">
          <span className="text-xl font-bold tracking-tight">
            <span className="text-orange-700">ProofIT</span> <span className="text-slate-800">AI</span>
          </span>
          <nav className="hidden md:flex items-center h-full gap-6">
            <NavLink
              to="/"
              className={({ isActive }) =>
                cn(
                  "text-sm font-medium transition-colors h-full flex items-center border-b-2",
                  isActive
                    ? "text-orange-700 border-orange-600"
                    : "text-slate-500 border-transparent hover:text-orange-700"
                )
              }
            >
              Project Dashboard
            </NavLink>
            <NavLink
              to="/editor"
              className={({ isActive }) =>
                cn(
                  "text-sm font-medium transition-colors h-full flex items-center border-b-2",
                  isActive
                    ? "text-orange-700 border-orange-600"
                    : "text-slate-500 border-transparent hover:text-orange-700"
                )
              }
            >
              Editor
            </NavLink>
            <NavLink
              to="/review"
              className={({ isActive }) =>
                cn(
                  "text-sm font-medium transition-colors h-full flex items-center border-b-2",
                  isActive
                    ? "text-orange-700 border-orange-600"
                    : "text-slate-500 border-transparent hover:text-orange-700"
                )
              }
            >
              Review & Export
            </NavLink>
          </nav>
        </div>
        <div className="flex items-center gap-2 sm:gap-3">
          <div
            className={cn(
              "hidden sm:flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium",
              effectiveSyncState === "synced" || effectiveSyncState === "syncing" || !cloud.available
                ? "bg-slate-100 text-slate-600"
                : "bg-red-50 text-red-700 ring-1 ring-red-200"
            )}
            aria-live="polite"
          >
            {effectiveSyncState === "synced" || effectiveSyncState === "syncing" ? <Cloud className="size-3.5 text-emerald-600" /> : <CloudOff className={cn("size-3.5", cloud.available ? "text-red-600" : "text-amber-600")} />}
            {!cloud.available
              ? "Local mode"
              : effectiveSyncState === "syncing"
                ? `Uploading to cloud…${syncProgress !== null && syncProgress > 0 && syncProgress < 100 ? ` ${syncProgress}%` : ""}`
                : effectiveSyncState === "error"
                  ? <span title={syncFailure ? `${syncFailure.stage === "upload" ? "Upload" : "Saving to the shared list"} failed: ${syncFailure.message}` : undefined}>Not in cloud yet, retrying{syncFailure ? <span className="ml-1 hidden max-w-[22rem] truncate align-bottom font-normal lg:inline-block">({syncFailure.stage === "upload" ? `upload stopped at ${syncFailure.uploadedPercent}%` : "shared list"}: {syncFailure.message})</span> : null}</span>
                  : effectiveSyncState === "offline"
                    ? "Not in cloud, no connection"
                    : effectiveSyncState === "auth"
                      ? "Not in cloud, signed out"
                      : effectiveSyncState === "reload"
                        ? "Reload to keep saving"
                        : effectiveSyncState === "conflict"
                          ? "Newer version exists"
                          : "Cloud saved"}
            {cloud.available && (effectiveSyncState === "auth" || effectiveSyncState === "reload") && (
              <button type="button" onClick={() => window.location.reload()} className="ml-1 rounded-full bg-red-700 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600">
                {effectiveSyncState === "auth" ? "Sign in" : "Reload"}
              </button>
            )}
          </div>
          <Button
            variant="ghost"
            className="hidden sm:inline-flex shadow-sm"
            onClick={() => {
              void requestEditorSave();
            }}
          >
            <Save className="mr-2 size-4" /> Save Draft
          </Button>
          <Button 
            className="shadow-sm"
            onClick={async () => {
              if (location.pathname !== '/review') {
                await requestEditorSave();
                navigate('/review?download=true');
              } else {
                window.dispatchEvent(new CustomEvent('generate-pdf'));
              }
            }}
          >
            Generate PDF
          </Button>
          {cloud.available && cloud.authenticated && isDashboard && (
            <Button variant="ghost" size="icon" onClick={() => void cloud.signOut()} aria-label="Sign out">
              <LogOut className="size-4" />
            </Button>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex flex-1 overflow-hidden">
        {/* Side Navigation Bar (Hidden on Dashboard) */}
        {!isDashboard && (
          <aside className="hidden lg:flex flex-col w-64 bg-slate-100 border-r border-slate-200 py-6 shrink-0">
            <div className="px-6 mb-8">
              <h2 className="text-sm font-bold text-zinc-900 uppercase tracking-tight">
                Inspection Report #{reportData?.reportId || "402"}
              </h2>
              <p className="text-xs font-semibold text-slate-500 mt-1 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                In progress
              </p>
            </div>
            <nav className="flex-1 space-y-1 px-2 overflow-y-auto">
              <SidebarLink icon="FileText" label="Summary" />
              <SidebarLink icon="List" label="Table of Contents" />
              {reportData?.rooms?.map((room: any, index: number) => (
                <SidebarLink key={index} icon="DoorOpen" label={room.name as string} active={index === 0} />
              ))}
              {!reportData?.rooms && (
                <>
                  <SidebarLink icon="DoorOpen" label="Room-by-Room" active />
                  <SidebarLink icon="Ruler" label="Structural" />
                  <SidebarLink icon="Zap" label="Electrical" />
                </>
              )}
            </nav>
            <div className="px-4 mt-auto">
              <Button
                variant="outline"
                className="w-full shadow-sm"
              >
                + Add Section
              </Button>
            </div>
          </aside>
        )}
        <main className="flex-1 overflow-hidden relative flex flex-col">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

const icons = {
  FileText,
  List,
  DoorOpen,
  Ruler,
  Zap,
};

function SidebarLink({
  icon,
  label,
  active,
}: {
  icon: keyof typeof icons;
  label: string;
  active?: boolean;
  key?: React.Key;
}) {
  const Icon = icons[icon];
  return (
    <div
      className={cn(
        "flex items-center gap-3 px-4 py-3 rounded-lg cursor-pointer transition-colors",
        active
          ? "bg-white text-orange-700 shadow-sm"
          : "text-slate-600 hover:bg-slate-200/50"
      )}
    >
      <Icon className="w-5 h-5 shrink-0" />
      <span className="text-xs font-semibold uppercase tracking-wider truncate">
        {label}
      </span>
    </div>
  );
}
