import { requireAuth } from "../server/auth.js";
import { assertClientVersion, assertMethod, assertSameOrigin, json, readJsonBody } from "../server/http.js";
import { readWorkspace, writeWorkspace, WorkspaceChangedError, type StoredWorkspace } from "../server/workspace.js";

/** Browser tabs still running the pre-versioning code must not write: they would wipe revision history. */
const MIN_CLIENT_VERSION = 3;

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["GET", "PUT"])) return;
  if (!requireAuth(req, res)) return;
  if (!assertClientVersion(req, res)) return;

  try {
    if (req.method === "GET") {
      return json(res, 200, await readWorkspace());
    }

    if (!assertSameOrigin(req)) return json(res, 403, { error: "Origin check failed." });
    const body = await readJsonBody<Partial<StoredWorkspace> & { baseEtag?: unknown; clientVersion?: unknown }>(req);
    if (!(Number(body.clientVersion) >= MIN_CLIENT_VERSION) || typeof body.baseEtag !== "string") {
      return json(res, 409, { code: "reload", error: "ProofIT was updated. Reload this page to keep saving to the cloud." });
    }
    return json(res, 200, await writeWorkspace(body, body.baseEtag));
  } catch (error: any) {
    if (error instanceof WorkspaceChangedError) return json(res, 412, { code: "stale", error: error.message });
    console.error("Workspace request failed", error);
    return json(res, 500, { error: error?.message || "Workspace request failed." });
  }
}
