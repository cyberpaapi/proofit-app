import { getSessionRevision, isReportSyncQueued, queueCloudReportSync, setSessionRevision, type ReportVersion } from './cloud-workspace';
import { SESSION_ID, createSaveStamp, getSyncMeta, removeSyncMeta, setSyncMeta } from './sync-meta';

export interface ExtractedReportInfo {
  address: string;
  client: string;
  inspector: string;
  inspectionDate: string;
}

export interface ReportHistoryEntry {
  id: string;
  name: string;
  address: string;
  uploadDate: string;
  downloadDate?: string;
  status: 'drafting' | 'reviewing' | 'complete';
  progress: number;
  info: ExtractedReportInfo;
  sourceFileName?: string;
  cloudPath?: string;
  updatedAt?: string;
  /** Cloud revision counter; bumped on every accepted cloud save. */
  revision?: number;
  /** Computer that made the latest accepted cloud save. */
  updatedBy?: string;
  /** Saved copies kept in the cloud, newest first. */
  versions?: ReportVersion[];
}

export interface ReportCoverPage {
  title: string;
  titleXPercent?: number;
  titleYPercent?: number;
  titleFontSize?: number;
  detailsXPercent?: number;
  detailsYPercent?: number;
  inspectedOn: string;
  inspectedBy: string;
  address: string;
  masterImageDataUrl?: string;
  imageXPercent?: number;
  imageYPercent?: number;
  imageWidthPercent?: number;
  imageHeightPercent?: number;
}

export type ConditionColorName = 'green' | 'yellow' | 'red';

export interface ReportConditionOption {
  label: string;
  color: ConditionColorName;
}

export interface ReportConditionLabels {
  pass: ReportConditionOption;
  maintenance: ReportConditionOption;
  fail: ReportConditionOption;
}

export interface ReportBrandingAssets {
  logoDataUrl?: string;
  logoScale?: number;
  watermarkDataUrl?: string;
  watermarkOpacity?: number;
  watermarkScale?: number;
  defaultCoverPage?: Partial<ReportCoverPage>;
  coverTextLeftPercent?: number;
  coverTextTopPercent?: number;
  coverOvalLeftPercent?: number;
  coverOvalTopPercent?: number;
  coverOvalWidthPercent?: number;
  coverOvalHeightPercent?: number;
}

export const REPORT_HISTORY_KEY = 'reportHistory';
export const CURRENT_REPORT_KEY = 'currentReport';
export const REPORT_BRANDING_KEY = 'reportBranding';
export const REPORT_RECORDS_KEY = 'reportRecords';
export const ACTIVE_REPORT_ID_KEY = 'activeReportId';
export const REPORT_STORAGE_UPDATED_EVENT = 'proofit-report-storage-changed';
const VOLATILE_CURRENT_REPORT_KEY = '__proofitCurrentReport';
const REPORT_DB_NAME = 'proofitReportDatabase';
const REPORT_DB_VERSION = 1;
const REPORT_STORE_NAME = 'reports';

interface ReportRecordIndex {
  version: number;
  storage: 'indexeddb';
  reportIds: string[];
}

export const DEFAULT_CONDITION_LABELS: ReportConditionLabels = {
  pass: {
    label: 'Satisfactory',
    color: 'green',
  },
  maintenance: {
    label: 'Minor Repair',
    color: 'yellow',
  },
  fail: {
    label: 'Major Repair',
    color: 'red',
  },
};

const safeParse = <T,>(value: string | null, fallback: T): T => {
  if (!value) return fallback;

  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

const sanitizeReportId = (value: unknown) =>
  typeof value === 'string' ? value.trim() : '';

const hashString = (value: string) => {
  let hash = 0;

  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }

  return Math.abs(hash).toString(36);
};

const buildLegacyReportId = (value: any) => {
  const fingerprint = [
    value?.uploadDate,
    value?.sourceFileName,
    value?.name,
    value?.address,
    value?.info?.address,
    value?.inspectionDate,
  ]
    .filter((part) => typeof part === 'string' && part.trim())
    .join('|');

  return `ARCH-${hashString(fingerprint || JSON.stringify(value || {}))}`;
};

const createUniqueReportId = (existingIds: Set<string>) => {
  let candidate = '';

  do {
    const randomSegment =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().split('-')[0]
        : Math.random().toString(36).slice(2, 10);
    candidate = `ARCH-${Date.now()}-${randomSegment}`;
  } while (existingIds.has(candidate));

  return candidate;
};

const readRawReportHistory = () =>
  safeParse<any[]>(localStorage.getItem(REPORT_HISTORY_KEY), []);

const readRawReportRecords = () =>
  safeParse<Record<string, any> | ReportRecordIndex>(localStorage.getItem(REPORT_RECORDS_KEY), {});

const isIndexedDbReportIndex = (value: unknown): value is ReportRecordIndex =>
  !!value &&
  typeof value === 'object' &&
  (value as ReportRecordIndex).storage === 'indexeddb' &&
  Array.isArray((value as ReportRecordIndex).reportIds);

const getIndexedReportIds = (value: Record<string, any> | ReportRecordIndex) =>
  isIndexedDbReportIndex(value) ? value.reportIds : Object.keys(value || {});

const persistReportIndex = (reportIds: string[]) => {
  const uniqueIds = Array.from(new Set(reportIds.filter((id) => sanitizeReportId(id))));
  localStorage.setItem(
    REPORT_RECORDS_KEY,
    JSON.stringify({
      version: 2,
      storage: 'indexeddb',
      reportIds: uniqueIds,
    } satisfies ReportRecordIndex)
  );
};

const canUseIndexedDb = () =>
  typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';

let reportDbPromise: Promise<IDBDatabase> | null = null;
let reportStorageReadyPromise: Promise<void> | null = null;

const withRequestResult = <T,>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });

const openReportDatabase = async () => {
  if (!canUseIndexedDb()) return null;

  if (!reportDbPromise) {
    reportDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = window.indexedDB.open(REPORT_DB_NAME, REPORT_DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(REPORT_STORE_NAME)) {
          db.createObjectStore(REPORT_STORE_NAME, { keyPath: 'reportId' });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Unable to open report database.'));
    });
  }

  return reportDbPromise;
};

const readAllReportsFromIndexedDb = async () => {
  const db = await openReportDatabase();
  if (!db) return {} as Record<string, any>;

  const transaction = db.transaction(REPORT_STORE_NAME, 'readonly');
  const store = transaction.objectStore(REPORT_STORE_NAME);
  const values = await withRequestResult(store.getAll());
  const records: Record<string, any> = {};

  values.forEach((value: any) => {
    const normalizedRecord = normalizeReportRecord(value, { preferredId: value?.reportId });
    records[normalizedRecord.reportId] = normalizedRecord;
  });

  return records;
};

const readReportFromIndexedDb = async (reportId: string) => {
  const db = await openReportDatabase();
  if (!db) return null;

  const transaction = db.transaction(REPORT_STORE_NAME, 'readonly');
  const store = transaction.objectStore(REPORT_STORE_NAME);
  const value = await withRequestResult(store.get(reportId));
  return value ? normalizeReportRecord(value, { preferredId: reportId }) : null;
};

const writeReportToIndexedDb = async (report: any) => {
  const db = await openReportDatabase();
  if (!db) return;

  const transaction = db.transaction(REPORT_STORE_NAME, 'readwrite');
  const store = transaction.objectStore(REPORT_STORE_NAME);
  await withRequestResult(store.put(report));
};

const deleteReportFromIndexedDb = async (reportId: string) => {
  const db = await openReportDatabase();
  if (!db) return;

  const transaction = db.transaction(REPORT_STORE_NAME, 'readwrite');
  const store = transaction.objectStore(REPORT_STORE_NAME);
  await withRequestResult(store.delete(reportId));
};

const clearReportsInIndexedDb = async () => {
  const db = await openReportDatabase();
  if (!db) return;

  const transaction = db.transaction(REPORT_STORE_NAME, 'readwrite');
  const store = transaction.objectStore(REPORT_STORE_NAME);
  await withRequestResult(store.clear());
};

const ensureReportStorageReady = async () => {
  if (!canUseIndexedDb()) return;

  if (!reportStorageReadyPromise) {
    reportStorageReadyPromise = (async () => {
      const rawRecords = readRawReportRecords();
      const legacyRecords = isIndexedDbReportIndex(rawRecords) ? null : rawRecords;
      const legacyCurrentReport = safeParse<any | null>(localStorage.getItem(CURRENT_REPORT_KEY), null);
      const hasLegacyRecords = !!legacyRecords && Object.keys(legacyRecords).length > 0;
      const shouldMigrateCurrentReport =
        !!legacyCurrentReport &&
        (
          typeof legacyCurrentReport?.rooms !== 'undefined' ||
          typeof legacyCurrentReport?.propertyAddress !== 'undefined' ||
          typeof legacyCurrentReport?.coverPage !== 'undefined'
        );

      if (!hasLegacyRecords && !shouldMigrateCurrentReport) {
        if (isIndexedDbReportIndex(rawRecords)) {
          persistReportIndex(rawRecords.reportIds);
        }
        return;
      }

      const nextRecords = await readAllReportsFromIndexedDb();

      if (legacyRecords) {
        Object.entries(legacyRecords).forEach(([key, value]) => {
          const normalizedRecord = normalizeReportRecord(value, { preferredId: key });
          nextRecords[normalizedRecord.reportId] = normalizedRecord;
        });
      }

      if (shouldMigrateCurrentReport && legacyCurrentReport) {
        const normalizedCurrentReport = normalizeReportRecord(legacyCurrentReport, {
          preferredId:
            sanitizeReportId(localStorage.getItem(ACTIVE_REPORT_ID_KEY)) ||
            legacyCurrentReport?.reportId,
        });
        nextRecords[normalizedCurrentReport.reportId] = normalizedCurrentReport;
        localStorage.setItem(CURRENT_REPORT_KEY, JSON.stringify({ reportId: normalizedCurrentReport.reportId }));
        localStorage.setItem(ACTIVE_REPORT_ID_KEY, normalizedCurrentReport.reportId);
      }

      await clearReportsInIndexedDb();
      await Promise.all(Object.values(nextRecords).map((record) => writeReportToIndexedDb(record)));
      persistReportIndex(Object.keys(nextRecords));
    })();
  }

  await reportStorageReadyPromise;
};

const emitReportStorageUpdated = () => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(REPORT_STORAGE_UPDATED_EVENT));
};

const collectKnownReportIds = () => {
  const knownIds = new Set<string>();
  const rawHistory = readRawReportHistory();
  const rawRecords = readRawReportRecords();
  const legacyCurrentReport = safeParse<any | null>(localStorage.getItem(CURRENT_REPORT_KEY), null);
  const activeReportId = sanitizeReportId(localStorage.getItem(ACTIVE_REPORT_ID_KEY));

  rawHistory.forEach((entry) => {
    const reportId = sanitizeReportId(entry?.id) || buildLegacyReportId(entry);
    knownIds.add(reportId);
  });

  getIndexedReportIds(rawRecords).forEach((key) => {
    if (isIndexedDbReportIndex(rawRecords)) {
      const reportId = sanitizeReportId(key);
      if (reportId) {
        knownIds.add(reportId);
      }
      return;
    }

    const record = rawRecords[key];
    const reportId = sanitizeReportId(record?.reportId) || sanitizeReportId(key);
    if (reportId) {
      knownIds.add(reportId);
    }
  });

  if (sanitizeReportId(legacyCurrentReport?.reportId)) {
    knownIds.add(legacyCurrentReport.reportId.trim());
  }

  if (activeReportId) {
    knownIds.add(activeReportId);
  }

  return knownIds;
};

export const ensureUniqueReportId = (value: unknown, options?: { excludeId?: string }) => {
  const excludeId = sanitizeReportId(options?.excludeId);
  const knownIds = collectKnownReportIds();
  if (excludeId) {
    knownIds.delete(excludeId);
  }

  const proposedId = sanitizeReportId(value);
  if (!proposedId) {
    return createUniqueReportId(knownIds);
  }

  if (!knownIds.has(proposedId)) {
    return proposedId;
  }

  let suffix = 2;
  let nextCandidate = `${proposedId}-${suffix}`;

  while (knownIds.has(nextCandidate)) {
    suffix += 1;
    nextCandidate = `${proposedId}-${suffix}`;
  }

  return nextCandidate;
};

export const normalizeExtractedInfo = (
  value: Partial<ExtractedReportInfo> | undefined,
  fallbacks?: Partial<ExtractedReportInfo>
): ExtractedReportInfo => ({
  address: value?.address || fallbacks?.address || '',
  client: value?.client || fallbacks?.client || '',
  inspector: value?.inspector || fallbacks?.inspector || '',
  inspectionDate: value?.inspectionDate || fallbacks?.inspectionDate || '',
});

export const normalizeCoverPage = (
  value: Partial<ReportCoverPage> | undefined,
  fallbacks?: Partial<ReportCoverPage>
): ReportCoverPage => ({
  title: value?.title || fallbacks?.title || 'Home Inspection Report',
  titleXPercent:
    typeof value?.titleXPercent === 'number'
      ? Math.min(90, Math.max(10, value.titleXPercent))
      : typeof fallbacks?.titleXPercent === 'number'
        ? Math.min(90, Math.max(10, fallbacks.titleXPercent))
        : 50,
  titleYPercent:
    typeof value?.titleYPercent === 'number'
      ? Math.min(40, Math.max(4, value.titleYPercent))
      : typeof fallbacks?.titleYPercent === 'number'
        ? Math.min(40, Math.max(4, fallbacks.titleYPercent))
        : 18,
  titleFontSize:
    typeof value?.titleFontSize === 'number'
      ? Math.min(48, Math.max(16, value.titleFontSize))
      : typeof fallbacks?.titleFontSize === 'number'
        ? Math.min(48, Math.max(16, fallbacks.titleFontSize))
        : 24,
  detailsXPercent:
    typeof value?.detailsXPercent === 'number'
      ? Math.min(90, Math.max(10, value.detailsXPercent))
      : typeof fallbacks?.detailsXPercent === 'number'
        ? Math.min(90, Math.max(10, fallbacks.detailsXPercent))
        : 50,
  detailsYPercent:
    typeof value?.detailsYPercent === 'number'
      ? Math.min(92, Math.max(0, value.detailsYPercent))
      : typeof fallbacks?.detailsYPercent === 'number'
        ? Math.min(92, Math.max(0, fallbacks.detailsYPercent))
        : 84,
  inspectedOn: value?.inspectedOn || fallbacks?.inspectedOn || '',
  inspectedBy: value?.inspectedBy || fallbacks?.inspectedBy || '',
  address: value?.address || fallbacks?.address || '',
  masterImageDataUrl: value?.masterImageDataUrl || fallbacks?.masterImageDataUrl,
  imageWidthPercent:
    typeof value?.imageWidthPercent === 'number'
      ? Math.min(90, Math.max(10, value.imageWidthPercent))
      : typeof fallbacks?.imageWidthPercent === 'number'
        ? Math.min(90, Math.max(10, fallbacks.imageWidthPercent))
        : 46,
  imageHeightPercent:
    typeof value?.imageHeightPercent === 'number'
      ? Math.min(60, Math.max(10, value.imageHeightPercent))
      : typeof fallbacks?.imageHeightPercent === 'number'
        ? Math.min(60, Math.max(10, fallbacks.imageHeightPercent))
        : 28,
  imageXPercent:
    typeof value?.imageXPercent === 'number'
      ? Math.min(90, Math.max(0, value.imageXPercent))
      : typeof fallbacks?.imageXPercent === 'number'
        ? Math.min(90, Math.max(0, fallbacks.imageXPercent))
        : 27,
  imageYPercent:
    typeof value?.imageYPercent === 'number'
      ? Math.min(90, Math.max(0, value.imageYPercent))
      : typeof fallbacks?.imageYPercent === 'number'
        ? Math.min(90, Math.max(0, fallbacks.imageYPercent))
        : 21,
});

export const normalizeConditionLabels = (
  value: Partial<ReportConditionLabels> | undefined
): ReportConditionLabels => ({
  pass: {
    label: value?.pass?.label?.trim() || DEFAULT_CONDITION_LABELS.pass.label,
    color: value?.pass?.color || DEFAULT_CONDITION_LABELS.pass.color,
  },
  maintenance: {
    label: value?.maintenance?.label?.trim() || DEFAULT_CONDITION_LABELS.maintenance.label,
    color: value?.maintenance?.color || DEFAULT_CONDITION_LABELS.maintenance.color,
  },
  fail: {
    label: value?.fail?.label?.trim() || DEFAULT_CONDITION_LABELS.fail.label,
    color: value?.fail?.color || DEFAULT_CONDITION_LABELS.fail.color,
  },
});

export const normalizeHistoryEntry = (value: any): ReportHistoryEntry => {
  const info = normalizeExtractedInfo(value?.info, {
    address: value?.address,
  });
  const normalizedAddress =
    typeof value?.address === 'string'
      ? value.address
      : info.address || '';

  return {
    id: sanitizeReportId(value?.id) || buildLegacyReportId(value),
    name: value?.name || 'Untitled Report',
    address: normalizedAddress,
    uploadDate: value?.uploadDate || new Date().toISOString(),
    downloadDate: value?.downloadDate,
    status: value?.status === 'reviewing' || value?.status === 'complete' || value?.status === 'exported'
      ? value.status === 'exported'
        ? 'complete'
        : value.status
      : 'drafting',
    progress: typeof value?.progress === 'number' ? value.progress : 0,
    info,
    sourceFileName: value?.sourceFileName,
    cloudPath: typeof value?.cloudPath === 'string' ? value.cloudPath : undefined,
    updatedAt: typeof value?.updatedAt === 'string' ? value.updatedAt : undefined,
    revision: Number.isFinite(Number(value?.revision)) && value?.revision !== undefined && value?.revision !== null ? Number(value.revision) : undefined,
    updatedBy: typeof value?.updatedBy === 'string' ? value.updatedBy : undefined,
    versions: Array.isArray(value?.versions)
      ? value.versions.filter((version: any) => version && typeof version.path === 'string')
      : undefined,
  };
};

export const loadReportHistory = (): ReportHistoryEntry[] => {
  const history = safeParse<any[]>(localStorage.getItem(REPORT_HISTORY_KEY), []);
  return history.map(normalizeHistoryEntry);
};

export const saveReportHistory = (history: ReportHistoryEntry[]) => {
  const deduplicatedHistory: ReportHistoryEntry[] = [];

  history.map(normalizeHistoryEntry).forEach((entry) => {
    const existingIndex = deduplicatedHistory.findIndex((item) => item.id === entry.id);

    if (existingIndex >= 0) {
      deduplicatedHistory[existingIndex] = entry;
      return;
    }

    deduplicatedHistory.push(entry);
  });

  localStorage.setItem(REPORT_HISTORY_KEY, JSON.stringify(deduplicatedHistory));
  emitReportStorageUpdated();
};

export const loadReportBranding = (): ReportBrandingAssets => {
  const branding = safeParse<ReportBrandingAssets>(localStorage.getItem(REPORT_BRANDING_KEY), {});
  return {
    ...branding,
    logoScale:
      typeof branding.logoScale === 'number'
        ? Math.max(0.01, branding.logoScale)
        : 1,
    watermarkOpacity:
      typeof branding.watermarkOpacity === 'number'
        ? Math.min(1, Math.max(0, branding.watermarkOpacity))
        : 0.1,
    watermarkScale:
      typeof branding.watermarkScale === 'number'
        ? Math.max(0.01, branding.watermarkScale)
        : 1,
    coverTextLeftPercent:
      typeof branding.coverTextLeftPercent === 'number'
        ? Math.min(80, Math.max(0, branding.coverTextLeftPercent))
        : 2.8,
    coverTextTopPercent:
      typeof branding.coverTextTopPercent === 'number'
        ? Math.min(60, Math.max(0, branding.coverTextTopPercent))
        : 23.5,
    coverOvalLeftPercent:
      typeof branding.coverOvalLeftPercent === 'number'
        ? Math.min(95, Math.max(0, branding.coverOvalLeftPercent))
        : 38.1,
    coverOvalTopPercent:
      typeof branding.coverOvalTopPercent === 'number'
        ? Math.min(95, Math.max(0, branding.coverOvalTopPercent))
        : 15.7,
    coverOvalWidthPercent:
      typeof branding.coverOvalWidthPercent === 'number'
        ? Math.max(1, branding.coverOvalWidthPercent)
        : 59.5,
    coverOvalHeightPercent:
      typeof branding.coverOvalHeightPercent === 'number'
        ? Math.max(1, branding.coverOvalHeightPercent)
        : 42.1,
    defaultCoverPage: branding.defaultCoverPage
      ? normalizeCoverPage(branding.defaultCoverPage)
      : undefined,
  };
};

export const saveReportBranding = (branding: ReportBrandingAssets) => {
  localStorage.setItem(REPORT_BRANDING_KEY, JSON.stringify(branding));
};

const normalizeElementCondition = (value: unknown) =>
  value === 'fail' || value === 'maintenance' || value === 'pass'
    ? value
    : 'pass';

const normalizeReportImage = (value: any, index: number) => {
  const explicitLabel = typeof value?.label === 'string' ? value.label.trim() : '';
  const autoLabel =
    typeof value?.autoLabel === 'boolean'
      ? value.autoLabel
      : explicitLabel.length === 0;

  return {
    ...value,
    autoLabel,
    label: autoLabel ? String(index + 1) : explicitLabel,
  };
};

const normalizeReportElement = (value: any) => ({
  ...value,
  name: typeof value?.name === 'string' && value.name.trim() ? value.name : 'New Element',
  condition: normalizeElementCondition(value?.condition),
  notes: typeof value?.notes === 'string' ? value.notes : '',
  notesHtml: typeof value?.notesHtml === 'string' ? value.notesHtml : '',
  images: Array.isArray(value?.images) ? value.images.map(normalizeReportImage) : [],
});

const inferLegacySectionName = (value: any) => {
  const candidates = [
    value?.sectionName,
    value?.section,
    value?.roomName,
    value?.room,
    value?.category,
    value?.location,
  ];

  const matched = candidates.find((candidate) => typeof candidate === 'string' && candidate.trim());
  return matched ? matched.trim() : '';
};

const isLegacyElementAtRoomLevel = (value: any) =>
  !!value &&
  !Array.isArray(value?.elements) &&
  (
    typeof value?.condition === 'string' ||
    typeof value?.notes === 'string' ||
    typeof value?.notesHtml === 'string' ||
    Array.isArray(value?.images)
  );

const normalizeReportRoom = (value: any, index: number) => {
  if (isLegacyElementAtRoomLevel(value)) {
    return {
      name: inferLegacySectionName(value) || `Section ${index + 1}`,
      elements: [normalizeReportElement(value)],
    };
  }

  return {
    ...value,
    name: typeof value?.name === 'string' && value.name.trim() ? value.name : `Section ${index + 1}`,
    elements: Array.isArray(value?.elements) ? value.elements.map(normalizeReportElement) : [],
  };
};

const normalizeReportRooms = (rooms: any) => {
  if (!Array.isArray(rooms)) return [];

  if (rooms.length > 0 && rooms.every(isLegacyElementAtRoomLevel)) {
    const groupedRooms = new Map<string, any[]>();

    rooms.forEach((roomLikeElement) => {
      const sectionName = inferLegacySectionName(roomLikeElement) || 'General Section';
      const existingGroup = groupedRooms.get(sectionName) || [];
      existingGroup.push(normalizeReportElement(roomLikeElement));
      groupedRooms.set(sectionName, existingGroup);
    });

    return Array.from(groupedRooms.entries()).map(([name, elements]) => ({
      name,
      elements,
    }));
  }

  return rooms.map(normalizeReportRoom);
};

export const normalizeReportData = (value: any) => {
  const info = normalizeExtractedInfo(value?.info, {
    address: value?.propertyAddress,
    inspectionDate: value?.inspectionDate,
  });
  const fallbackAddress = info.address || value?.propertyAddress || value?.coverPage?.address || '';

  const coverPage = normalizeCoverPage(value?.coverPage, {
    title: 'Home Inspection Report',
    inspectedOn: info.inspectionDate || value?.inspectionDate || '',
    inspectedBy: info.inspector || '',
    address: fallbackAddress,
  });

  return {
    ...value,
    reportId: sanitizeReportId(value?.reportId),
    info,
    coverPage,
    sectionHeadingFontSize:
      typeof value?.sectionHeadingFontSize === 'number'
        ? Math.min(30, Math.max(12, value.sectionHeadingFontSize))
        : 16,
    footerAddress:
      typeof value?.footerAddress === 'string'
        ? value.footerAddress
        : fallbackAddress,
    conditionLabels: normalizeConditionLabels(value?.conditionLabels),
    imagesPerLine: typeof value?.imagesPerLine === 'number' ? value.imagesPerLine : 2,
    rooms: normalizeReportRooms(value?.rooms),
  };
};

const normalizeReportRecord = (
  value: any,
  options?: {
    preferredId?: string;
    ensureUnique?: boolean;
    excludeId?: string;
  }
) => {
  const normalized = normalizeReportData(value);
  const currentId = sanitizeReportId(normalized.reportId) || sanitizeReportId(options?.preferredId);

  const reportId = options?.ensureUnique
    ? ensureUniqueReportId(currentId, { excludeId: options?.excludeId })
    : currentId || buildLegacyReportId(normalized);

  return {
    ...normalized,
    reportId,
  };
};

export const loadReportRecords = async (): Promise<Record<string, any>> => {
  await ensureReportStorageReady();

  if (!canUseIndexedDb()) {
    const rawRecords = readRawReportRecords();
    if (isIndexedDbReportIndex(rawRecords)) {
      return {};
    }

    return Object.entries(rawRecords).reduce<Record<string, any>>((records, [key, value]) => {
      const normalizedRecord = normalizeReportRecord(value, { preferredId: key });
      records[normalizedRecord.reportId] = normalizedRecord;
      return records;
    }, {});
  }

  const records = await readAllReportsFromIndexedDb();
  persistReportIndex(Object.keys(records));
  return records;
};

export const loadReportRecord = async (reportId: string | undefined) => {
  const normalizedId = sanitizeReportId(reportId);
  if (!normalizedId) return null;

  await ensureReportStorageReady();

  if (!canUseIndexedDb()) {
    const records = await loadReportRecords();
    const record = records[normalizedId];
    return record ? normalizeReportRecord(record, { preferredId: normalizedId }) : null;
  }

  return readReportFromIndexedDb(normalizedId);
};

export const saveReportRecord = async (report: any, options?: { ensureUnique?: boolean; excludeId?: string }) => {
  const normalizedReport = normalizeReportRecord(report, {
    ensureUnique: options?.ensureUnique,
    excludeId: options?.excludeId,
  });

  await ensureReportStorageReady();

  if (!canUseIndexedDb()) {
    const rawRecords = readRawReportRecords();
    const currentRecords = isIndexedDbReportIndex(rawRecords) ? {} : rawRecords;
    localStorage.setItem(
      REPORT_RECORDS_KEY,
      JSON.stringify({
        ...currentRecords,
        [normalizedReport.reportId]: normalizedReport,
      })
    );
    return normalizedReport;
  }

  await writeReportToIndexedDb(normalizedReport);
  const rawRecords = readRawReportRecords();
  const currentIds = new Set(getIndexedReportIds(rawRecords));
  currentIds.add(normalizedReport.reportId);
  persistReportIndex(Array.from(currentIds));
  return normalizedReport;
};

export const replaceReportRecords = async (records: Record<string, any>) => {
  const normalizedRecords: Record<string, any> = {};

  Object.entries(records || {}).forEach(([key, value]) => {
    const normalizedRecord = normalizeReportRecord(value, { preferredId: key });
    normalizedRecords[normalizedRecord.reportId] = normalizedRecord;
  });

  await ensureReportStorageReady();

  if (!canUseIndexedDb()) {
    localStorage.setItem(REPORT_RECORDS_KEY, JSON.stringify(normalizedRecords));
    emitReportStorageUpdated();
    return;
  }

  await clearReportsInIndexedDb();
  await Promise.all(Object.values(normalizedRecords).map((record) => writeReportToIndexedDb(record)));
  persistReportIndex(Object.keys(normalizedRecords));
  emitReportStorageUpdated();
};

export const deleteReportRecord = async (reportId: string | undefined) => {
  const normalizedId = sanitizeReportId(reportId);
  if (!normalizedId) return;
  removeSyncMeta(normalizedId);

  await ensureReportStorageReady();

  if (!canUseIndexedDb()) {
    const rawRecords = readRawReportRecords();
    const currentRecords = isIndexedDbReportIndex(rawRecords) ? {} : rawRecords;
    if (!currentRecords[normalizedId]) return;
    const nextRecords = { ...currentRecords };
    delete nextRecords[normalizedId];
    localStorage.setItem(REPORT_RECORDS_KEY, JSON.stringify(nextRecords));
    emitReportStorageUpdated();
    return;
  }

  await deleteReportFromIndexedDb(normalizedId);
  const rawRecords = readRawReportRecords();
  const nextIds = getIndexedReportIds(rawRecords).filter((id) => sanitizeReportId(id) !== normalizedId);
  persistReportIndex(nextIds);
  emitReportStorageUpdated();
};

const buildHistoryEntryFromReport = (report: any, existing?: Partial<ReportHistoryEntry>) => {
  const normalizedReport = normalizeReportRecord(report, { preferredId: existing?.id });
  const info = normalizeExtractedInfo(normalizedReport?.info, {
    address: normalizedReport?.propertyAddress || normalizedReport?.coverPage?.address,
    inspectionDate: normalizedReport?.inspectionDate,
  });
  const address =
    info.address ||
    normalizedReport?.propertyAddress ||
    normalizedReport?.coverPage?.address ||
    existing?.address ||
    '';

  return normalizeHistoryEntry({
    ...existing,
    id: normalizedReport.reportId,
    name:
      existing?.name ||
      normalizedReport?.name ||
      address.split(',')[0] ||
      normalizedReport?.coverPage?.title ||
      'Untitled Report',
    address,
    uploadDate: existing?.uploadDate || new Date().toISOString(),
    downloadDate: existing?.downloadDate,
    status: existing?.status || 'drafting',
    progress: typeof existing?.progress === 'number' ? existing.progress : 10,
    info,
    sourceFileName: existing?.sourceFileName || normalizedReport?.sourceFileName,
  });
};

export const syncReportToHistory = (report: any) => {
  const normalizedReport = normalizeReportRecord(report);
  const currentHistory = loadReportHistory();
  const existingEntry = currentHistory.find((entry) => entry.id === normalizedReport.reportId);
  const nextEntry = buildHistoryEntryFromReport(normalizedReport, existingEntry);
  const nextHistory = existingEntry
    ? currentHistory.map((entry) => (entry.id === normalizedReport.reportId ? nextEntry : entry))
    : [nextEntry, ...currentHistory];

  saveReportHistory(nextHistory);
  return nextHistory;
};

export const setCurrentReportById = async (reportId: string | undefined) => {
  const report = await loadReportRecord(reportId);
  if (!report) return null;

  if (typeof window !== 'undefined') {
    (window as typeof window & { [VOLATILE_CURRENT_REPORT_KEY]?: any })[VOLATILE_CURRENT_REPORT_KEY] = report;
  }

  localStorage.setItem(CURRENT_REPORT_KEY, JSON.stringify({ reportId: report.reportId }));
  localStorage.setItem(ACTIVE_REPORT_ID_KEY, report.reportId);
  emitReportStorageUpdated();
  return report;
};

export const loadCurrentReport = async () => {
  const volatileReport =
    typeof window !== 'undefined'
      ? (window as typeof window & { [VOLATILE_CURRENT_REPORT_KEY]?: any })[VOLATILE_CURRENT_REPORT_KEY]
      : null;
  if (volatileReport) {
    return normalizeReportRecord(volatileReport);
  }

  const activeReportId = sanitizeReportId(localStorage.getItem(ACTIVE_REPORT_ID_KEY));
  if (activeReportId) {
    const savedRecord = await loadReportRecord(activeReportId);
    if (savedRecord) {
      return savedRecord;
    }
  }

  const report = safeParse<any | null>(localStorage.getItem(CURRENT_REPORT_KEY), null);
  if (!report) return null;

  if (sanitizeReportId(report?.reportId)) {
    return loadReportRecord(report.reportId);
  }

  return normalizeReportRecord(report, { preferredId: activeReportId || report?.reportId });
};

/**
 * Saves a report in this browser and makes it the report being edited.
 *
 * Normal saves are edits: they are marked as "not in the cloud yet" and queued
 * for upload. Pass `fromCloudRevision` when the report was just downloaded from
 * the cloud: the local copy is then recorded as identical to that cloud
 * revision and nothing is uploaded.
 */
export const saveCurrentReport = async (report: any, options?: { fromCloudRevision?: number }) => {
  const currentStoredReport = safeParse<any | null>(localStorage.getItem(CURRENT_REPORT_KEY), null);
  const activeReportId = sanitizeReportId(localStorage.getItem(ACTIVE_REPORT_ID_KEY));
  const normalized = await saveReportRecord(report, {
    ensureUnique: !sanitizeReportId(report?.reportId) && !activeReportId && !sanitizeReportId(currentStoredReport?.reportId),
    excludeId:
      sanitizeReportId(report?.reportId) ||
      activeReportId ||
      sanitizeReportId(currentStoredReport?.reportId) ||
      undefined,
  });

  if (typeof window !== 'undefined') {
    (window as typeof window & { [VOLATILE_CURRENT_REPORT_KEY]?: any })[VOLATILE_CURRENT_REPORT_KEY] = normalized;
  }

  localStorage.setItem(
    CURRENT_REPORT_KEY,
    canUseIndexedDb() ? JSON.stringify({ reportId: normalized.reportId }) : JSON.stringify(normalized)
  );
  localStorage.setItem(ACTIVE_REPORT_ID_KEY, normalized.reportId);
  const nextHistory = syncReportToHistory(normalized);
  const historyEntry = nextHistory.find((entry) => entry.id === normalized.reportId);

  if (typeof options?.fromCloudRevision === 'number') {
    setSessionRevision(normalized.reportId, options.fromCloudRevision);
    setSyncMeta(normalized.reportId, {
      baseRevision: options.fromCloudRevision,
      dirty: false,
      session: SESSION_ID,
      savedAt: new Date().toISOString(),
    });
  } else {
    const stamp = createSaveStamp();
    setSyncMeta(normalized.reportId, {
      baseRevision: getSessionRevision(normalized.reportId),
      dirty: true,
      stamp,
      session: SESSION_ID,
      savedAt: new Date().toISOString(),
    });
    if (historyEntry) {
      queueCloudReportSync(normalized, historyEntry, stamp);
    }
  }
  emitReportStorageUpdated();
  return normalized;
};

/**
 * Re-queues the upload of a report whose local edits never reached the cloud
 * (closed tab, lost connection, expired sign-in).
 */
export const resumeReportCloudSync = (report: any) => {
  const normalized = normalizeReportRecord(report);
  const meta = getSyncMeta(normalized.reportId);
  if (!meta?.dirty) return false;
  // This tab is already uploading (or about to upload) these edits.
  if (isReportSyncQueued(normalized.reportId)) return true;
  const history = syncReportToHistory(normalized);
  const historyEntry = history.find((entry) => entry.id === normalized.reportId);
  if (!historyEntry) return false;
  queueCloudReportSync(normalized, historyEntry, meta.stamp);
  return true;
};

export const clearCurrentReport = () => {
  if (typeof window !== 'undefined') {
    delete (window as typeof window & { [VOLATILE_CURRENT_REPORT_KEY]?: any })[VOLATILE_CURRENT_REPORT_KEY];
  }

  localStorage.removeItem(CURRENT_REPORT_KEY);
  localStorage.removeItem(ACTIVE_REPORT_ID_KEY);
  emitReportStorageUpdated();
};

export const markReportAsDownloaded = (reportId: string | undefined) => {
  if (!reportId) return;

  const history = loadReportHistory();
  const updatedHistory = history.map((report) =>
    report.id === reportId
      ? {
          ...report,
          status: 'complete' as const,
          progress: 100,
          downloadDate: new Date().toISOString(),
        }
      : report
  );

  saveReportHistory(updatedHistory);
};
