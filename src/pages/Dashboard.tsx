import React, { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as mammoth from "mammoth";
import JSZip from "jszip";
import { saveAs } from "file-saver";
import {
  AlertCircle, Archive, Check, CheckCircle2, ChevronDown, Cloud, Download, Eye,
  FileArchive, FilePlus2, FileText, FolderOpen, Image as ImageIcon, Loader2,
  History, Pencil, Plus, RefreshCw, Search, ShieldCheck, Trash2, Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { LocalStoragePanel } from "@/components/LocalStoragePanel";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCloud } from "@/components/CloudGate";
import {
  clearCurrentReport, deleteReportRecord, ensureUniqueReportId, loadCurrentReport,
  loadReportBranding, loadReportHistory, loadReportRecord, loadReportRecords,
  markReportAsDownloaded, normalizeCoverPage, normalizeExtractedInfo, normalizeHistoryEntry,
  replaceReportRecords, saveCurrentReport, saveReportBranding, saveReportHistory,
  saveReportRecord, setCurrentReportById, type ReportBrandingAssets, type ReportHistoryEntry,
} from "@/lib/report-storage";
import {
  applyReportSave, deleteCloudBlobs, fetchPrivateBlob, getEntryRevision, getEntryVersions,
  loadCloudReport, loadCloudWorkspace, updateCloudWorkspace, uploadCloudReport, uploadWorkspaceDocument,
  type CloudWorkspace, type ReportVersion, type WorkspaceDocument,
} from "@/lib/cloud-workspace";
import { prepareReportForEditing, restoreReportVersion, resumeUnsyncedReports } from "@/lib/report-sync";
import { SESSION_ID, getDeviceName, removeSyncMeta, setDeviceName, setSyncMeta } from "@/lib/sync-meta";
import { generateStructuredPdf } from "@/lib/review-docpdf";

type LibraryKind = "report" | "document";
const blankWorkspace = (): CloudWorkspace => ({ version: 1, reports: [], documents: [], branding: {}, updatedAt: new Date(0).toISOString() });
const safeFileName = (value: string) => value.replace(/[<>:"/\\|?*\x00-\x1F]/g, "-").replace(/\s+/g, " ").trim() || "Untitled";
const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
};
const statusLabel = (status: ReportHistoryEntry["status"]) => status === "complete" ? "Complete" : status === "reviewing" ? "In review" : "Draft";

export function Dashboard() {
  const navigate = useNavigate();
  const cloud = useCloud();
  const reportInputRef = useRef<HTMLInputElement>(null);
  const documentInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const watermarkInputRef = useRef<HTMLInputElement>(null);
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [workspace, setWorkspace] = useState<CloudWorkspace>(blankWorkspace);
  const [reportHistory, setReportHistory] = useState<ReportHistoryEntry[]>([]);
  const [documents, setDocuments] = useState<WorkspaceDocument[]>([]);
  const [branding, setBranding] = useState<ReportBrandingAssets>({});
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [selectedReport, setSelectedReport] = useState<ReportHistoryEntry | null>(null);
  const [editedReportName, setEditedReportName] = useState("");
  const [editedReportInfo, setEditedReportInfo] = useState({ address: "", client: "", inspector: "", inspectionDate: "" });
  const [searchQuery, setSearchQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | LibraryKind>("all");
  const [isLoading, setIsLoading] = useState(true);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStep, setProcessingStep] = useState("");
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [deviceName, setDeviceNameState] = useState(() => getDeviceName());

  const normalizeMissingText = (value: unknown) => {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    return /^(not specified|address not specified|not extracted|n\/a|na|none|null|undefined|unknown)$/i.test(trimmed) ? "" : trimmed;
  };
  const textContainsCandidate = (sourceText: string, candidate: string) => {
    const source = sourceText.toLowerCase().replace(/[^a-z0-9]/g, "");
    const target = candidate.toLowerCase().replace(/[^a-z0-9]/g, "");
    return Boolean(source && target.length >= 6 && source.includes(target));
  };
  const getNextDocumentName = (history: ReportHistoryEntry[]) => {
    const max = history.reduce((current, report) => {
      const match = report.name.match(/^Document\s+(\d+)$/i);
      return match ? Math.max(current, Number(match[1])) : current;
    }, 0);
    return `Document ${max + 1}`;
  };
  const normalizeStructuredRooms = (rooms: any, sourceText: string) => {
    const normalized = Array.isArray(rooms) ? rooms.map((room) => ({
      name: typeof room?.name === "string" ? room.name.trim() : "",
      elements: Array.isArray(room?.elements) ? room.elements.map((element: any) => ({
        name: typeof element?.name === "string" && element.name.trim() ? element.name : "New Element",
        condition: ["pass", "maintenance", "fail"].includes(element?.condition) ? element.condition : "pass",
        notes: typeof element?.notes === "string" ? element.notes : "",
      })) : [],
    })).filter((room) => room.name) : [];
    if (normalized.length > 0) return normalized;
    const lines = Array.from(new Set(sourceText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)));
    const isRoomList = lines.length > 0 && lines.length <= 50 && lines.every((line) => line.length <= 120 && !/[.:]/.test(line));
    return isRoomList ? lines.map((name) => ({ name, elements: [] })) : [];
  };

  const applyWorkspace = (next: CloudWorkspace) => {
    const nextReports = next.reports.map(normalizeHistoryEntry);
    const nextBranding = next.branding || {};
    setWorkspace(next); setReportHistory(nextReports); setDocuments(next.documents || []); setBranding(nextBranding);
    saveReportHistory(nextReports); saveReportBranding(nextBranding);
  };
  /** Uploads reports that only exist on this computer and adds them to the shared index (never replaces existing cloud reports). */
  const uploadLocalReports = async (entries: ReportHistoryEntry[], records: Record<string, any>, extra?: (workspace: CloudWorkspace) => CloudWorkspace) => {
    const uploads: { entry: ReportHistoryEntry; path: string; size: number }[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      const record = records[entries[i].id];
      if (!record) continue;
      setProcessingStep(`Uploading report ${i + 1} of ${entries.length}…`);
      const uploaded = await uploadCloudReport(record);
      uploads.push({ entry: entries[i], path: uploaded.pathname, size: uploaded.size });
    }
    const device = getDeviceName();
    const accepted = new Map<string, number>();
    const next = await updateCloudWorkspace((current) => {
      accepted.clear();
      let working = extra ? extra(current) : current;
      for (const item of uploads) {
        const existing = working.reports.find((entry) => entry.id === item.entry.id);
        // A report that already exists in the cloud is left alone; the upload is kept as a spare copy only.
        if (existing) continue;
        const result = applyReportSave(working, { entry: item.entry, path: item.path, size: item.size, baseRevision: 0, device, session: SESSION_ID });
        working = result.workspace;
        accepted.set(item.entry.id, getEntryRevision(result.entry));
      }
      return working;
    });
    const unused = uploads.filter((item) => !accepted.has(item.entry.id)).map((item) => item.path);
    if (unused.length > 0) void deleteCloudBlobs(unused).catch(() => undefined);
    accepted.forEach((revision, id) => setSyncMeta(id, { baseRevision: revision, dirty: false, session: SESSION_ID, savedAt: new Date().toISOString() }));
    return { workspace: next, uploaded: accepted.size, skipped: uploads.length - accepted.size };
  };
  const migrateLocalWorkspace = async (base: CloudWorkspace) => {
    const localHistory = loadReportHistory();
    const localRecords = await loadReportRecords();
    if (localHistory.length === 0 || Object.keys(localRecords).length === 0) return base;
    setProcessingStep("Moving existing reports into the private cloud workspace…");
    return (await uploadLocalReports(localHistory, localRecords, (current) => ({ ...current, branding: Object.keys(current.branding || {}).length > 0 ? current.branding : loadReportBranding() }))).workspace;
  };
  const refreshWorkspace = async () => {
    setIsLoading(true);
    try {
      if (cloud.available && cloud.authenticated) {
        let next = await loadCloudWorkspace();
        // First run only: a workspace file that has never been written (no etag) is seeded from this computer.
        if (!next.etag && next.reports.length === 0 && next.documents.length === 0) next = await migrateLocalWorkspace(next);
        applyWorkspace(next);
        const unsynced = await resumeUnsyncedReports(next);
        if (unsynced.diverged.length > 0) {
          const names = unsynced.diverged.map((id) => next.reports.find((entry) => entry.id === id)?.name || id).join(", ");
          setMessage({ tone: "error", text: `This computer has changes to ${names} that were never uploaded, and someone else has saved newer work since. Open the report: your copy will be kept under Previous versions.` });
        }
      } else {
        const history = loadReportHistory(); const nextBranding = loadReportBranding();
        setReportHistory(history); setBranding(nextBranding); setWorkspace({ ...blankWorkspace(), reports: history, branding: nextBranding });
      }
    } catch (error: any) {
      setMessage({ tone: "error", text: error?.message || "Unable to load the cloud workspace. Local reports are still available." });
      setReportHistory(loadReportHistory()); setBranding(loadReportBranding());
    } finally { setIsLoading(false); setProcessingStep(""); }
  };
  useEffect(() => { void refreshWorkspace(); }, [cloud.available, cloud.authenticated]);
  useEffect(() => {
    // A report finished uploading in the background: show its new revision in the list.
    const handleReportSaved = () => { if (cloud.available && cloud.authenticated) void loadCloudWorkspace().then(applyWorkspace).catch(() => undefined); };
    window.addEventListener("proofit-cloud-report-saved", handleReportSaved);
    return () => window.removeEventListener("proofit-cloud-report-saved", handleReportSaved);
  }, [cloud.available, cloud.authenticated]);
  useEffect(() => {
    if (!selectedReport) return;
    setEditedReportName(selectedReport.name);
    setEditedReportInfo({ address: selectedReport.info.address || selectedReport.address || "", client: selectedReport.info.client || "", inspector: selectedReport.info.inspector || "", inspectionDate: selectedReport.info.inspectionDate || "" });
  }, [selectedReport]);

  const libraryItems = useMemo(() => {
    const reports = reportHistory.map((report) => ({ key: `report:${report.id}`, kind: "report" as const, id: report.id, name: report.name, detail: report.info.address || report.address || report.sourceFileName || "Inspection report", updatedAt: report.updatedAt || report.uploadDate, report }));
    const docs = documents.map((document) => ({ key: `document:${document.id}`, kind: "document" as const, id: document.id, name: document.name, detail: `${document.contentType || "Document"} · ${formatBytes(document.size)}`, updatedAt: document.uploadedAt, document }));
    const query = searchQuery.trim().toLowerCase();
    return [...reports, ...docs].filter((item) => kindFilter === "all" || item.kind === kindFilter).filter((item) => !query || `${item.name} ${item.detail}`.toLowerCase().includes(query)).sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }, [reportHistory, documents, searchQuery, kindFilter]);
  const selectedCount = selectedKeys.size;
  const allVisibleSelected = libraryItems.length > 0 && libraryItems.every((item) => selectedKeys.has(item.key));
  const toggleSelected = (key: string) => setSelectedKeys((current) => { const next = new Set(current); next.has(key) ? next.delete(key) : next.add(key); return next; });
  const toggleSelectAll = () => setSelectedKeys((current) => { const next = new Set(current); libraryItems.forEach((item) => allVisibleSelected ? next.delete(item.key) : next.add(item.key)); return next; });

  const buildBlankReport = () => {
    const defaults = loadReportBranding().defaultCoverPage;
    return { reportId: ensureUniqueReportId(""), name: getNextDocumentName(loadReportHistory()), propertyAddress: "", inspectionDate: "", info: normalizeExtractedInfo(undefined), executiveSummary: "", executiveSummaryHtml: "", imagesPerLine: 2, rooms: [], sourceFileName: "Created manually", coverPage: normalizeCoverPage(undefined, { ...(defaults || {}), title: defaults?.title || "Home Inspection Report", inspectedOn: "", inspectedBy: "", address: "" }) };
  };
  const handleCreateBlankReport = async () => {
    setIsProcessing(true);
    try { await saveCurrentReport(buildBlankReport()); navigate("/editor"); }
    catch (error: any) { setMessage({ tone: "error", text: error?.message || "Unable to create a report." }); }
    finally { setIsProcessing(false); }
  };
  const addSourceDocument = async (file: File) => {
    if (!cloud.available || !cloud.authenticated) return null;
    const document = await uploadWorkspaceDocument(file);
    const next = await updateCloudWorkspace((current) => ({ ...current, documents: [document, ...current.documents.filter((entry) => entry.id !== document.id)] }));
    applyWorkspace(next); return document;
  };
  const handleReportUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; event.target.value = ""; if (!file) return;
    setIsProcessing(true); setMessage(null); setProcessingStep("Uploading source document…");
    try {
      const sourceDocument = await addSourceDocument(file); let text = ""; const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith(".docx")) text = (await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })).value;
      else if (lowerName.endsWith(".txt")) text = await file.text();
      else if (!lowerName.endsWith(".pdf")) throw new Error("Upload a .docx, .txt, or .pdf inspection document.");
      setProcessingStep("Analyzing document with AI…");
      const response = await fetch("/api/ai/extract", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, blobPath: lowerName.endsWith(".pdf") ? sourceDocument?.pathname : undefined, mimeType: file.type || "application/pdf" }) });
      const structuredData = await response.json(); if (!response.ok) throw new Error(structuredData?.error || "AI extraction failed.");
      structuredData.rooms = normalizeStructuredRooms(structuredData.rooms, text);
      const extractedAddress = normalizeMissingText(structuredData.propertyAddress);
      const verifiedAddress = text.trim() && extractedAddress && !textContainsCandidate(text, extractedAddress) ? "" : extractedAddress;
      structuredData.propertyAddress = verifiedAddress;
      structuredData.info = normalizeExtractedInfo({ ...(structuredData.info || {}), address: verifiedAddress }, { address: verifiedAddress, inspectionDate: structuredData.inspectionDate });
      structuredData.reportId = ensureUniqueReportId(structuredData.reportId); structuredData.sourceFileName = file.name; structuredData.sourceDocumentPath = sourceDocument?.pathname;
      structuredData.name = structuredData.info.address?.split(",")[0] || getNextDocumentName(loadReportHistory());
      const defaults = loadReportBranding().defaultCoverPage;
      structuredData.coverPage = normalizeCoverPage(structuredData.coverPage, { ...(defaults || {}), title: structuredData.coverPage?.title || defaults?.title || "Home Inspection Report", inspectedOn: structuredData.info.inspectionDate || structuredData.inspectionDate, inspectedBy: structuredData.info.inspector, address: structuredData.info.address || structuredData.propertyAddress });
      setProcessingStep("Saving report…"); await saveCurrentReport(structuredData); navigate("/editor");
    } catch (error: any) { setMessage({ tone: "error", text: error?.message || "Unable to process this document." }); }
    finally { setIsProcessing(false); setProcessingStep(""); }
  };
  const handleDocumentUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []); event.target.value = ""; if (!files.length) return;
    if (!cloud.available || !cloud.authenticated) { setMessage({ tone: "error", text: "Document storage is available after deploying with a private Vercel Blob store." }); return; }
    setIsProcessing(true); setMessage(null);
    try {
      const uploaded: WorkspaceDocument[] = [];
      for (let i = 0; i < files.length; i += 1) { setProcessingStep(`Uploading document ${i + 1} of ${files.length}…`); uploaded.push(await uploadWorkspaceDocument(files[i])); }
      const next = await updateCloudWorkspace((current) => ({ ...current, documents: [...uploaded, ...current.documents] })); applyWorkspace(next);
      setMessage({ tone: "success", text: `${uploaded.length} document${uploaded.length === 1 ? "" : "s"} added to the workspace.` });
    } catch (error: any) { setMessage({ tone: "error", text: error?.message || "Unable to upload documents." }); }
    finally { setIsProcessing(false); setProcessingStep(""); }
  };
  const openReport = async (report: ReportHistoryEntry, target: "editor" | "review" = "editor") => {
    setIsProcessing(true); setProcessingStep("Opening the latest version…");
    try {
      const prepared = await prepareReportForEditing(report.id);
      if (!prepared.report) throw new Error("The report data could not be found.");
      if (prepared.workspace) applyWorkspace(prepared.workspace);
      navigate(target === "review" ? "/review?download=true" : "/editor");
    } catch (error: any) { setMessage({ tone: "error", text: error?.message || "Unable to open this report." }); }
    finally { setIsProcessing(false); setProcessingStep(""); }
  };
  const handleRestoreVersion = async (report: ReportHistoryEntry, version: ReportVersion) => {
    const label = `${new Date(version.savedAt).toLocaleString()}${version.by ? ` from ${version.by}` : ""}`;
    if (!window.confirm(`Make the copy saved ${label} the current version of “${report.name}”? The version it replaces stays in this list.`)) return;
    setIsProcessing(true); setMessage(null); setProcessingStep("Restoring the selected version…");
    try {
      await restoreReportVersion(report.id, version);
      const next = await loadCloudWorkspace(); applyWorkspace(next);
      const restored = next.reports.find((entry) => entry.id === report.id);
      setSelectedReport(restored ? normalizeHistoryEntry(restored) : null);
      setMessage({ tone: "success", text: `Restored the copy saved ${label}.` });
    } catch (error: any) { setMessage({ tone: "error", text: error?.message || "Unable to restore this version." }); }
    finally { setIsProcessing(false); setProcessingStep(""); }
  };
  const handleViewDocument = async (document: WorkspaceDocument, download = false) => {
    const popup = download ? null : window.open("about:blank", "_blank");
    try {
      const blob = await fetchPrivateBlob(document.pathname);
      if (download) saveAs(blob, document.name);
      else { const url = URL.createObjectURL(blob); if (popup) popup.location.href = url; else window.open(url, "_blank", "noopener,noreferrer"); window.setTimeout(() => URL.revokeObjectURL(url), 60_000); }
    } catch (error: any) { popup?.close(); setMessage({ tone: "error", text: error?.message || "Unable to open this document." }); }
  };
  const handleSaveReportInfo = async () => {
    if (!selectedReport) return;
    const info = normalizeExtractedInfo(editedReportInfo, { address: selectedReport.address });
    const name = editedReportName.trim() || selectedReport.name;
    setIsProcessing(true); setMessage(null); setProcessingStep("Saving report details…");
    try {
      // Always start from the latest copy so renaming can never push an out-of-date report over newer work.
      const prepared = await prepareReportForEditing(selectedReport.id);
      const localHistory = loadReportHistory();
      const renamedEntry = normalizeHistoryEntry({ ...(localHistory.find((entry) => entry.id === selectedReport.id) || selectedReport), name, address: info.address, info });
      saveReportHistory(localHistory.some((entry) => entry.id === renamedEntry.id) ? localHistory.map((entry) => entry.id === renamedEntry.id ? renamedEntry : entry) : [renamedEntry, ...localHistory]);
      if (prepared.report) {
        const record = prepared.report;
        await saveCurrentReport({ ...record, name, propertyAddress: info.address, inspectionDate: info.inspectionDate, info, coverPage: normalizeCoverPage(record.coverPage, { inspectedOn: info.inspectionDate, inspectedBy: info.inspector, address: info.address }) });
      }
      if (cloud.available && cloud.authenticated) {
        applyWorkspace(await updateCloudWorkspace((current) => ({ ...current, reports: current.reports.map((entry) => entry.id === renamedEntry.id ? { ...entry, name, address: info.address, info } : entry) })));
      } else {
        setReportHistory(loadReportHistory());
      }
      setSelectedReport(renamedEntry); setMessage({ tone: "success", text: "Report details saved." });
    } catch (error: any) { setMessage({ tone: "error", text: error?.message || "Unable to save the report details." }); }
    finally { setIsProcessing(false); setProcessingStep(""); }
  };
  const deleteReport = async (report: ReportHistoryEntry) => {
    if (!window.confirm(`Delete “${report.name}” and its saved report data?`)) return;
    await deleteReportRecord(report.id); const nextHistory = reportHistory.filter((entry) => entry.id !== report.id); saveReportHistory(nextHistory); setReportHistory(nextHistory);
    removeSyncMeta(report.id);
    if (cloud.available && cloud.authenticated) {
      let paths: string[] = [];
      applyWorkspace(await updateCloudWorkspace((current) => {
        const target = current.reports.find((entry) => entry.id === report.id);
        paths = target ? Array.from(new Set(getEntryVersions(target).map((version) => version.path))) : [];
        return { ...current, reports: current.reports.filter((entry) => entry.id !== report.id) };
      }));
      if (paths.length > 0) await deleteCloudBlobs(paths).catch(() => undefined);
    }
    if ((await loadCurrentReport())?.reportId === report.id) clearCurrentReport(); setSelectedReport(null); setSelectedKeys((keys) => new Set([...keys].filter((key) => key !== `report:${report.id}`)));
  };
  const deleteDocument = async (document: WorkspaceDocument) => {
    if (!window.confirm(`Delete “${document.name}” from the workspace?`)) return;
    await deleteCloudBlobs([document.pathname]); applyWorkspace(await updateCloudWorkspace((current) => ({ ...current, documents: current.documents.filter((entry) => entry.id !== document.id) })));
    setSelectedKeys((keys) => new Set([...keys].filter((key) => key !== `document:${document.id}`)));
  };
  const handleBulkDownload = async () => {
    if (!selectedCount) return; setIsProcessing(true); setMessage(null);
    try {
      const zip = new JSZip(); const latestReports = cloud.available && cloud.authenticated ? (await loadCloudWorkspace()).reports.map(normalizeHistoryEntry) : reportHistory; const selectedReports = latestReports.filter((report) => selectedKeys.has(`report:${report.id}`)); const selectedDocuments = documents.filter((document) => selectedKeys.has(`document:${document.id}`)); let completed = 0; const total = selectedReports.length + selectedDocuments.length;
      for (const report of selectedReports) { setProcessingStep(`Preparing ${++completed} of ${total}: ${report.name}`); const data = report.cloudPath ? await loadCloudReport(report.cloudPath) : await loadReportRecord(report.id); if (!data) continue; zip.file(`${safeFileName(report.name)}.pdf`, await generateStructuredPdf(data, branding, undefined, { download: false })); markReportAsDownloaded(report.id); }
      for (const document of selectedDocuments) { setProcessingStep(`Preparing ${++completed} of ${total}: ${document.name}`); zip.file(safeFileName(document.name), await fetchPrivateBlob(document.pathname)); }
      if (cloud.available && cloud.authenticated && selectedReports.length > 0) {
        const downloadedIds = new Set(selectedReports.map((report) => report.id));
        applyWorkspace(await updateCloudWorkspace((current) => ({
          ...current,
          reports: current.reports.map((report) => downloadedIds.has(report.id) ? { ...report, status: "complete", progress: 100, downloadDate: new Date().toISOString() } : report),
        })));
      }
      setProcessingStep("Compressing selected files…"); saveAs(await zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } }), `ProofIT_Workspace_${new Date().toISOString().slice(0, 10)}.zip`);
      setMessage({ tone: "success", text: `${total} selected item${total === 1 ? "" : "s"} downloaded together.` }); setSelectedKeys(new Set()); await refreshWorkspace();
    } catch (error: any) { setMessage({ tone: "error", text: error?.message || "Bulk download could not be completed." }); }
    finally { setIsProcessing(false); setProcessingStep(""); }
  };

  const readImageAsDataUrl = (file: File, maxDimension: number) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => { const image = new Image(); image.onload = () => { const scale = Math.min(1, maxDimension / Math.max(image.width, image.height)); const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale)); const context = canvas.getContext("2d"); if (!context) return reject(new Error("Unable to prepare image.")); context.drawImage(image, 0, 0, canvas.width, canvas.height); resolve(canvas.toDataURL(file.type === "image/png" ? "image/png" : "image/jpeg", 0.86)); }; image.onerror = () => reject(new Error("Unable to load image.")); image.src = String(reader.result); }; reader.onerror = () => reject(new Error("Unable to read image.")); reader.readAsDataURL(file);
  });
  const saveBranding = async (next: ReportBrandingAssets) => { setBranding(next); saveReportBranding(next); if (cloud.available && cloud.authenticated) applyWorkspace(await updateCloudWorkspace((current) => ({ ...current, branding: next }))); };
  const handleBrandingUpload = async (key: "logoDataUrl" | "watermarkDataUrl", event: React.ChangeEvent<HTMLInputElement>) => { const file = event.target.files?.[0]; event.target.value = ""; if (!file) return; try { await saveBranding({ ...branding, [key]: await readImageAsDataUrl(file, key === "logoDataUrl" ? 900 : 1400) }); } catch (error: any) { setMessage({ tone: "error", text: error?.message || "Unable to save branding image." }); } };
  const exportBackup = async () => { const records = await loadReportRecords(); saveAs(new Blob([JSON.stringify({ version: 2, exportedAt: new Date().toISOString(), branding, reportHistory, savedReports: records, documents }, null, 2)], { type: "application/json" }), `ProofIT_Backup_${new Date().toISOString().slice(0, 10)}.json`); };
  const importBackup = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]; event.target.value = ""; if (!file) return; setIsProcessing(true);
    try {
      const parsed = JSON.parse(await file.text()); const records = parsed?.savedReports && typeof parsed.savedReports === "object" ? parsed.savedReports : {}; const history = Array.isArray(parsed?.reportHistory) ? parsed.reportHistory.map(normalizeHistoryEntry) : []; const nextBranding = parsed?.branding && typeof parsed.branding === "object" ? parsed.branding : {};
      if (cloud.available && cloud.authenticated) {
        // Add the backup's reports to the shared workspace. Reports that already exist in the cloud are never replaced.
        for (const entry of history) { const record = records[entry.id]; if (record) await saveReportRecord(record); }
        const result = await uploadLocalReports(history, records, (current) => ({ ...current, branding: Object.keys(current.branding || {}).length > 0 ? current.branding : nextBranding }));
        applyWorkspace(result.workspace);
        setMessage({ tone: "success", text: `${result.uploaded} report${result.uploaded === 1 ? "" : "s"} restored from backup.${result.skipped > 0 ? ` ${result.skipped} already in the workspace ${result.skipped === 1 ? "was" : "were"} left unchanged.` : ""}` });
      } else {
        await replaceReportRecords(records); saveReportHistory(history); saveReportBranding(nextBranding);
        applyWorkspace({ ...workspace, reports: history, branding: nextBranding }); setMessage({ tone: "success", text: `${history.length} reports restored from backup.` });
      }
    } catch (error: any) { setMessage({ tone: "error", text: error?.message || "Unable to import this backup." }); }
    finally { setIsProcessing(false); setProcessingStep(""); }
  };

  const completedCount = reportHistory.filter((report) => report.status === "complete").length;
  const draftCount = reportHistory.length - completedCount;
  return (
    <div className="flex-1 overflow-y-auto bg-slate-50">
      <input ref={reportInputRef} type="file" accept=".docx,.txt,.pdf" className="hidden" onChange={handleReportUpload} />
      <input ref={documentInputRef} type="file" multiple accept=".pdf,.doc,.docx,.txt,.rtf,.xlsx,.xls,.csv,image/*" className="hidden" onChange={handleDocumentUpload} />
      <input ref={logoInputRef} type="file" accept="image/*" className="hidden" onChange={(event) => handleBrandingUpload("logoDataUrl", event)} />
      <input ref={watermarkInputRef} type="file" accept="image/*" className="hidden" onChange={(event) => handleBrandingUpload("watermarkDataUrl", event)} />
      <input ref={backupInputRef} type="file" accept=".json,application/json" className="hidden" onChange={importBackup} />
      <div className="mx-auto w-full max-w-[1500px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <header className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div><div className="mb-2 flex items-center gap-2 text-sm font-semibold text-orange-700"><Cloud className="size-4" /> Master workspace</div><h1 className="text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">Reports & documents</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">One private library for source documents, editable inspections, and finished PDFs.</p><label className="mt-3 flex max-w-sm items-center gap-2 text-xs font-medium text-slate-500">This computer<Input value={deviceName} onChange={(event) => setDeviceNameState(event.target.value)} onBlur={() => setDeviceNameState(setDeviceName(deviceName))} placeholder="e.g. Rahul's laptop" maxLength={40} aria-describedby="device-name-hint" className="h-8 flex-1 text-xs" /></label><p id="device-name-hint" className="mt-1 text-xs text-slate-400">Shown to colleagues next to the versions you save.</p></div>
          <div className="grid grid-cols-2 gap-2 sm:flex"><Button variant="outline" className="h-11" onClick={() => documentInputRef.current?.click()} disabled={isProcessing}><Upload className="mr-2 size-4" /> Add documents</Button><Button className="h-11 bg-orange-700 hover:bg-orange-800" onClick={() => reportInputRef.current?.click()} disabled={isProcessing}><FilePlus2 className="mr-2 size-4" /> Import report</Button><Button variant="outline" className="col-span-2 h-11 sm:col-auto" onClick={handleCreateBlankReport} disabled={isProcessing}><Plus className="mr-2 size-4" /> Blank report</Button></div>
        </header>
        {(message || processingStep) && <div className={`mt-6 flex items-start gap-3 rounded-xl border px-4 py-3 text-sm ${message?.tone === "error" ? "border-red-200 bg-red-50 text-red-800" : "border-orange-200 bg-orange-50 text-orange-950"}`} role={message?.tone === "error" ? "alert" : "status"}>{isProcessing ? <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" /> : message?.tone === "error" ? <AlertCircle className="mt-0.5 size-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0" />}<span>{processingStep || message?.text}</span></div>}
        <section className="mt-7 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Workspace summary">
          {[{ label: "Total reports", value: reportHistory.length, icon: FileText, tone: "text-orange-700 bg-orange-50" }, { label: "Active drafts", value: draftCount, icon: Pencil, tone: "text-amber-700 bg-amber-50" }, { label: "Completed", value: completedCount, icon: Check, tone: "text-emerald-700 bg-emerald-50" }, { label: "Source documents", value: documents.length, icon: FolderOpen, tone: "text-violet-700 bg-violet-50" }].map((stat) => <Card key={stat.label} className="border-slate-200 shadow-none"><CardContent className="flex items-center justify-between p-5"><div><p className="text-sm font-medium text-slate-500">{stat.label}</p><p className="mt-1 text-2xl font-bold tabular-nums text-slate-950">{stat.value}</p></div><div className={`grid size-10 place-items-center rounded-xl ${stat.tone}`}><stat.icon className="size-5" /></div></CardContent></Card>)}
        </section>
        <details className="group mt-6 rounded-2xl border border-slate-200 bg-white shadow-sm"><summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 px-5 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-600"><div className="flex items-center gap-3"><ShieldCheck className="size-5 text-orange-700" /><div><p className="font-semibold text-slate-900">PDF branding & backup</p><p className="text-xs text-slate-500">Shared logo, watermark, and portable data backup</p></div></div><ChevronDown className="size-5 text-slate-400 transition-transform group-open:rotate-180" /></summary><div className="grid gap-5 border-t border-slate-200 p-5 lg:grid-cols-[1fr_1fr_auto]"><BrandAsset title="Page logo" description="Shown in the top-right of PDF pages." preview={branding.logoDataUrl} icon={<ImageIcon className="size-4" />} onUpload={() => logoInputRef.current?.click()} onRemove={branding.logoDataUrl ? () => void saveBranding({ ...branding, logoDataUrl: undefined }) : undefined} /><BrandAsset title="Watermark" description="Centered behind PDF content." preview={branding.watermarkDataUrl} icon={<Archive className="size-4" />} onUpload={() => watermarkInputRef.current?.click()} onRemove={branding.watermarkDataUrl ? () => void saveBranding({ ...branding, watermarkDataUrl: undefined }) : undefined} /><div className="flex min-w-48 flex-col gap-2 rounded-xl bg-slate-50 p-4"><Button variant="outline" onClick={exportBackup}><Download className="mr-2 size-4" /> Export backup</Button><Button variant="outline" onClick={() => backupInputRef.current?.click()}><Upload className="mr-2 size-4" /> Import backup</Button><p className="mt-1 text-xs leading-5 text-slate-500">Use backup files to migrate existing browser data into the cloud workspace.</p></div></div><LocalStoragePanel cloudReady={Boolean(cloud.enabled && cloud.authenticated)} /></details>
        <section className="mt-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex flex-col gap-3 border-b border-slate-200 p-4 lg:flex-row lg:items-center lg:justify-between"><div className="flex flex-1 flex-col gap-3 sm:flex-row"><label className="relative block max-w-xl flex-1"><span className="sr-only">Search reports and documents</span><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" /><Input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search by name, address, or file type…" className="h-11 pl-10 text-base sm:text-sm" /></label><div className="grid grid-cols-3 rounded-xl bg-slate-100 p-1" role="group" aria-label="Filter library">{(["all", "report", "document"] as const).map((kind) => <button key={kind} type="button" onClick={() => setKindFilter(kind)} className={`min-h-9 rounded-lg px-3 text-xs font-semibold capitalize transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 ${kindFilter === kind ? "bg-white text-slate-950 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>{kind === "all" ? "All" : `${kind}s`}</button>)}</div></div><div className="flex items-center gap-2">{selectedCount > 0 && <span className="mr-1 text-sm font-medium text-slate-600">{selectedCount} selected</span>}<Button variant="outline" onClick={handleBulkDownload} disabled={selectedCount === 0 || isProcessing}><FileArchive className="mr-2 size-4" /> Download together</Button><Button variant="ghost" size="icon" onClick={() => void refreshWorkspace()} disabled={isLoading} aria-label="Refresh workspace"><RefreshCw className={`size-4 ${isLoading ? "animate-spin" : ""}`} /></Button></div></div>
          <div className="hidden overflow-x-auto md:block"><table className="w-full border-collapse text-left"><thead><tr className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500"><th className="w-14 px-5 py-3"><Checkbox checked={allVisibleSelected} onCheckedChange={toggleSelectAll} aria-label="Select all visible items" /></th><th className="px-3 py-3">Name</th><th className="px-3 py-3">Type</th><th className="px-3 py-3">Status / size</th><th className="px-3 py-3">Last updated</th><th className="px-5 py-3 text-right">Actions</th></tr></thead><tbody className="divide-y divide-slate-100">{libraryItems.map((item) => <tr key={item.key} className="group hover:bg-slate-50/80"><td className="px-5 py-4"><Checkbox checked={selectedKeys.has(item.key)} onCheckedChange={() => toggleSelected(item.key)} aria-label={`Select ${item.name}`} /></td><td className="max-w-md px-3 py-4"><div className="flex items-center gap-3"><div className={`grid size-10 shrink-0 place-items-center rounded-xl ${item.kind === "report" ? "bg-orange-50 text-orange-700" : "bg-violet-50 text-violet-700"}`}>{item.kind === "report" ? <FileText className="size-5" /> : <FolderOpen className="size-5" />}</div><div className="min-w-0"><p className="truncate font-semibold text-slate-950">{item.name}</p><p className="mt-0.5 truncate text-xs text-slate-500">{item.detail}</p></div></div></td><td className="px-3 py-4 text-sm capitalize text-slate-600">{item.kind}</td><td className="px-3 py-4">{item.kind === "report" ? <StatusBadge status={item.report.status} /> : <span className="text-sm text-slate-600">{formatBytes(item.document.size)}</span>}</td><td className="whitespace-nowrap px-3 py-4 text-sm text-slate-600">{new Date(item.updatedAt).toLocaleDateString()}</td><td className="px-5 py-4"><div className="flex justify-end gap-1">{item.kind === "report" ? <><Button variant="ghost" size="sm" onClick={() => setSelectedReport(item.report)}><Eye className="mr-2 size-4" /> View</Button><Button variant="ghost" size="sm" onClick={() => void openReport(item.report)}><Pencil className="mr-2 size-4" /> Edit</Button><Button variant="ghost" size="sm" onClick={() => void openReport(item.report, "review")}><Download className="mr-2 size-4" /> PDF</Button><Button variant="ghost" size="icon" className="text-slate-400 hover:text-red-700" onClick={() => void deleteReport(item.report)} aria-label={`Delete ${item.name}`}><Trash2 className="size-4" /></Button></> : <><Button variant="ghost" size="sm" onClick={() => void handleViewDocument(item.document)}><Eye className="mr-2 size-4" /> View</Button><Button variant="ghost" size="sm" onClick={() => void handleViewDocument(item.document, true)}><Download className="mr-2 size-4" /> Download</Button><Button variant="ghost" size="icon" className="text-slate-400 hover:text-red-700" onClick={() => void deleteDocument(item.document)} aria-label={`Delete ${item.name}`}><Trash2 className="size-4" /></Button></>}</div></td></tr>)}</tbody></table></div>
          <div className="divide-y divide-slate-100 md:hidden">{libraryItems.map((item) => <article key={item.key} className="p-4"><div className="flex items-start gap-3"><Checkbox checked={selectedKeys.has(item.key)} onCheckedChange={() => toggleSelected(item.key)} aria-label={`Select ${item.name}`} className="mt-1" /><div className="min-w-0 flex-1"><div className="flex items-start justify-between gap-3"><div><p className="font-semibold text-slate-950">{item.name}</p><p className="mt-1 text-xs leading-5 text-slate-500">{item.detail}</p></div>{item.kind === "report" ? <StatusBadge status={item.report.status} /> : <span className="text-xs font-medium text-slate-500">{formatBytes(item.document.size)}</span>}</div><div className="mt-3 grid grid-cols-2 gap-2">{item.kind === "report" ? <><Button variant="outline" size="sm" onClick={() => void openReport(item.report)}><Pencil className="mr-2 size-4" /> Edit</Button><Button variant="outline" size="sm" onClick={() => void openReport(item.report, "review")}><Download className="mr-2 size-4" /> PDF</Button></> : <><Button variant="outline" size="sm" onClick={() => void handleViewDocument(item.document)}><Eye className="mr-2 size-4" /> View</Button><Button variant="outline" size="sm" onClick={() => void handleViewDocument(item.document, true)}><Download className="mr-2 size-4" /> Download</Button></>}</div></div></div></article>)}</div>
          {!isLoading && libraryItems.length === 0 && <div className="grid place-items-center px-6 py-20 text-center"><div className="grid size-12 place-items-center rounded-2xl bg-slate-100 text-slate-500"><FolderOpen className="size-6" /></div><h2 className="mt-4 text-lg font-semibold text-slate-900">No matching files</h2><p className="mt-1 max-w-sm text-sm leading-6 text-slate-500">Import an inspection report or add supporting documents to start the master workspace.</p></div>}
        </section>
      </div>
      <Dialog open={Boolean(selectedReport)} onOpenChange={(open) => !open && setSelectedReport(null)}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>{selectedReport?.name || "Report details"}</DialogTitle><DialogDescription>Edit the identifying information stored with this inspection report.</DialogDescription></DialogHeader><div className="grid gap-5 py-2 sm:grid-cols-2"><label className="text-sm font-medium text-slate-700 sm:col-span-2">Report name<Input value={editedReportName} onChange={(event) => setEditedReportName(event.target.value)} className="mt-2 h-11 text-base sm:text-sm" /></label><label className="text-sm font-medium text-slate-700 sm:col-span-2">Property address<Textarea value={editedReportInfo.address} onChange={(event) => setEditedReportInfo((current) => ({ ...current, address: event.target.value }))} className="mt-2 min-h-20 text-base sm:text-sm" /></label><label className="text-sm font-medium text-slate-700">Client<Input value={editedReportInfo.client} onChange={(event) => setEditedReportInfo((current) => ({ ...current, client: event.target.value }))} className="mt-2 h-11 text-base sm:text-sm" /></label><label className="text-sm font-medium text-slate-700">Inspector<Input value={editedReportInfo.inspector} onChange={(event) => setEditedReportInfo((current) => ({ ...current, inspector: event.target.value }))} className="mt-2 h-11 text-base sm:text-sm" /></label><label className="text-sm font-medium text-slate-700">Inspection date<Input value={editedReportInfo.inspectionDate} onChange={(event) => setEditedReportInfo((current) => ({ ...current, inspectionDate: event.target.value }))} className="mt-2 h-11 text-base sm:text-sm" /></label><div className="rounded-xl bg-slate-50 p-4 text-xs leading-5 text-slate-500"><p className="font-semibold text-slate-700">Report ID</p><p className="mt-1 break-all">{selectedReport?.id}</p></div>{selectedReport && cloud.available && cloud.authenticated && <VersionList report={selectedReport} disabled={isProcessing} onRestore={(version) => void handleRestoreVersion(selectedReport, version)} />}</div><DialogFooter className="gap-2 sm:justify-between"><Button variant="destructive" onClick={() => selectedReport && void deleteReport(selectedReport)}><Trash2 className="mr-2 size-4" /> Delete</Button><div className="flex gap-2"><Button variant="outline" onClick={() => selectedReport && void openReport(selectedReport)}><Pencil className="mr-2 size-4" /> Open editor</Button><Button onClick={() => void handleSaveReportInfo()} className="bg-orange-700 hover:bg-orange-800">Save changes</Button></div></DialogFooter></DialogContent></Dialog>
    </div>
  );
}

function VersionList({ report, disabled, onRestore }: { report: ReportHistoryEntry; disabled: boolean; onRestore: (version: ReportVersion) => void }) {
  const versions = getEntryVersions(report);
  if (versions.length === 0) return null;
  return (
    <div className="sm:col-span-2">
      <p className="flex items-center gap-2 text-sm font-medium text-slate-700"><History className="size-4 text-orange-700" /> Previous versions</p>
      <p className="mt-1 text-xs leading-5 text-slate-500">Saved copies kept in the cloud. Restoring one makes it the current version; nothing is deleted.</p>
      <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200">
        {versions.map((version) => {
          const isCurrent = !version.conflict && version.path === report.cloudPath;
          return (
            <li key={version.path} className="flex items-center justify-between gap-3 px-3 py-2.5 text-xs">
              <div className="min-w-0">
                <p className="font-semibold text-slate-800">{new Date(version.savedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}{isCurrent && <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">Current</span>}{version.conflict && <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">Not merged</span>}</p>
                <p className="mt-0.5 truncate text-slate-500">{version.conflict ? "Copy from a computer that was out of date" : "Saved"}{version.by ? ` · ${version.by}` : ""}{version.size ? ` · ${formatBytes(version.size)}` : ""}</p>
              </div>
              {!isCurrent && <Button variant="outline" size="sm" disabled={disabled} onClick={() => onRestore(version)}>Restore</Button>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
function StatusBadge({ status }: { status: ReportHistoryEntry["status"] }) {
  const classes = status === "complete" ? "bg-emerald-50 text-emerald-700" : status === "reviewing" ? "bg-orange-50 text-orange-700" : "bg-amber-50 text-amber-800";
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${classes}`}>{statusLabel(status)}</span>;
}
function BrandAsset({ title, description, preview, icon, onUpload, onRemove }: { title: string; description: string; preview?: string; icon: React.ReactNode; onUpload: () => void; onRemove?: () => void }) {
  return <div className="flex items-center gap-4 rounded-xl border border-slate-200 p-4"><div className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-xl bg-slate-100 text-slate-500">{preview ? <img src={preview} alt={`${title} preview`} className="h-full w-full object-contain p-1" /> : icon}</div><div className="min-w-0 flex-1"><p className="font-semibold text-slate-900">{title}</p><p className="mt-0.5 text-xs text-slate-500">{description}</p><div className="mt-2 flex gap-2"><button type="button" onClick={onUpload} className="text-xs font-semibold text-orange-700 hover:text-orange-900">{preview ? "Replace" : "Upload"}</button>{onRemove && <button type="button" onClick={onRemove} className="text-xs font-semibold text-red-700 hover:text-red-900">Remove</button>}</div></div></div>;
}
