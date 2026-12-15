import { useState, useEffect, useRef } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { ChevronDown, ChevronUp, Camera, ChevronLeft, ChevronRight, Edit2, Home, RotateCw, Plus, Minus, Trash2, Sparkles, PlusCircle, Save } from "lucide-react";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { AnnotatePopup } from "@/components/AnnotatePopup";
import { RichTextEditor } from "@/components/RichTextEditor";
import { ReportDisclaimerPage } from "@/components/ReportDisclaimerPage";
import { ReportCover } from "@/components/ReportCover";
import {
  DEFAULT_CONDITION_LABELS,
  type ConditionColorName,
  loadCurrentReport,
  loadReportBranding,
  normalizeConditionLabels,
  normalizeCoverPage,
  saveCurrentReport,
  saveReportBranding,
} from "@/lib/report-storage";
import {
  getCloudSyncState,
  getLastSyncFailure,
  getReportConflict,
  hasPendingCloudSync,
  pushCloudBranding,
  type CloudSyncState,
  type ReportConflictInfo,
} from "@/lib/cloud-workspace";
import { prepareReportForEditing } from "@/lib/report-sync";
import { recoverFromSaveFailure } from "@/lib/local-space";
import { useCloud } from "@/components/CloudGate";
import { normalizeRichTextValue, richTextToPlainText } from "@/lib/rich-text";

const removeStarsRecursively = (obj: any): any => {
  if (typeof obj === 'string') {
    return obj.replace(/\*/g, '');
  } else if (Array.isArray(obj)) {
    return obj.map(removeStarsRecursively);
  } else if (typeof obj === 'object' && obj !== null) {
    const newObj: any = {};
    for (const key in obj) {
      newObj[key] = removeStarsRecursively(obj[key]);
    }
    return newObj;
  }
  return obj;
};

const CONDITION_COLOR_OPTIONS: { value: ConditionColorName; label: string }[] = [
  { value: "green", label: "Green" },
  { value: "yellow", label: "Yellow" },
  { value: "red", label: "Red" },
];

const CONDITION_COLOR_STYLES: Record<ConditionColorName, { text: string; badge: string }> = {
  green: {
    text: "text-emerald-600",
    badge: "bg-emerald-50 text-emerald-700",
  },
  yellow: {
    text: "text-amber-600",
    badge: "bg-amber-50 text-amber-700",
  },
  red: {
    text: "text-red-600",
    badge: "bg-red-50 text-red-700",
  },
};

const renderFormattedPreview = (value: string | undefined, fallback: string) => {
  const normalized = normalizeRichTextValue(value, fallback);
  return (
    <div
      className="text-[14px] text-black [text-align:justify] leading-relaxed [&_p]:mb-2 [&_p:last-child]:mb-0 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_li]:leading-relaxed [&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_table+*]:mt-4 [&_th]:border [&_th]:border-slate-300 [&_th]:bg-slate-100 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_td]:border [&_td]:border-slate-300 [&_td]:px-3 [&_td]:py-2 [&_td]:align-top"
      dangerouslySetInnerHTML={{ __html: normalized.html || `<p>${fallback}</p>` }}
    />
  );
};

const cloneReportData = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

const DRAFT_SAVE_DEBOUNCE_MS = 900;

const readFileAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => resolve((event.target?.result as string) || "");
    reader.onerror = () => reject(new Error("Unable to read image file."));
    reader.readAsDataURL(file);
  });

const loadImageElementFromUrl = (dataUrl: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Unable to process image."));
    image.src = dataUrl;
  });

const optimizeUploadedImage = async (
  file: File,
  options?: { maxDimension?: number; quality?: number }
) => {
  const dataUrl = await readFileAsDataUrl(file);
  const image = await loadImageElementFromUrl(dataUrl);
  const maxDimension = options?.maxDimension ?? 1600;
  const quality = options?.quality ?? 0.82;
  const scale = Math.min(1, maxDimension / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    return { dataUrl, width: image.width, height: image.height };
  }

  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

  return {
    dataUrl: canvas.toDataURL("image/jpeg", quality),
    width,
    height,
  };
};

const MIN_IMAGE_DISPLAY_SCALE = 0.45;
const MAX_IMAGE_DISPLAY_SCALE = 1;
const LEGACY_IMAGE_BASE_WIDTH = 300;

const clampImageDisplayScale = (value: unknown) => {
  const numericValue = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numericValue)) {
    return MAX_IMAGE_DISPLAY_SCALE;
  }

  return Math.min(MAX_IMAGE_DISPLAY_SCALE, Math.max(MIN_IMAGE_DISPLAY_SCALE, numericValue));
};

const getImageDisplayScale = (image: any) =>
  clampImageDisplayScale(
    typeof image?.displayScale === "number"
      ? image.displayScale
      : typeof image?.width === "number"
        ? image.width / LEGACY_IMAGE_BASE_WIDTH
        : MAX_IMAGE_DISPLAY_SCALE
  );

const syncImageLabels = (images: any[]) =>
  images.map((image: any, index: number) => {
    if (image?.autoLabel === false) {
      return image;
    }

    return {
      ...image,
      autoLabel: true,
      label: String(index + 1),
    };
  });

export function Editor() {
  const [reportData, setReportData] = useState<any>(null);
  const reportDataRef = useRef<any>(null);
  const pendingSaveRef = useRef<any>(null);
  const saveTimerRef = useRef<number | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const coverImageInputRef = useRef<HTMLInputElement>(null);
  const [activeUploadLocation, setActiveUploadLocation] = useState<{roomIndex: number, elementIndex: number} | null>(null);
  const [activeAiTarget, setActiveAiTarget] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Why this browser could not store the draft, while the work is going to the cloud instead.
  const [localFailure, setLocalFailure] = useState<string | null>(null);
  const [branding, setBranding] = useState(() => loadReportBranding());
  const cloud = useCloud();
  const [isPreparing, setIsPreparing] = useState(true);
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const [cloudState, setCloudState] = useState<CloudSyncState>(() => getCloudSyncState());
  const [cloudSavedAt, setCloudSavedAt] = useState<Date | null>(null);
  const [conflict, setConflict] = useState<ReportConflictInfo | null>(null);
  const [loadNonce, setLoadNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setIsPreparing(true);

    void (async () => {
      let report = await loadCurrentReport();
      if (report?.reportId) {
        try {
          // Never start editing an out-of-date copy: check the cloud for a newer revision first.
          const prepared = await prepareReportForEditing(report.reportId);
          if (prepared.report) report = prepared.report;
          if (!cancelled) {
            setCloudNotice(prepared.recoveryCopySaved
              ? "Someone saved newer work on this report from another computer. You now have that latest version. The unsaved changes that were on this computer are kept on the Dashboard under Report details → Previous versions."
              : null);
          }
        } catch (error) {
          console.error("Unable to check the cloud for the latest version", error);
          if (!cancelled) setCloudNotice("Could not check the cloud for a newer version of this report. You are editing the copy stored on this computer.");
        }
      }
      if (cancelled) return;
      setIsPreparing(false);
      if (!report) return;

      const cleanedReport = removeStarsRecursively(report);
      pendingSaveRef.current = null;
      reportDataRef.current = cleanedReport;
      setReportData(cleanedReport);
      setConflict(getReportConflict(cleanedReport.reportId));
    })();

    return () => {
      cancelled = true;
    };
  }, [loadNonce]);

  useEffect(() => {
    const handleSyncState = (event: Event) => {
      const detail = (event as CustomEvent)?.detail || {};
      if (detail.state) setCloudState(detail.state);
      const currentId = reportDataRef.current?.reportId;
      if (detail.state === "conflict" && currentId && detail.reportId === currentId) {
        setConflict({ reportId: currentId, by: detail.by, at: detail.at });
      }
    };
    const handleReportSaved = (event: Event) => {
      const entry = (event as CustomEvent)?.detail?.entry;
      if (entry?.id && entry.id === reportDataRef.current?.reportId) setCloudSavedAt(new Date());
    };
    window.addEventListener("proofit-cloud-sync-state", handleSyncState);
    window.addEventListener("proofit-cloud-report-saved", handleReportSaved);
    return () => {
      window.removeEventListener("proofit-cloud-sync-state", handleSyncState);
      window.removeEventListener("proofit-cloud-report-saved", handleReportSaved);
    };
  }, []);

  const loadLatestVersion = async () => {
    // Keep anything typed here in the copy on this computer first; it is filed as a recovery copy when the latest version loads.
    flushRichTextEditors();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    if (pendingSaveRef.current) await saveDraftNow();
    pendingSaveRef.current = null;
    setConflict(null);
    setReportData(null);
    reportDataRef.current = null;
    setLoadNonce((value) => value + 1);
  };

  useEffect(() => {
    reportDataRef.current = reportData;
  }, [reportData]);

  const localSavesInFlightRef = useRef(0);
  const isPreparingRef = useRef(true);
  useEffect(() => {
    isPreparingRef.current = isPreparing;
  }, [isPreparing]);

  useEffect(() => {
    // An idle tab must never write: only save when there are edits that have not been saved yet.
    const saveIfDirty = () => {
      flushRichTextEditors();
      window.setTimeout(() => {
        if (pendingSaveRef.current) void saveDraftNow();
      }, 0);
    };
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      flushRichTextEditors();
      const hadUnsavedEdits = Boolean(pendingSaveRef.current) || localSavesInFlightRef.current > 0;
      if (pendingSaveRef.current) void saveDraftNow();
      // Ask the browser to confirm closing while edits are still being saved or uploaded to the cloud.
      if (hadUnsavedEdits || hasPendingCloudSync()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        saveIfDirty();
      }
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (pendingSaveRef.current) {
        void saveDraftNow();
      }
    }, 5000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, []);

  useEffect(() => {
    const handleExternalSaveRequest = (event: Event) => {
      const customEvent = event as CustomEvent<{ onSaved?: () => void }>;
      void saveDraftAfterFlush().finally(() => {
        customEvent.detail?.onSaved?.();
      });
    };

    window.addEventListener("proofit-request-save-draft", handleExternalSaveRequest);
    return () => {
      window.removeEventListener("proofit-request-save-draft", handleExternalSaveRequest);
    };
  }, []);

  const getEditableReport = () =>
    reportDataRef.current ? cloneReportData(reportDataRef.current) : null;

  const flushRichTextEditors = () => {
    window.dispatchEvent(new CustomEvent("proofit-force-rich-text-save"));
  };

  const saveDraftAfterFlush = async (source?: any) => {
    flushRichTextEditors();
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 0);
    });
    await saveDraftNow(source);
  };

  const saveDraftNow = async (source?: any) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    const nextReport = source ?? pendingSaveRef.current ?? reportDataRef.current;
    if (!nextReport) return;
    // Do not write while the latest version is still being fetched.
    if (isPreparingRef.current) return;

    pendingSaveRef.current = null;
    localSavesInFlightRef.current += 1;

    const saveTask = saveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        await saveCurrentReport(nextReport);
        setLastSavedAt(new Date());
        setSaveError(null);
        setLocalFailure(null);
        window.dispatchEvent(new CustomEvent("proofit-draft-saved"));
      })
      .catch(async (error) => {
        console.error("Failed to save draft", error);
        // Say what actually went wrong, and when the browser's storage is full, make room and try again.
        const outcome = await recoverFromSaveFailure(error, nextReport, setSaveError);
        if (outcome.saved) {
          setLastSavedAt(new Date());
          setSaveError(null);
          setLocalFailure(null);
          window.dispatchEvent(new CustomEvent("proofit-draft-saved"));
        } else if (outcome.cloudOnly) {
          // Not on this computer, but on its way to the cloud: the status line follows the upload.
          setSaveError(null);
          setLocalFailure(outcome.reason || "this browser could not store it");
        } else {
          setLocalFailure(null);
          setSaveError(outcome.message);
        }
      })
      .finally(() => {
        localSavesInFlightRef.current -= 1;
      });

    saveQueueRef.current = saveTask;
    await saveTask;
  };

  const queueDraftSave = (nextReport: any) => {
    pendingSaveRef.current = nextReport;

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }

    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void saveDraftNow();
    }, DRAFT_SAVE_DEBOUNCE_MS);
  };

  const persistReport = (nextData: any) => {
    reportDataRef.current = nextData;
    setReportData(nextData);
    queueDraftSave(nextData);
  };

  const updateReport = (updater: (draft: any) => void) => {
    const nextData = getEditableReport();
    if (!nextData) return;
    updater(nextData);
    persistReport(nextData);
  };

  const updateReportRoot = (updater: (current: any) => any) => {
    const current = reportDataRef.current;
    if (!current) return;
    persistReport(updater(current));
  };

  const updateRoomShallow = (roomIndex: number, updater: (room: any) => void) => {
    updateReportRoot((current) => {
      const rooms = Array.isArray(current.rooms) ? [...current.rooms] : [];
      const currentRoom = rooms[roomIndex];
      if (!currentRoom) return current;

      const room = { ...currentRoom };
      updater(room);
      rooms[roomIndex] = room;
      return { ...current, rooms };
    });
  };

  const updateElementShallow = (
    roomIndex: number,
    elementIndex: number,
    updater: (element: any) => void
  ) => {
    updateRoomShallow(roomIndex, (room) => {
      const elements = Array.isArray(room.elements) ? [...room.elements] : [];
      const currentElement = elements[elementIndex];
      if (!currentElement) return;

      const element = { ...currentElement };
      updater(element);
      elements[elementIndex] = element;
      room.elements = elements;
    });
  };

  const saveCoverDefaults = (coverPage: any) => {
    const nextBranding = {
      ...branding,
      defaultCoverPage: normalizeCoverPage({
        title: coverPage?.title,
        titleXPercent: coverPage?.titleXPercent,
        titleYPercent: coverPage?.titleYPercent,
        titleFontSize: coverPage?.titleFontSize,
        detailsXPercent: coverPage?.detailsXPercent,
        detailsYPercent: coverPage?.detailsYPercent,
        masterImageDataUrl: coverPage?.masterImageDataUrl,
        imageXPercent: coverPage?.imageXPercent,
        imageYPercent: coverPage?.imageYPercent,
        imageWidthPercent: coverPage?.imageWidthPercent,
        imageHeightPercent: coverPage?.imageHeightPercent,
        inspectedOn: "",
        inspectedBy: "",
        address: "",
      }),
    };
    setBranding(nextBranding);
    saveReportBranding(nextBranding);
    void pushCloudBranding(nextBranding).catch((error) => console.error("Unable to save cover defaults to the cloud", error));
  };

  const handleRoomNameChange = (roomIndex: number, newName: string) => {
    updateRoomShallow(roomIndex, (room) => {
      room.name = newName;
    });
  };

  const handleDeleteRoom = (roomIndex: number) => {
    updateReport((draft) => {
      draft.rooms.splice(roomIndex, 1);
    });
  };

  const handleDeleteElement = (roomIndex: number, elementIndex: number) => {
    updateReport((draft) => {
      if (!Array.isArray(draft.rooms[roomIndex].elements)) {
        draft.rooms[roomIndex].elements = [];
        return;
      }
      draft.rooms[roomIndex].elements.splice(elementIndex, 1);
    });
  };

  const handleElementChange = (roomIndex: number, elementIndex: number, field: string, value: any) => {
    updateElementShallow(roomIndex, elementIndex, (element) => {
      element[field] = value;
    });
  };

  const handleCoverFieldChange = (
    field: "title" | "inspectedOn" | "inspectedBy" | "address",
    value: string
  ) => {
    updateReportRoot((current) => {
      const coverPage = {
        ...normalizeCoverPage(current.coverPage),
        [field]: value,
      };
      const nextReport = { ...current, coverPage };

      if (field === "inspectedOn") {
        nextReport.inspectionDate = value;
        nextReport.info = { ...(current.info || {}), inspectionDate: value };
      }

      if (field === "inspectedBy") {
        nextReport.info = { ...(current.info || {}), inspector: value };
      }

      if (field === "address") {
        nextReport.propertyAddress = value;
        nextReport.info = { ...(current.info || {}), address: value };
      }

      if (field === "title") {
        saveCoverDefaults(coverPage);
      }

      return nextReport;
    });
  };

  const handleCoverLayoutChange = (
    field:
      | "titleXPercent"
      | "titleYPercent"
      | "titleFontSize"
      | "detailsXPercent"
      | "detailsYPercent"
      | "imageWidthPercent"
      | "imageHeightPercent"
      | "imageXPercent"
      | "imageYPercent",
    value: number
  ) => {
    const normalizedValue =
      field === "titleFontSize"
        ? Math.min(48, Math.max(16, value))
        : field === "titleYPercent"
          ? Math.min(40, Math.max(4, value))
          : field === "titleXPercent"
            ? Math.min(90, Math.max(10, value))
            : field === "detailsYPercent"
              ? Math.min(92, Math.max(0, value))
              : field === "detailsXPercent"
                ? Math.min(90, Math.max(10, value))
                : field === "imageWidthPercent"
                  ? Math.min(90, Math.max(10, value))
                  : field === "imageHeightPercent"
                    ? Math.min(60, Math.max(10, value))
                    : Math.min(90, Math.max(0, value));

    updateReportRoot((current) => {
      const coverPage = {
        ...normalizeCoverPage(current.coverPage),
        [field]: normalizedValue,
      };
      saveCoverDefaults(coverPage);
      return { ...current, coverPage };
    });
  };

  const handleSectionHeadingSizeChange = (value: number) => {
    updateReportRoot((current) => ({
      ...current,
      sectionHeadingFontSize: Math.min(30, Math.max(12, value)),
    }));
  };

  const handleConditionLabelChange = (
    key: "pass" | "maintenance" | "fail",
    field: "label" | "color",
    value: string
  ) => {
    updateReportRoot((current) => {
      const conditionLabels = normalizeConditionLabels(current.conditionLabels);
      return {
        ...current,
        conditionLabels: {
          ...conditionLabels,
          [key]: {
            ...conditionLabels[key],
            [field]: value,
          },
        },
      };
    });
  };

  const handleExecutiveSummaryChange = (html: string, plainText: string) => {
    updateReportRoot((current) => ({
      ...current,
      executiveSummary: plainText,
      executiveSummaryHtml: html,
    }));
  };

  const handleElementNotesChange = (
    roomIndex: number,
    elementIndex: number,
    html: string,
    plainText: string
  ) => {
    updateElementShallow(roomIndex, elementIndex, (element) => {
      element.notes = plainText;
      element.notesHtml = html;
    });
  };

  const handleCoverImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!reportDataRef.current) return;
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";

    try {
      const optimizedImage = await optimizeUploadedImage(file, { maxDimension: 2200, quality: 0.86 });
      updateReport((draft) => {
        draft.coverPage = normalizeCoverPage(draft.coverPage);
        draft.coverPage.masterImageDataUrl = optimizedImage.dataUrl;
        saveCoverDefaults(draft.coverPage);
      });
    } catch (error) {
      console.error("Cover image upload failed", error);
      alert("Cover image could not be processed. Please try another image.");
    }
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!activeUploadLocation || !reportDataRef.current) return;
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const { roomIndex, elementIndex } = activeUploadLocation;
    const selectedFiles = Array.from(files);
    if (fileInputRef.current) fileInputRef.current.value = '';
    setActiveUploadLocation(null);

    const uploadedImages: any[] = [];

    for (const file of selectedFiles) {
      try {
        const optimizedImage = await optimizeUploadedImage(file);
        uploadedImages.push({
          id: crypto.randomUUID(),
          dataUrl: optimizedImage.dataUrl,
          label: "",
          autoLabel: true,
          width: 300,
          displayScale: 1,
          originalWidth: optimizedImage.width,
          originalHeight: optimizedImage.height,
          rotation: 0,
          annotations: [],
        });
      } catch (error) {
        console.error("Image upload failed", error);
        alert("One of the images could not be processed. Please try it again.");
      }
    }

    if (uploadedImages.length > 0) {
      updateElementShallow(roomIndex, elementIndex, (element) => {
        const existingImages = Array.isArray(element.images) ? element.images : [];
        element.images = syncImageLabels([...existingImages, ...uploadedImages]);
      });
    }
  };

  const updateImage = (roomIndex: number, elementIndex: number, imageId: string, updates: any) => {
    updateElementShallow(roomIndex, elementIndex, (element) => {
      const images = Array.isArray(element.images) ? element.images : [];
      element.images = images.map((img: any) => {
        if (img.id !== imageId) return img;

        const nextImage = { ...img, ...updates };
        if (Object.prototype.hasOwnProperty.call(updates, "label")) {
          nextImage.label = typeof updates.label === "string" ? updates.label : "";
          nextImage.autoLabel = false;
        }
        nextImage.displayScale = clampImageDisplayScale(nextImage.displayScale);
        return nextImage;
      });
      element.images = syncImageLabels(element.images);
    });
  };

  const deleteImage = (roomIndex: number, elementIndex: number, imageId: string) => {
    updateElementShallow(roomIndex, elementIndex, (element) => {
      const images = Array.isArray(element.images) ? element.images : [];
      element.images = syncImageLabels(images.filter((img: any) => img.id !== imageId));
    });
  };

  const moveImage = (roomIndex: number, elementIndex: number, imageId: string, direction: -1 | 1) => {
    updateElementShallow(roomIndex, elementIndex, (element) => {
      const images = Array.isArray(element.images) ? [...element.images] : [];
      const currentIndex = images.findIndex((img: any) => img.id === imageId);
      const nextIndex = currentIndex + direction;

      if (currentIndex < 0 || nextIndex < 0 || nextIndex >= images.length) return;

      [images[currentIndex], images[nextIndex]] = [images[nextIndex], images[currentIndex]];
      element.images = syncImageLabels(images);
    });
  };

  const addRoom = () => {
    updateReport((draft) => {
      if (!draft.rooms) draft.rooms = [];
      draft.rooms.push({
        name: "New Section",
        elements: []
      });
    });
  };

  const addElement = (roomIndex: number) => {
    updateReport((draft) => {
      if (!Array.isArray(draft.rooms[roomIndex].elements)) {
        draft.rooms[roomIndex].elements = [];
      }
      draft.rooms[roomIndex].elements.push({
        name: "New Element",
        condition: "pass",
        notes: "",
        notesHtml: "",
        images: []
      });
    });
  };

  const moveRoom = (roomIndex: number, direction: -1 | 1) => {
    updateReport((draft) => {
      if (!Array.isArray(draft.rooms)) return;

      const nextIndex = roomIndex + direction;
      if (roomIndex < 0 || nextIndex < 0 || nextIndex >= draft.rooms.length) return;

      [draft.rooms[roomIndex], draft.rooms[nextIndex]] = [draft.rooms[nextIndex], draft.rooms[roomIndex]];
    });
  };

  const getAIErrorMessage = (error: unknown) => {
    if (error instanceof Error && error.message === "AI generation timed out") {
      return "Fill with AI took too long and was stopped. Please try again.";
    }
    return error instanceof Error ? error.message : "Fill with AI failed. Please try again.";
  };

  const withAiTimeout = async <T,>(task: Promise<T>, timeoutMs = 120000) =>
    await Promise.race<T>([
      task,
      new Promise<T>((_, reject) => {
        window.setTimeout(() => reject(new Error("AI generation timed out")), timeoutMs);
      }),
    ]);

  const requestAiWriting = async (prompt: string) => {
    const response = await withAiTimeout(fetch("/api/ai/write", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt }),
    }));
    const payload = await response.json();
    if (!response.ok) throw new Error(payload?.error || "Fill with AI failed. Please try again.");
    return typeof payload?.text === "string" ? payload.text.trim() : "";
  };

  const expandNoteWithAI = async (roomName: string, elementName: string, currentNote: string) => {
    if (!currentNote || currentNote.trim() === "") return currentNote;
    const responseText = await requestAiWriting(`You are a professional home inspector. Elaborate on the following inspection note for the ${elementName} in the ${roomName}. Provide the output as a concise list of professional bullet points. Do not include introductory or concluding remarks, just the bullet points. Original note: ${currentNote}`);
    return responseText || currentNote;
  };

  const buildExecutiveSummaryContext = (source: any) => {
    const rooms = Array.isArray(source?.rooms) ? source.rooms : [];

    return rooms
      .flatMap((room: any) => {
        const roomName = room?.name?.trim() || "Unnamed section";
        const elements = Array.isArray(room?.elements) ? room.elements : [];

        if (elements.length === 0) {
          return [`${roomName}: no element observations recorded yet.`];
        }

        return elements.map((element: any) => {
          const elementName = element?.name?.trim() || "Unnamed element";
          const condition = typeof element?.condition === "string" ? element.condition : "pass";
          const notes =
            element?.notes?.trim() ||
            richTextToPlainText(element?.notesHtml)?.trim() ||
            "No notes recorded.";

          return `${roomName} -> ${elementName} [${condition}]: ${notes}`;
        });
      })
      .filter(Boolean)
      .join("\n");
  };

  const expandExecutiveSummaryWithAI = async (currentSummary: string, reportContext: string) => {
    if (!currentSummary.trim() && !reportContext.trim()) return currentSummary;
    const prompt = currentSummary.trim()
      ? `You are a professional home inspector. Improve the following executive summary for an inspection report. Keep the tone professional and concise. Return only the revised summary text without markdown headings.

Current executive summary:
${currentSummary}

Inspection notes for context:
${reportContext || "No additional inspection notes were provided."}`
      : `You are a professional home inspector. Write a concise executive summary for an inspection report based on the notes below. Focus on the overall condition, the main repair priorities, and any recurring patterns. Return only the executive summary text without markdown headings.

Inspection notes:
${reportContext}`;

    const responseText = await requestAiWriting(prompt);
    return responseText || currentSummary;
  };

  const runAiTask = async (target: string, task: () => Promise<void>) => {
    if (activeAiTarget) return;

    setActiveAiTarget(target);
    try {
      await task();
    } catch (error) {
      console.error("AI task failed", error);
      alert(getAIErrorMessage(error));
    } finally {
      setActiveAiTarget(null);
    }
  };

  const fillSectionWithAI = async (roomIndex: number) => {
    const newData = getEditableReport();
    if (!newData) return;
    await runAiTask(`section-${roomIndex}`, async () => {
      const room = newData.rooms[roomIndex];
      const roomElements = Array.isArray(room?.elements) ? room.elements : [];
      const expandedElements: Array<{ elementIndex: number; notes: string; notesHtml: string }> = [];

      for (let i = 0; i < roomElements.length; i++) {
        const el = roomElements[i];
        if (el.notes && el.notes.trim() !== "") {
          const expandedNotes = await expandNoteWithAI(room.name, el.name, el.notes);
          expandedElements.push({
            elementIndex: i,
            notes: expandedNotes,
            notesHtml: normalizeRichTextValue(expandedNotes).html,
          });
        }
      }

      updateReport((draft) => {
        expandedElements.forEach(({ elementIndex, notes, notesHtml }) => {
          draft.rooms[roomIndex].elements[elementIndex].notes = notes;
          draft.rooms[roomIndex].elements[elementIndex].notesHtml = notesHtml;
        });
      });
    });
  };

  const fillAllWithAI = async () => {
    const newData = getEditableReport();
    if (!newData) return;
    await runAiTask("all-sections", async () => {
      const expandedElements: Array<{
        roomIndex: number;
        elementIndex: number;
        notes: string;
        notesHtml: string;
      }> = [];

      for (let r = 0; r < newData.rooms.length; r++) {
        const room = newData.rooms[r];
        const roomElements = Array.isArray(room?.elements) ? room.elements : [];
        for (let i = 0; i < roomElements.length; i++) {
          const el = roomElements[i];
          if (el.notes && el.notes.trim() !== "") {
            const expandedNotes = await expandNoteWithAI(room.name, el.name, el.notes);
            expandedElements.push({
              roomIndex: r,
              elementIndex: i,
              notes: expandedNotes,
              notesHtml: normalizeRichTextValue(expandedNotes).html,
            });
          }
        }
      }

      updateReport((draft) => {
        expandedElements.forEach(({ roomIndex, elementIndex, notes, notesHtml }) => {
          draft.rooms[roomIndex].elements[elementIndex].notes = notes;
          draft.rooms[roomIndex].elements[elementIndex].notesHtml = notesHtml;
        });
      });
    });
  };

  const fillExecutiveSummaryWithAI = async () => {
    const newData = getEditableReport();
    if (!newData) return;

    const currentSummary =
      newData.executiveSummary?.trim() ||
      richTextToPlainText(newData.executiveSummaryHtml)?.trim();
    const reportContext = buildExecutiveSummaryContext(newData);
    if (!currentSummary && !reportContext.trim()) return;

    await runAiTask("executive-summary", async () => {
      const expandedSummary = await expandExecutiveSummaryWithAI(currentSummary || "", reportContext);
      handleExecutiveSummaryChange(
        normalizeRichTextValue(expandedSummary).html,
        expandedSummary
      );
    });
  };

  const isGeneratingAI = activeAiTarget !== null;
  const isAiTargetActive = (target: string) => activeAiTarget === target;

  const majorRepairs = reportData?.rooms?.reduce((acc: number, room: any) => 
    acc + (room.elements?.filter((el: any) => el.condition === 'fail').length || 0), 0) || 0;
  const minorRepairs = reportData?.rooms?.reduce((acc: number, room: any) => 
    acc + (room.elements?.filter((el: any) => el.condition === 'maintenance').length || 0), 0) || 0;
  const totalIssues = majorRepairs + minorRepairs;
  const totalObservations = reportData?.rooms?.reduce((acc: number, room: any) => 
    acc + (room.elements?.length || 0), 0) || 0;
  const conditionLabels = normalizeConditionLabels(reportData?.conditionLabels);
  const sectionHeadingFontSize = reportData?.sectionHeadingFontSize ?? 16;

  const cloudActive = cloud.available && cloud.enabled && cloud.authenticated;
  const formatTime = (date: Date) => date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const cloudProblem = !cloudActive
    ? null
    : cloudState === "error"
      ? `Saved on this computer only. Cloud upload failed, retrying…${getLastSyncFailure() ? ` (${getLastSyncFailure()!.message.slice(0, 120)})` : ""}`
      : cloudState === "auth"
        ? "Saved on this computer only. Sign in again to save to the cloud."
        : cloudState === "reload"
          ? "Saved on this computer only. Reload this page to keep saving to the cloud."
          : cloudState === "offline"
            ? "Saved on this computer only. No connection to the cloud."
            : null;
  const localFailureText = !localFailure
    ? null
    : !cloudActive || cloudProblem
      ? `Not saved yet: ${localFailure}, and the cloud cannot be reached${cloudState === "auth" ? " (sign in again)" : cloudState === "reload" ? " (reload this page)" : ""}. Keep this tab open.`
      : cloudState === "syncing" || !cloudSavedAt
        ? `Uploading to cloud… keep this tab open. Not stored on this computer: ${localFailure}.`
        : `Saved to cloud ${formatTime(cloudSavedAt)}. Not stored on this computer: ${localFailure}.`;
  const saveStatusText = saveError
    || localFailureText
    || cloudProblem
    || (!cloudActive
      ? (lastSavedAt ? `Saved ${formatTime(lastSavedAt)}` : "Autosave on")
      : cloudState === "syncing"
        ? "Uploading to cloud… keep this tab open"
        : cloudSavedAt
          ? `Saved to cloud ${formatTime(cloudSavedAt)}`
          : lastSavedAt
            ? `Saved ${formatTime(lastSavedAt)}`
            : "Autosave on");
  const saveStatusIsAlert = Boolean(saveError || localFailure || cloudProblem);

  return (
    <div className="relative flex-1 flex overflow-hidden bg-slate-50">
      {isPreparing && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-slate-50/95" role="status">
          <p className="text-sm font-medium text-slate-600">Opening the latest version…</p>
        </div>
      )}
      {cloudNotice && !isPreparing && (
        <div className="fixed left-1/2 top-20 z-50 flex w-[min(92vw,44rem)] -translate-x-1/2 items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-lg" role="alert">
          <span className="flex-1 leading-6">{cloudNotice}</span>
          <button type="button" onClick={() => setCloudNotice(null)} className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600">Dismiss</button>
        </div>
      )}
      {conflict && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-slate-950/60 px-4" role="alertdialog" aria-modal="true" aria-labelledby="conflict-title">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
            <h2 id="conflict-title" className="text-lg font-semibold text-slate-950">This report was changed on another computer</h2>
            <p className="mt-3 text-sm leading-6 text-slate-600">
              {conflict.by ? `${conflict.by} saved` : "Someone saved"} a newer version{conflict.at ? ` at ${new Date(conflict.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : ""}, after this copy was opened here.
              To protect that work, the changes made on this computer were not saved over it. They are kept on the Dashboard under Report details → Previous versions.
            </p>
            <div className="mt-6 flex justify-end">
              <Button type="button" onClick={() => void loadLatestVersion()} className="bg-orange-700 text-white hover:bg-orange-800">Load latest version</Button>
            </div>
          </div>
        </div>
      )}
      <input 
        type="file" 
        multiple 
        accept="image/*" 
        ref={fileInputRef} 
        onChange={handleImageUpload} 
        className="hidden" 
      />
      <input
        type="file"
        accept="image/*"
        ref={coverImageInputRef}
        onChange={handleCoverImageUpload}
        className="hidden"
      />
      {/* Editor Panel */}
      <section className="flex-1 overflow-y-auto px-8 py-8 flex flex-col gap-6">
        <div className="max-w-3xl w-full mx-auto">
          {reportData && (
            <Card className="mb-6 border-orange-200 shadow-sm">
              <CardContent className="p-6">
                <div className="flex items-start justify-between gap-4 mb-6">
                  <div>
                    <h2 className="text-xl font-bold text-slate-900">Cover Page</h2>
                    <p className="text-sm text-slate-500 mt-1">
                      This cover design is reused across all reports and exports.
                    </p>
                  </div>
                  <Button variant="outline" onClick={() => coverImageInputRef.current?.click()}>
                    <Camera className="w-4 h-4 mr-2" />
                    {reportData?.coverPage?.masterImageDataUrl ? "Replace Master Image" : "Upload Master Image"}
                  </Button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="md:col-span-2">
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Cover Header
                    </label>
                    <Input
                      value={reportData?.coverPage?.title || ""}
                      onChange={(e) => handleCoverFieldChange("title", e.target.value)}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Header X (%)
                    </label>
                    <Input
                      type="number"
                      min="10"
                      max="90"
                      step="1"
                      value={reportData?.coverPage?.titleXPercent ?? 50}
                      onChange={(e) => handleCoverLayoutChange("titleXPercent", Number(e.target.value || 50))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Header Y (%)
                    </label>
                    <Input
                      type="number"
                      min="4"
                      max="40"
                      step="1"
                      value={reportData?.coverPage?.titleYPercent ?? 18}
                      onChange={(e) => handleCoverLayoutChange("titleYPercent", Number(e.target.value || 18))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Header Font Size
                    </label>
                    <Input
                      type="number"
                      min="16"
                      max="48"
                      step="1"
                      value={reportData?.coverPage?.titleFontSize ?? 24}
                      onChange={(e) => handleCoverLayoutChange("titleFontSize", Number(e.target.value || 24))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Details Block X (%)
                    </label>
                    <Input
                      type="number"
                      min="10"
                      max="90"
                      step="1"
                      value={reportData?.coverPage?.detailsXPercent ?? 50}
                      onChange={(e) => handleCoverLayoutChange("detailsXPercent", Number(e.target.value || 50))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Details Block Y (%)
                    </label>
                    <Input
                      type="number"
                      min="0"
                      max="92"
                      step="1"
                      value={reportData?.coverPage?.detailsYPercent ?? 84}
                      onChange={(e) => handleCoverLayoutChange("detailsYPercent", Number(e.target.value || 84))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Inspected On
                    </label>
                    <Input
                      value={reportData?.coverPage?.inspectedOn || ""}
                      onChange={(e) => handleCoverFieldChange("inspectedOn", e.target.value)}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Inspected By
                    </label>
                    <Input
                      value={reportData?.coverPage?.inspectedBy || ""}
                      onChange={(e) => handleCoverFieldChange("inspectedBy", e.target.value)}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Address
                    </label>
                    <Textarea
                      value={reportData?.coverPage?.address || ""}
                      onChange={(e) => handleCoverFieldChange("address", e.target.value)}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0 resize-none h-20"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Image Width (%)
                    </label>
                    <Input
                      type="number"
                      min="10"
                      max="90"
                      step="1"
                      value={reportData?.coverPage?.imageWidthPercent ?? 46}
                      onChange={(e) => handleCoverLayoutChange("imageWidthPercent", Number(e.target.value || 46))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Image Height (%)
                    </label>
                    <Input
                      type="number"
                      min="10"
                      max="60"
                      step="1"
                      value={reportData?.coverPage?.imageHeightPercent ?? 28}
                      onChange={(e) => handleCoverLayoutChange("imageHeightPercent", Number(e.target.value || 28))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Image X (%)
                    </label>
                    <Input
                      type="number"
                      min="0"
                      max="90"
                      step="1"
                      value={reportData?.coverPage?.imageXPercent ?? 27}
                      onChange={(e) => handleCoverLayoutChange("imageXPercent", Number(e.target.value || 27))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Image Y (%)
                    </label>
                    <Input
                      type="number"
                      min="0"
                      max="90"
                      step="1"
                      value={reportData?.coverPage?.imageYPercent ?? 21}
                      onChange={(e) => handleCoverLayoutChange("imageYPercent", Number(e.target.value || 21))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {reportData && (
            <Card className="mb-6 border-slate-200 shadow-sm">
              <CardContent className="p-6">
                <div className="mb-4">
                  <h2 className="text-xl font-bold text-slate-900">Report Layout</h2>
                  <p className="text-sm text-slate-500 mt-1">
                    Adjust heading sizing for all main report sections.
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                      Section Heading Size
                    </label>
                    <Input
                      type="number"
                      min="12"
                      max="30"
                      step="1"
                      value={sectionHeadingFontSize}
                      onChange={(e) => handleSectionHeadingSizeChange(Number(e.target.value || 16))}
                      className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                    />
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {reportData && (
            <Card className="mb-6 border-slate-200 shadow-sm">
              <CardContent className="p-6">
                <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div>
                    <h2 className="text-xl font-bold text-slate-900">Executive Summary</h2>
                    <p className="text-sm text-slate-500 mt-1">
                      Formatting is preserved in the PDF export.
                    </p>
                  </div>
                  <Button
                    type="button"
                    onClick={fillExecutiveSummaryWithAI}
                    disabled={isGeneratingAI}
                    size="sm"
                    className="bg-slate-100 text-orange-600 hover:bg-slate-200 shadow-none font-medium"
                  >
                    <Sparkles className="w-4 h-4 mr-2" />
                    {isAiTargetActive("executive-summary") ? "Generating..." : "Fill with AI"}
                  </Button>
                </div>
                <RichTextEditor
                  value={reportData?.executiveSummaryHtml || reportData?.executiveSummary || ""}
                  onChange={handleExecutiveSummaryChange}
                  placeholder="Add your executive summary..."
                />
              </CardContent>
            </Card>
          )}

          {reportData && (
            <Card className="mb-6 border-slate-200 shadow-sm">
              <CardContent className="p-6">
                <div className="mb-6">
                  <h2 className="text-xl font-bold text-slate-900">Issue Labels</h2>
                  <p className="text-sm text-slate-500 mt-1">
                    Rename the condition labels and choose whether each one appears in green, yellow, or red.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  {([
                    { key: "pass", title: "Pass Label" },
                    { key: "maintenance", title: "Minor Label" },
                    { key: "fail", title: "Major Label" },
                  ] as const).map((item) => (
                    <div key={item.key} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                        {item.title}
                      </label>
                      <Input
                        value={conditionLabels[item.key].label}
                        onChange={(e) => handleConditionLabelChange(item.key, "label", e.target.value)}
                        className="bg-white border-slate-200 focus:border-orange-600 focus:ring-0 mb-3"
                      />
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                        Color
                      </label>
                      <Select
                        value={conditionLabels[item.key].color}
                        onValueChange={(val) => handleConditionLabelChange(item.key, "color", val)}
                      >
                        <SelectTrigger className="bg-white border-slate-200">
                          <SelectValue placeholder="Choose color" />
                        </SelectTrigger>
                        <SelectContent>
                          {CONDITION_COLOR_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div className={`mt-3 inline-flex rounded-full px-3 py-1 text-xs font-semibold ${CONDITION_COLOR_STYLES[conditionLabels[item.key].color].badge}`}>
                        {conditionLabels[item.key].label || DEFAULT_CONDITION_LABELS[item.key].label}
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}

          <div className="mb-8 flex justify-between items-end">
            <div>
              <h1 className="text-3xl font-bold text-slate-900">
                Room-by-Room Data Entry
              </h1>
              <p className="text-slate-600 mt-2">
                Detail the condition of individual architectural elements within
                each space.
              </p>
              {reportData?.rooms && reportData.rooms.length > 0 && (
                <div className="flex items-center gap-4 mt-4">
                  <Button 
                    onClick={fillAllWithAI}
                    disabled={isGeneratingAI}
                    size="sm"
                    className="bg-slate-100 text-orange-600 hover:bg-slate-200 shadow-none font-medium"
                  >
                    <Sparkles className="w-4 h-4 mr-2" />
                    {isAiTargetActive("all-sections") ? "Generating..." : "Fill all sections with AI"}
                  </Button>
                  <div className="flex items-center gap-2 bg-slate-100 px-3 py-1.5 rounded-md">
                    <span className="text-sm font-medium text-slate-700">Images per line in PDF:</span>
                    <Select 
                      value={reportData?.imagesPerLine?.toString() || "2"} 
                      onValueChange={(val) => {
                        updateReport((draft) => {
                          draft.imagesPerLine = parseInt(val, 10);
                        });
                      }}
                    >
                      <SelectTrigger className="w-16 h-8 bg-white border-slate-200">
                        <SelectValue placeholder="2" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">1</SelectItem>
                        <SelectItem value="2">2</SelectItem>
                        <SelectItem value="3">3</SelectItem>
                        <SelectItem value="4">4</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>
            <div className="flex gap-6 text-right">
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Observations</p>
                <p className="text-2xl font-bold text-orange-600">{totalObservations}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">{conditionLabels.maintenance.label}</p>
                <p className={`text-2xl font-bold ${CONDITION_COLOR_STYLES[conditionLabels.maintenance.color].text}`}>{minorRepairs}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">{conditionLabels.fail.label}</p>
                <p className={`text-2xl font-bold ${CONDITION_COLOR_STYLES[conditionLabels.fail.color].text}`}>{majorRepairs}</p>
              </div>
              <div>
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Total Issues</p>
                <p className="text-2xl font-bold text-slate-900">{totalIssues}</p>
              </div>
            </div>
          </div>

          {reportData?.rooms?.map((room: any, roomIndex: number) => (
            <Card key={roomIndex} className="mb-6 border-slate-200 shadow-sm">
              <CardContent className="p-6">
                <div className="flex items-center justify-between mb-6 cursor-pointer">
                  <div className="flex items-center gap-4">
                    <div className="p-2 bg-orange-50 rounded-lg text-orange-600">
                      <Home className="w-6 h-6" />
                    </div>
                    <div>
                      <input
                        type="text"
                        value={room.name}
                        onChange={(e) => handleRoomNameChange(roomIndex, e.target.value)}
                        className="text-lg font-semibold text-slate-900 bg-transparent border-none focus:ring-0 p-0 m-0 w-full"
                        onClick={(e) => e.stopPropagation()}
                      />
                      <p className="text-xs text-slate-500 font-medium">
                        {room.elements?.length || 0} Items Inspected
                      </p>
                    </div>
                    <Button
                      onClick={(e) => { e.stopPropagation(); fillSectionWithAI(roomIndex); }}
                      disabled={isGeneratingAI}
                      size="sm"
                      className="ml-4 bg-slate-100 text-orange-600 hover:bg-slate-200 shadow-none font-medium"
                    >
                      <Sparkles className="w-3 h-3 mr-2" />
                      {isAiTargetActive(`section-${roomIndex}`) ? "Generating..." : "Fill section with AI"}
                    </Button>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={roomIndex === 0}
                      className="h-8 w-8 border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                      onClick={(e) => {
                        e.stopPropagation();
                        moveRoom(roomIndex, -1);
                      }}
                    >
                      <ChevronUp className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={roomIndex === reportData.rooms.length - 1}
                      className="h-8 w-8 border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                      onClick={(e) => {
                        e.stopPropagation();
                        moveRoom(roomIndex, 1);
                      }}
                    >
                      <ChevronDown className="w-4 h-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="bg-red-500 text-white hover:bg-red-600 hover:text-white h-8 w-8"
                      onClick={(e) => { e.stopPropagation(); handleDeleteRoom(roomIndex); }}
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                    <ChevronDown className="w-5 h-5 text-slate-400" />
                  </div>
                </div>

                <div className="space-y-8">
                  {room.elements?.map((element: any, elementIndex: number) => (
                    <div key={elementIndex} className="grid grid-cols-1 md:grid-cols-12 gap-6">
                      <div className="md:col-span-5">
                        <div className="flex justify-between items-center mb-2">
                          <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Element
                          </label>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 bg-red-500 text-white hover:bg-red-600 hover:text-white"
                            onClick={() => handleDeleteElement(roomIndex, elementIndex)}
                          >
                            <Trash2 className="w-3 h-3" />
                          </Button>
                        </div>
                        <Input
                          value={element.name || ""}
                          onChange={(e) => handleElementChange(roomIndex, elementIndex, 'name', e.target.value)}
                          className="bg-slate-50 border-transparent focus:border-orange-600 focus:ring-0"
                        />
                      </div>
                      <div className="md:col-span-4">
                        <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">
                          Condition
                        </label>
                          <Select 
                          value={element.condition || "pass"}
                          onValueChange={(val) => handleElementChange(roomIndex, elementIndex, 'condition', val)}
                        >
                          <SelectTrigger className={`bg-slate-50 border-transparent focus:border-orange-600 font-medium ${CONDITION_COLOR_STYLES[conditionLabels[element.condition || "pass"]?.color || "green"].text}`}>
                            <SelectValue placeholder="Select condition" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="pass">{conditionLabels.pass.label}</SelectItem>
                            <SelectItem value="maintenance">{conditionLabels.maintenance.label}</SelectItem>
                            <SelectItem value="fail">{conditionLabels.fail.label}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="md:col-span-3 flex items-end">
                        <Button
                          variant="outline"
                          className="w-full h-10 border-dashed"
                          onClick={() => {
                            setActiveUploadLocation({roomIndex, elementIndex});
                            fileInputRef.current?.click();
                          }}
                        >
                          <Camera className="w-4 h-4 mr-2" />
                          Add Image
                        </Button>
                      </div>
                      <div className="md:col-span-12">
                        <div className="flex justify-between items-center mb-2">
                          <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider">
                            Inspector Notes
                          </label>
                          <Button 
                            variant="ghost" 
                            size="sm" 
                            disabled={isGeneratingAI}
                            className="h-6 px-2 text-xs bg-slate-100 text-orange-600 hover:text-orange-700 hover:bg-slate-200 font-medium shadow-none"
                            onClick={async () => {
                              if (!element.notes) return;
                              await runAiTask(`element-${roomIndex}-${elementIndex}`, async () => {
                                const expandedText = await expandNoteWithAI(room.name, element.name, element.notes);
                                handleElementNotesChange(
                                  roomIndex,
                                  elementIndex,
                                  normalizeRichTextValue(expandedText).html,
                                  expandedText
                                );
                              });
                            }}
                          >
                            <Sparkles className="w-3 h-3 mr-1" />
                            {isAiTargetActive(`element-${roomIndex}-${elementIndex}`) ? "Generating..." : "Fill with AI"}
                          </Button>
                        </div>
                        <RichTextEditor
                          value={element.notesHtml || element.notes || ""}
                          onChange={(html, plainText) => handleElementNotesChange(roomIndex, elementIndex, html, plainText)}
                          placeholder="Add detailed observations..."
                        />
                      </div>
                      {element.images && element.images.length > 0 && (
                        <div className="md:col-span-12 flex flex-wrap gap-4">
                          {element.images.map((img: any) => {
                            const imageDisplayScale = getImageDisplayScale(img);

                            return (
                            <div key={img.id} className="relative group border border-slate-200 rounded-lg p-2 bg-white flex flex-col items-center">
                              <div className="w-24 h-24 overflow-hidden rounded mb-2 flex items-center justify-center bg-slate-100">
                                <img 
                                  src={img.dataUrl} 
                                  alt="Element" 
                                  className="max-w-full max-h-full object-contain"
                                  style={{ transform: `rotate(${img.rotation}deg)` }}
                                />
                              </div>
                              <div className="mb-2 rounded-full bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-600">
                                {Math.round(imageDisplayScale * 100)}% of slot
                              </div>
                              <Input
                                value={img.label || ""}
                                onChange={(e) => updateImage(roomIndex, elementIndex, img.id, { label: e.target.value })}
                                className="mb-2 h-8 w-full text-xs"
                                placeholder="Label under image"
                              />
                              <div className="flex gap-1">
                                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => moveImage(roomIndex, elementIndex, img.id, -1)}>
                                  <ChevronLeft className="w-3 h-3" />
                                </Button>
                                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => moveImage(roomIndex, elementIndex, img.id, 1)}>
                                  <ChevronRight className="w-3 h-3" />
                                </Button>
                                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => updateImage(roomIndex, elementIndex, img.id, { displayScale: imageDisplayScale + 0.1 })}>
                                  <Plus className="w-3 h-3" />
                                </Button>
                                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => updateImage(roomIndex, elementIndex, img.id, { displayScale: imageDisplayScale - 0.1 })}>
                                  <Minus className="w-3 h-3" />
                                </Button>
                                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => updateImage(roomIndex, elementIndex, img.id, { rotation: (img.rotation + 90) % 360 })}>
                                  <RotateCw className="w-3 h-3" />
                                </Button>
                                <Dialog>
                                  <DialogTrigger render={
                                    <Button variant="ghost" size="icon" className="h-6 w-6" />
                                  }>
                                    <Edit2 className="w-3 h-3" />
                                  </DialogTrigger>
                                  <DialogContent className="w-[95vw] max-w-[1600px] h-[90vh] p-0 overflow-hidden bg-slate-900 border-slate-800">
                                    <AnnotatePopup 
                                      image={img} 
                                      onSave={(annotations) => updateImage(roomIndex, elementIndex, img.id, { annotations })} 
                                    />
                                  </DialogContent>
                                </Dialog>
                                <Button variant="ghost" size="icon" className="h-6 w-6 bg-red-500 text-white hover:bg-red-600 hover:text-white" onClick={() => deleteImage(roomIndex, elementIndex, img.id)}>
                                  <Trash2 className="w-3 h-3" />
                                </Button>
                              </div>
                            </div>
                          )})}
                        </div>
                      )}
                    </div>
                  ))}
                  
                  <Button 
                    className="w-full mt-4 bg-orange-700 text-white hover:bg-orange-800 shadow-sm"
                    onClick={() => addElement(roomIndex)}
                  >
                    <PlusCircle className="w-4 h-4 mr-2" />
                    Add Subsection (Element)
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}

          {reportData?.rooms && (
            <Button 
              className="w-full mb-12 h-14 border-dashed border-2 border-slate-300 bg-transparent text-slate-600 hover:bg-slate-50 hover:text-orange-600 hover:border-orange-300 shadow-none"
              onClick={addRoom}
            >
              <PlusCircle className="w-5 h-5 mr-2" />
              Add Section (Room)
            </Button>
          )}

          {!reportData?.rooms && (
            <div className="text-center py-12 text-slate-500">
              No report data found. Please upload a document from the Dashboard.
            </div>
          )}
        </div>
      </section>

      {/* Live Preview Panel */}
      <aside className="hidden lg:flex w-[500px] bg-white border-l border-slate-200 flex-col shadow-2xl z-10">
        <div className="p-4 border-b border-slate-100 bg-slate-50 flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-widest text-slate-500">
            Live Document Preview
          </h2>
          <span className="flex h-2 w-2 rounded-full bg-emerald-500 animate-pulse"></span>
        </div>
        <div className="flex-1 overflow-y-auto p-8 bg-slate-100/50">
          {reportData?.coverPage && (
            <div className="bg-white shadow-md w-full border border-slate-200 relative mb-8">
              <ReportCover
                coverPage={reportData.coverPage}
                branding={branding}
                className="min-h-[760px]"
              />
            </div>
          )}

          <div className="bg-white shadow-md w-full border border-slate-200 relative mb-8">
            <ReportDisclaimerPage className="min-h-[760px]" />
          </div>

          {/* Paper Mockup */}
          <div className="bg-white shadow-md w-full min-h-[800px] p-10 border border-slate-200 relative">
            {/* Header */}
            <div className="border-b-[3px] border-orange-500 pb-5 mb-8">
              <div className="flex items-start justify-between gap-4 mb-6">
                <div className="max-w-[240px]">
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {reportData?.propertyAddress || "742 Evergreen Terrace, Springfield"}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold text-slate-700">
                    #{reportData?.reportId || "RE-2024-402-LD"}
                  </p>
                </div>
              </div>
              <h1 className="text-3xl font-extrabold text-slate-900 uppercase tracking-[0.16em] text-center">
                Inspection Report
              </h1>
              <p className="text-sm text-slate-500 mt-3 font-medium text-center">
                {reportData?.inspectionDate || "October 24, 2024"}
              </p>
            </div>

            {/* Summary Grid */}
            <div className="grid grid-cols-2 gap-4 mb-8">
              <div className="bg-slate-50 p-4 border border-slate-100">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">
                  Total Issues
                </p>
                <p className="text-2xl font-bold text-red-600">{totalIssues}</p>
              </div>
              <div className="bg-slate-50 p-4 border border-slate-100">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">
                  Total Observations
                </p>
                <p className="text-2xl font-bold text-orange-600">{totalObservations}</p>
              </div>
            </div>

            {/* Executive Summary */}
            <div className="mb-8">
              <h2
                className="font-bold uppercase tracking-[0.2em] text-slate-900 mb-4 text-center"
                style={{ fontSize: `${sectionHeadingFontSize}px` }}
              >
                Executive Summary
              </h2>
              {renderFormattedPreview(reportData?.executiveSummaryHtml || reportData?.executiveSummary, "No summary available.")}
            </div>

            {/* Room Details */}
            {reportData?.rooms?.map((room: any, index: number) => (
              <div key={index} className="mb-8">
                <h2
                  className="font-bold uppercase tracking-[0.2em] text-slate-900 mb-4 text-center"
                  style={{ fontSize: `${sectionHeadingFontSize}px` }}
                >
                  {room.name}
                </h2>
                <div className="space-y-6">
                  {room.elements?.map((element: any, elIndex: number) => (
                    <div key={elIndex} className="flex flex-col gap-2">
                      <div className="flex gap-4">
                        <div className="w-1/3">
                          <p className="text-xs font-bold text-slate-900">{element.name}</p>
                          <p className={`text-[10px] font-bold uppercase tracking-wider mt-1 ${
                            CONDITION_COLOR_STYLES[conditionLabels[element.condition || "pass"]?.color || "green"].text
                          }`}>
                            {conditionLabels[element.condition || "pass"]?.label || element.condition}
                          </p>
                        </div>
                        <div className="w-2/3">
                          {renderFormattedPreview(element.notesHtml || element.notes, "No observations recorded.")}
                        </div>
                      </div>
                      {element.images && element.images.length > 0 && (
                        <div
                          className="grid gap-4 mt-3 mb-5"
                          style={{ gridTemplateColumns: `repeat(${reportData?.imagesPerLine || 2}, minmax(0, 1fr))` }}
                        >
                          {element.images.map((img: any) => {
                            const imageDisplayScale = getImageDisplayScale(img);

                            return (
                            <div key={img.id} className="flex justify-center">
                              <div
                                className="relative border border-slate-200 p-1 bg-slate-50"
                                style={{ width: `${Math.round(imageDisplayScale * 100)}%` }}
                              >
                              <div className="relative w-full h-full overflow-hidden">
                                <img 
                                  src={img.dataUrl} 
                                  alt="Observation" 
                                  className="w-full h-auto block"
                                  style={{ transform: `rotate(${img.rotation}deg)` }}
                                />
                                {img.annotations && img.annotations.length > 0 && (
                                  <svg 
                                    viewBox={`0 0 ${img.originalWidth || 800} ${img.originalHeight || 600}`} 
                                    className="absolute inset-0 w-full h-full pointer-events-none"
                                    style={{ transform: `rotate(${img.rotation}deg)` }}
                                  >
                                    <defs>
                                      <marker id={`arrowhead-${img.id}`} markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto">
                                        <polygon points="0 0, 10 3.5, 0 7" fill="#ef4444" />
                                      </marker>
                                    </defs>
                                    {img.annotations.map((ann: any) => {
                                      if (ann.type === 'arrow') {
                                        // Arrow is drawn from x,y to x+100,y+100 scaled and rotated
                                        // But wait, in AnnotatePopup, arrow is drawn with points=[0,0,100,100] and transformed by x,y,scale,rotation
                                        // We can use an SVG <g> with transform to match Konva's behavior
                                        return (
                                          <g key={ann.id} transform={`translate(${ann.x}, ${ann.y}) rotate(${ann.rotation}) scale(${ann.scaleX}, ${ann.scaleY})`}>
                                            <line x1="0" y1="0" x2="100" y2="100" stroke={ann.color} strokeWidth="6" markerEnd={`url(#arrowhead-${img.id})`} />
                                          </g>
                                        );
                                      }
                                      if (ann.type === 'text') {
                                        return (
                                          <g key={ann.id} transform={`translate(${ann.x}, ${ann.y}) rotate(${ann.rotation}) scale(${ann.scaleX}, ${ann.scaleY})`}>
                                            <text fill={ann.color} fontSize={ann.fontSize || 24} fontFamily="sans-serif" dominantBaseline="hanging">
                                              {ann.text}
                                            </text>
                                          </g>
                                        );
                                      }
                                      if (ann.type === 'circle') {
                                        return (
                                          <g key={ann.id} transform={`translate(${ann.x}, ${ann.y}) rotate(${ann.rotation}) scale(${ann.scaleX}, ${ann.scaleY})`}>
                                            <circle cx="0" cy="0" r={ann.radius || 45} fill="none" stroke={ann.color} strokeWidth="6" />
                                          </g>
                                        );
                                      }
                                      return null;
                                  })}
                                </svg>
                              )}
                              </div>
                              {img.label?.trim() && (
                                <p className="px-2 py-2 text-center text-xs font-medium text-slate-600">
                                  {img.label}
                                </p>
                              )}
                            </div>
                            </div>
                          )})}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}

            <div className="mt-10 border-t-[3px] border-orange-500 pt-4 flex items-center justify-between gap-3 text-[10px] font-bold tracking-[0.18em] text-slate-400">
              <span className="uppercase">ProofIT AI (c) 2026</span>
              <span className="uppercase">Ready for export</span>
            </div>
          </div>
        </div>
      </aside>

      {reportData && (
        <div className="fixed bottom-6 right-6 z-40 flex flex-col items-end gap-2">
          <div
            role={saveStatusIsAlert ? "alert" : "status"}
            className={`max-w-sm rounded-full border px-3 py-1 text-xs font-medium shadow-sm backdrop-blur ${
              saveStatusIsAlert
                ? "border-red-200 bg-red-50/95 text-red-700"
                : "border-slate-200 bg-white/95 text-slate-600"
            }`}
          >
            {saveStatusText}
          </div>
          <Button
            type="button"
            onClick={() => void saveDraftAfterFlush()}
            className="rounded-full bg-orange-700 px-5 text-white shadow-lg hover:bg-orange-800"
          >
            <Save className="mr-2 h-4 w-4" />
            Save Draft
          </Button>
        </div>
      )}
    </div>
  );
}
