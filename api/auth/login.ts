import {
  createSessionToken,
  isCloudConfigured,
  sessionCookie,
  verifyPassword,
} from "../../server/auth.js";
import { assertMethod, assertSameOrigin, json, readJsonBody } from "../../server/http.js";

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["POST"])) return;
  if (!assertSameOrigin(req)) return json(res, 403, { error: "Origin check failed." });
  if (!isCloudConfigured()) return json(res, 503, { error: "Cloud workspace is not configured." });

  const body = await readJsonBody<{ password?: string }>(req);
  if (!body.password || !verifyPassword(body.password)) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    return json(res, 401, { error: "Incorrect password." });
  }

  res.setHeader("Set-Cookie", sessionCookie(createSessionToken()));
  json(res, 200, { ok: true });
}
