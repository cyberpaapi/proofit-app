import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { isAuthenticated } from "../../server/auth.js";
import { assertMethod, json, readJsonBody } from "../../server/http.js";

const isAllowedPath = (pathname: string) =>
  /^proofit\/(reports|documents)\/[a-zA-Z0-9._/-]+$/.test(pathname) &&
  !pathname.includes("..");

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
        if (!isAllowedPath(pathname)) throw new Error("Unsupported upload path.");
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
          allowOverwrite: true,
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
