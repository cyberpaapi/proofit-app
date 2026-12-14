import { generateClientTokenFromReadWriteToken, handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { isAuthenticated } from "../../server/auth.js";
import { RELOAD_MESSAGE, assertMethod, json, readJsonBody } from "../../server/http.js";

const isDocumentPath = (pathname: string) =>
  /^proofit\/documents\/[a-zA-Z0-9._/-]+$/.test(pathname) && !pathname.includes("..");
// Every report save is its own immutable file: proofit/reports/<reportId>/<unique>.json.
// The old single-file layout (proofit/reports/<reportId>.json) is refused so a browser tab
// still running old code cannot overwrite a report.
// Photos are stored once, named after their own content.
const ASSET_CONTENT_TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
const isAssetPath = (pathname: string) => /^proofit\/assets\/[0-9a-f]{32}\.(jpg|png|webp|gif)$/.test(pathname);
/** Report files may only be written by tabs running code that understands the current layout. */
const MIN_REPORT_CLIENT_VERSION = 3;
const isReportVersionPath = (pathname: string) =>
  /^proofit\/reports\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\.json$/.test(pathname) && !pathname.includes("..");

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["POST"])) return;

  try {
    const body = await readJsonBody<HandleUploadBody>(req);
    if (body.type === "blob.generate-client-token" && !isAuthenticated(req)) {
      return json(res, 401, { error: "Authentication required." });
    }

    // One request authorises a whole batch of photo uploads.
    if ((body as any).type === "proofit.asset-tokens") {
      if (!isAuthenticated(req)) return json(res, 401, { error: "Authentication required." });
      const assets: any[] = Array.isArray((body as any).assets) ? (body as any).assets.slice(0, 200) : [];
      const validUntil = Date.now() + 30 * 60 * 1000;
      const tokens: { id: string; pathname: string; token: string }[] = [];
      for (const asset of assets) {
        const id = String(asset?.id || "");
        const ext = String(asset?.ext || "");
        const pathname = `proofit/assets/${id}.${ext}`;
        if (!isAssetPath(pathname)) return json(res, 400, { error: "Invalid photo reference." });
        tokens.push({
          id,
          pathname,
          token: await generateClientTokenFromReadWriteToken({
            pathname,
            allowedContentTypes: [ASSET_CONTENT_TYPES[ext]],
            maximumSizeInBytes: 40 * 1024 * 1024,
            addRandomSuffix: false,
            // The name is the content's own fingerprint, so re-uploading the same photo is harmless.
            allowOverwrite: true,
            cacheControlMaxAge: 31536000,
            validUntil,
          }),
        });
      }
      return json(res, 200, { tokens });
    }

    const response = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const isReport = isReportVersionPath(pathname);
        if (!isReport && !isDocumentPath(pathname)) {
          throw new Error(/^proofit\/reports\//.test(pathname) ? RELOAD_MESSAGE : "Unsupported upload path.");
        }
        if (isReport && !(Number(clientPayload) >= MIN_REPORT_CLIENT_VERSION)) throw new Error(RELOAD_MESSAGE);
        return {
          allowedContentTypes: [
            "application/json",
            "application/pdf",
            "application/msword",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.ms-excel",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "text/plain",
            "text/csv",
            "application/rtf",
            "application/octet-stream",
            "image/*",
          ],
          maximumSizeInBytes: 200 * 1024 * 1024,
          addRandomSuffix: false,
          allowOverwrite: !isReport,
          cacheControlMaxAge: 60,
        };
      },
      onUploadCompleted: async () => undefined,
    });

    json(res, 200, response);
  } catch (error: any) {
    console.error("Blob upload token failed", error);
    json(res, 400, { error: error?.message || "Unable to authorize upload." });
  }
}
