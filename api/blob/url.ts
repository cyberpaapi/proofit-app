import { createHash } from "node:crypto";
import { get, issueSignedToken, presignUrl } from "@vercel/blob";
import { requireAuth } from "../../server/auth.js";
import { assertClientVersion, assertMethod, json, readJsonBody } from "../../server/http.js";

const isAllowedPath = (pathname: string) =>
  /^proofit\/(reports|documents|assets)\/[a-zA-Z0-9._/-]+$/.test(pathname) &&
  !pathname.includes("..");

const presign = async (pathname: string) => {
  const validUntil = Date.now() + 5 * 60 * 1000;
  const token = await issueSignedToken({ pathname, operations: ["get"], validUntil });
  const { presignedUrl } = await presignUrl(token, {
    access: "private",
    operation: "get",
    pathname,
    validUntil,
    useCache: false,
  });
  return presignedUrl;
};

// Fingerprinting a large report file reads all of it; allow more than the default time.
export const config = { maxDuration: 60 };

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["GET", "POST"])) return;
  if (!requireAuth(req, res)) return;
  if (!assertClientVersion(req, res)) return;

  try {
    // POST: download links for a batch of files (a report's photos) in one request.
    if (req.method === "POST") {
      const body = await readJsonBody<{ pathnames?: unknown; digest?: unknown }>(req);

      // Fingerprint of one stored file, so a browser can tell whether its own copy is identical
      // to the cloud's without downloading it.
      if (typeof body.digest === "string") {
        if (!isAllowedPath(body.digest)) return json(res, 400, { error: "Invalid blob path." });
        const result = await get(body.digest, { access: "private", useCache: false });
        if (!result || result.statusCode !== 200 || !result.stream) return json(res, 404, { error: "File not found." });
        const hash = createHash("sha256");
        let size = 0;
        const reader = (result.stream as ReadableStream<Uint8Array>).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          hash.update(value);
          size += value.byteLength;
        }
        return json(res, 200, { sha256: hash.digest("hex"), size });
      }

      const pathnames = Array.isArray(body.pathnames) ? body.pathnames.slice(0, 100).map(String) : [];
      if (pathnames.some((pathname) => !isAllowedPath(pathname))) return json(res, 400, { error: "Invalid blob path." });
      const urls: Record<string, string> = {};
      for (let offset = 0; offset < pathnames.length; offset += 20) {
        const batch = pathnames.slice(offset, offset + 20);
        const links = await Promise.all(batch.map(presign));
        batch.forEach((pathname, index) => { urls[pathname] = links[index]; });
      }
      return json(res, 200, { urls });
    }

    const pathname = typeof req.query?.pathname === "string" ? req.query.pathname : "";
    if (!isAllowedPath(pathname)) return json(res, 400, { error: "Invalid blob path." });
    json(res, 200, { url: await presign(pathname) });
  } catch (error: any) {
    console.error("Signed URL request failed", error);
    json(res, 500, { error: error?.message || "Unable to create a download link." });
  }
}
