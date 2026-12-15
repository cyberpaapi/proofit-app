import { put } from "@vercel/blob";
import { requireAuth } from "../server/auth.js";
import { assertMethod, assertSameOrigin, json, readJsonBody } from "../server/http.js";

const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : undefined);
const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : undefined);

/**
 * Records a failed cloud save reported by a browser, so the cause can be looked up
 * afterwards (the failure itself usually never reaches the server). Small, signed-in only.
 */
export default async function handler(req: any, res: any) {
  if (!assertMethod(req, res, ["POST"])) return;
  if (!requireAuth(req, res)) return;
  if (!assertSameOrigin(req)) return json(res, 403, { error: "Origin check failed." });

  try {
    const body = await readJsonBody<Record<string, any>>(req);
    const now = new Date();
    const entry = {
      receivedAt: now.toISOString(),
      host: text(req.headers?.host, 120),
      at: text(body.at, 40),
      reportId: text(body.reportId, 160),
      stage: text(body.stage, 20),
      message: text(body.message, 500),
      sizeBytes: num(body.sizeBytes),
      uploadedPercent: num(body.uploadedPercent),
      elapsedMs: num(body.elapsedMs),
      attempt: num(body.attempt),
      device: text(body.device, 60),
      session: text(body.session, 40),
      clientVersion: num(body.clientVersion),
      online: typeof body.online === "boolean" ? body.online : undefined,
      network: body.network && typeof body.network === "object"
        ? { type: text(body.network.type, 20), downlinkMbps: num(body.network.downlinkMbps), rttMs: num(body.network.rttMs) }
        : undefined,
      userAgent: text(body.userAgent, 200),
      // Problems saving to the browser's own storage
      errorName: text(body.errorName, 80),
      storage: body.storage && typeof body.storage === "object"
        ? { usedMB: num(body.storage.usedMB), quotaMB: num(body.storage.quotaMB) }
        : undefined,
      localCopies: body.localCopies && typeof body.localCopies === "object"
        ? { total: num(body.localCopies.total), inCloud: num(body.localCopies.inCloud), unverified: num(body.localCopies.unverified), unsynced: num(body.localCopies.unsynced), localOnly: num(body.localCopies.localOnly) }
        : undefined,
      freed: num(body.freed),
      recovered: typeof body.recovered === "boolean" ? body.recovered : undefined,
      page: text(body.page, 80),
    };
    console.error("Client reported a failed cloud save", JSON.stringify(entry));
    const pathname = `proofit/_diag/errors/${now.toISOString().slice(0, 10)}/${now.getTime()}-${Math.random().toString(36).slice(2, 8)}.json`;
    await put(pathname, JSON.stringify(entry), { access: "private", contentType: "application/json", allowOverwrite: false });
    return json(res, 200, { ok: true });
  } catch (error: any) {
    console.error("Client log failed", error);
    return json(res, 500, { error: "Unable to record the report." });
  }
}
