import { requireAuth } from "../server/auth.js";
import { assertMethod, assertSameOrigin, json, readJsonBody } from "../server/http.js";
import { readWorkspace, writeWorkspace, type StoredWorkspace } from "../server/workspace.js";

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["GET", "PUT"])) return;
  if (!requireAuth(req, res)) return;

  try {
    if (req.method === "GET") {
      return json(res, 200, await readWorkspace());
    }

    if (!assertSameOrigin(req)) return json(res, 403, { error: "Origin check failed." });
    const body = await readJsonBody<Partial<StoredWorkspace>>(req);
    return json(res, 200, await writeWorkspace(body));
  } catch (error: any) {
    console.error("Workspace request failed", error);
    return json(res, 500, { error: error?.message || "Workspace request failed." });
  }
}
