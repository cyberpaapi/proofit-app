import { del } from "@vercel/blob";
import { requireAuth } from "../../server/auth.js";
import { assertMethod, assertSameOrigin, json, readJsonBody } from "../../server/http.js";

const isAllowedPath = (pathname: string) =>
  /^proofit\/(reports|documents)\/[a-zA-Z0-9._/-]+$/.test(pathname) &&
  !pathname.includes("..");

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["POST"])) return;
  if (!requireAuth(req, res)) return;
  if (!assertSameOrigin(req)) return json(res, 403, { error: "Origin check failed." });

  const body = await readJsonBody<{ pathnames?: string[] }>(req);
  const pathnames = Array.isArray(body.pathnames) ? body.pathnames.filter(isAllowedPath) : [];
  if (pathnames.length === 0) return json(res, 400, { error: "No valid blob paths supplied." });

  try {
    await del(pathnames);
    json(res, 200, { ok: true });
  } catch (error: any) {
    console.error("Blob delete failed", error);
    json(res, 500, { error: error?.message || "Unable to delete files." });
  }
}
