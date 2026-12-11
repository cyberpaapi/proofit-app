import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { isAuthenticated } from "../../server/auth.js";
import { assertMethod, json, readJsonBody } from "../../server/http.js";

const isDocumentPath = (pathname: string) =>
  /^proofit\/documents\/[a-zA-Z0-9._/-]+$/.test(pathname) && !pathname.includes("..");
// Every report save is its own immutable file: proofit/reports/<reportId>/<unique>.json.
// The old single-file layout (proofit/reports/<reportId>.json) is refused so a browser tab
// still running old code cannot overwrite a report.
const isReportVersionPath = (pathname: string) =>
  /^proofit\/reports\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\.json$/.test(pathname) && !pathname.includes("..");

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["POST"])) return;

  try {
    const body = await readJsonBody<HandleUploadBody>(req);
    if (body.type === "blob.generate-client-token" && !isAuthenticated(req)) {
      return json(res, 401, { error: "Authentication required." });
    }

    const response = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname) => {
        const isReport = isReportVersionPath(pathname);
        if (!isReport && !isDocumentPath(pathname)) {
          throw new Error(/^proofit\/reports\//.test(pathname)
            ? "ProofIT was updated. Reload this page to keep saving to the cloud."
            : "Unsupported upload path.");
        }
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
