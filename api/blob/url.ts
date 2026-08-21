import { issueSignedToken, presignUrl } from "@vercel/blob";
import { requireAuth } from "../../server/auth.js";
import { assertMethod, json } from "../../server/http.js";

const isAllowedPath = (pathname: string) =>
  /^proofit\/(reports|documents)\/[a-zA-Z0-9._/-]+$/.test(pathname) &&
  !pathname.includes("..");

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["GET"])) return;
  if (!requireAuth(req, res)) return;

  const pathname = typeof req.query?.pathname === "string" ? req.query.pathname : "";
  if (!isAllowedPath(pathname)) return json(res, 400, { error: "Invalid blob path." });

  try {
    const validUntil = Date.now() + 5 * 60 * 1000;
    const token = await issueSignedToken({ pathname, operations: ["get"], validUntil });
    const { presignedUrl } = await presignUrl(token, {
      access: "private",
      operation: "get",
      pathname,
      validUntil,
      useCache: false,
    });
    json(res, 200, { url: presignedUrl });
  } catch (error: any) {
    console.error("Signed URL request failed", error);
    json(res, 500, { error: error?.message || "Unable to create a download link." });
  }
}
