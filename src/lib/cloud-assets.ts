/**
 * Photos are stored once, outside the report file.
 *
 * In the browser a report keeps its photos inline (as data URLs), exactly as
 * before. Only the copy sent to the cloud is "slimmed": every photo is replaced
 * by a short reference to a file named after the photo's own content
 * (proofit/assets/<hash>.<ext>). A photo is uploaded the first time it is seen
 * and never again, so a save uploads the text plus any new photos instead of
 * the whole report. When a report is downloaded, the references are swapped
 * back for the photos before anything else sees it.
 */

export interface AssetBackend {
  /** Asks the server for one-time upload permissions for the given photo files. */
  requestUploadTokens(assets: { id: string; ext: string; contentType: string }[]): Promise<{ id: string; pathname: string; token: string }[]>;
  uploadWithToken(pathname: string, body: Blob, token: string, contentType: string): Promise<void>;
  /** Short-lived download links for the given photo files. */
  getDownloadUrls(pathnames: string[]): Promise<Record<string, string>>;
  fetchBytes(url: string): Promise<Uint8Array>;
  /** Remembers which photos this browser knows are already in the cloud. */
  isKnown(id: string): boolean;
  markKnown(ids: string[]): void;
}

export interface AssetProgress { doneBytes: number; totalBytes: number; }

const DATA_URL_SOURCE = "data:image\\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+";
const dataUrlPattern = () => new RegExp(DATA_URL_SOURCE, "g");
const ASSET_REF_SOURCE = "proofit-asset:([0-9a-f]{32})\\.([a-z0-9]+)";
/** A fresh pattern per use: a shared global pattern remembers where its last search stopped. */
const assetRefPattern = () => new RegExp(ASSET_REF_SOURCE, "g");
const ASSET_REF_TEST = new RegExp(ASSET_REF_SOURCE);
/** Tiny inline images (icons) are not worth a separate file. */
const MIN_DATA_URL_CHARS = 4096;
const UPLOAD_CONCURRENCY = 4;
const DOWNLOAD_CONCURRENCY = 6;

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};
const MIME_BY_EXT: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };

export const assetPath = (id: string, ext: string) => `proofit/assets/${id}.${ext}`;

const base64ToBytes = (base64: string) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
};

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunk) as unknown as number[]);
  }
  return btoa(binary);
};

const sha256Hex = async (bytes: Uint8Array) => {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";
  for (let index = 0; index < digest.length; index += 1) hex += digest[index].toString(16).padStart(2, "0");
  return hex;
};

interface ParsedAsset { id: string; ext: string; mime: string; bytes: Uint8Array; ref: string; }

/**
 * Photo -> reference, remembered so unchanged photos are not decoded and hashed again on
 * every save. Keyed by a fingerprint (length plus samples taken across the whole image)
 * rather than the image itself, so the memory cost is a few hundred bytes per photo.
 */
const refByFingerprint = new Map<string, { ref: string; id: string; ext: string; mime: string } | null>();
const MAX_REMEMBERED = 20000;
const fingerprint = (dataUrl: string) => {
  const length = dataUrl.length;
  let key = `${length}|${dataUrl.slice(0, 48)}|${dataUrl.slice(-48)}`;
  for (let part = 1; part <= 8; part += 1) {
    const at = Math.floor((length * part) / 9);
    key += `|${dataUrl.slice(at, at + 24)}`;
  }
  return key;
};
const remember = (dataUrl: string, value: { ref: string; id: string; ext: string; mime: string } | null) => {
  if (refByFingerprint.size >= MAX_REMEMBERED) refByFingerprint.clear();
  refByFingerprint.set(fingerprint(dataUrl), value);
};
/** Lets the page repaint during long loops over many photos. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Turns one data URL into an asset, or returns null when it must stay inline
 * (unsupported type, or it would not come back byte-for-byte identical).
 */
const parseDataUrl = async (dataUrl: string): Promise<ParsedAsset | null> => {
  const comma = dataUrl.indexOf(",");
  const header = dataUrl.slice(5, comma); // after "data:"
  const mime = header.replace(/;base64$/, "");
  const ext = EXT_BY_MIME[mime];
  if (!ext) return null;
  const base64 = dataUrl.slice(comma + 1);
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(base64);
  } catch {
    return null;
  }
  // Only split out photos that are guaranteed to be restored exactly as they were.
  if (bytesToBase64(bytes) !== base64) return null;
  const id = (await sha256Hex(bytes)).slice(0, 32);
  return { id, ext, mime, bytes, ref: `proofit-asset:${id}.${ext}` };
};

/** Deep copy of `value` with every string passed through `mapString` (unchanged parts are shared, not copied). */
const mapStrings = (value: any, mapString: (text: string) => string): any => {
  if (typeof value === "string") return mapString(value);
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const mapped = mapStrings(item, mapString);
      if (mapped !== item) changed = true;
      return mapped;
    });
    return changed ? next : value;
  }
  if (value && typeof value === "object") {
    let changed = false;
    const next: Record<string, any> = {};
    for (const key of Object.keys(value)) {
      const mapped = mapStrings(value[key], mapString);
      if (mapped !== value[key]) changed = true;
      next[key] = mapped;
    }
    return changed ? next : value;
  }
  return value;
};

const forEachString = (value: any, visit: (text: string) => void) => {
  if (typeof value === "string") visit(value);
  else if (Array.isArray(value)) value.forEach((item) => forEachString(item, visit));
  else if (value && typeof value === "object") Object.keys(value).forEach((key) => forEachString(value[key], visit));
};

const runPool = async <T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) => {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      await worker(item);
    }
  });
  await Promise.all(runners);
};

export const hasAssetRefs = (report: any) => {
  let found = false;
  forEachString(report, (text) => {
    if (!found && text.includes("proofit-asset:")) found = ASSET_REF_TEST.test(text);
  });
  return found;
};

/**
 * Returns the copy of `report` to store in the cloud: photos replaced by
 * references, after making sure every referenced photo is in the cloud.
 * Throws (and uploads no report) if any photo could not be uploaded.
 */
export const slimReportForCloud = async (
  report: any,
  backend: AssetBackend,
  onProgress?: (progress: AssetProgress) => void
) => {
  // 1. Find every distinct photo.
  const dataUrls = new Set<string>();
  forEachString(report, (text) => {
    if (text.length < MIN_DATA_URL_CHARS || !text.includes("data:image/")) return;
    const matches = text.match(dataUrlPattern());
    if (matches) matches.forEach((match) => { if (match.length >= MIN_DATA_URL_CHARS) dataUrls.add(match); });
  });

  // 2. Work out each photo's reference (hashing only photos not seen before in this tab).
  const toUpload = new Map<string, ParsedAsset>();
  let photoCount = 0;
  let processed = 0;
  for (const dataUrl of dataUrls) {
    let known = refByFingerprint.get(fingerprint(dataUrl));
    let parsed: ParsedAsset | null = null;
    if (known === undefined) {
      parsed = await parseDataUrl(dataUrl);
      known = parsed ? { ref: parsed.ref, id: parsed.id, ext: parsed.ext, mime: parsed.mime } : null;
      remember(dataUrl, known);
      processed += 1;
      if (processed % 6 === 0) await breathe();
    }
    if (!known) continue;
    photoCount += 1;
    if (!backend.isKnown(known.id) && !toUpload.has(known.id)) {
      toUpload.set(known.id, parsed || (await parseDataUrl(dataUrl))!);
    }
  }

  // 3. Upload the photos the cloud does not have yet.
  const pending = [...toUpload.values()];
  const totalBytes = pending.reduce((sum, asset) => sum + asset.bytes.length, 0);
  let doneBytes = 0;
  onProgress?.({ doneBytes, totalBytes });
  for (let offset = 0; offset < pending.length; offset += 200) {
    const batch = pending.slice(offset, offset + 200);
    const tokens = await backend.requestUploadTokens(batch.map((asset) => ({ id: asset.id, ext: asset.ext, contentType: asset.mime })));
    const tokenById = new Map(tokens.map((token) => [token.id, token]));
    await runPool(batch, UPLOAD_CONCURRENCY, async (asset) => {
      const token = tokenById.get(asset.id);
      if (!token) throw new Error("The server did not allow a photo upload.");
      await backend.uploadWithToken(token.pathname, new Blob([asset.bytes], { type: asset.mime }), token.token, asset.mime);
      backend.markKnown([asset.id]);
      doneBytes += asset.bytes.length;
      onProgress?.({ doneBytes, totalBytes });
    });
  }

  // 4. Replace the photos by their references.
  const slim = mapStrings(report, (text) => {
    if (text.length < MIN_DATA_URL_CHARS || !text.includes("data:image/")) return text;
    return text.replace(dataUrlPattern(), (match) => (match.length >= MIN_DATA_URL_CHARS ? refByFingerprint.get(fingerprint(match))?.ref : undefined) || match);
  });

  return { report: slim, photoCount, uploadedPhotos: pending.length, uploadedBytes: totalBytes };
};

/** Photos already present in a report stored on this computer, keyed by asset id, for reuse instead of downloading. */
export const collectLocalPhotos = async (report: any) => {
  const photos = new Map<string, string>();
  const dataUrls = new Set<string>();
  forEachString(report, (text) => {
    if (text.length < MIN_DATA_URL_CHARS || !text.includes("data:image/")) return;
    const matches = text.match(dataUrlPattern());
    if (matches) matches.forEach((match) => { if (match.length >= MIN_DATA_URL_CHARS) dataUrls.add(match); });
  });
  let processed = 0;
  for (const dataUrl of dataUrls) {
    let known = refByFingerprint.get(fingerprint(dataUrl));
    if (known === undefined) {
      const parsed = await parseDataUrl(dataUrl);
      known = parsed ? { ref: parsed.ref, id: parsed.id, ext: parsed.ext, mime: parsed.mime } : null;
      remember(dataUrl, known);
      processed += 1;
      if (processed % 6 === 0) await breathe();
    }
    if (known) photos.set(known.id, dataUrl);
  }
  return photos;
};

/**
 * Puts the photos back into a report downloaded from the cloud. Reports saved
 * before photos were split out contain no references and are returned as-is.
 * Throws if any photo cannot be fetched, so an incomplete report is never used.
 */
export const restoreReportPhotos = async (
  report: any,
  backend: AssetBackend,
  options?: { reuse?: Map<string, string>; onProgress?: (done: number, total: number) => void }
) => {
  const wanted = new Map<string, string>(); // id -> ext
  forEachString(report, (text) => {
    if (!text.includes("proofit-asset:")) return;
    for (const match of text.matchAll(assetRefPattern())) wanted.set(match[1], match[2]);
  });
  if (wanted.size === 0) return report;

  const photos = new Map<string, string>();
  const missing: { id: string; ext: string }[] = [];
  for (const [id, ext] of wanted) {
    const reusable = options?.reuse?.get(id);
    if (reusable) photos.set(id, reusable);
    else missing.push({ id, ext });
  }

  let done = wanted.size - missing.length;
  options?.onProgress?.(done, wanted.size);
  for (let offset = 0; offset < missing.length; offset += 100) {
    const batch = missing.slice(offset, offset + 100);
    const urls = await backend.getDownloadUrls(batch.map((asset) => assetPath(asset.id, asset.ext)));
    await runPool(batch, DOWNLOAD_CONCURRENCY, async (asset) => {
      const url = urls[assetPath(asset.id, asset.ext)];
      if (!url) throw new Error("A photo of this report is missing from the cloud.");
      const bytes = await backend.fetchBytes(url);
      const dataUrl = `data:${MIME_BY_EXT[asset.ext] || "application/octet-stream"};base64,${bytesToBase64(bytes)}`;
      photos.set(asset.id, dataUrl);
      remember(dataUrl, { ref: `proofit-asset:${asset.id}.${asset.ext}`, id: asset.id, ext: asset.ext, mime: MIME_BY_EXT[asset.ext] });
      done += 1;
      options?.onProgress?.(done, wanted.size);
    });
  }
  backend.markKnown([...wanted.keys()]);

  return mapStrings(report, (text) => {
    if (!text.includes("proofit-asset:")) return text;
    return text.replace(assetRefPattern(), (match, id) => photos.get(id) || match);
  });
};
