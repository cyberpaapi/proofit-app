import { expiredSessionCookie } from "../../server/auth.js";
import { assertMethod, assertSameOrigin, json } from "../../server/http.js";

export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["POST"])) return;
  if (!assertSameOrigin(req)) return json(res, 403, { error: "Origin check failed." });
  res.setHeader("Set-Cookie", expiredSessionCookie());
  json(res, 200, { ok: true });
}
