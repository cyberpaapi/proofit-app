export const json = (res: any, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
};

export const readJsonBody = async <T = any>(req: any): Promise<T> => {
  if (req.body && typeof req.body === "object") return req.body as T;
  if (typeof req.body === "string") return JSON.parse(req.body) as T;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString("utf8");
  return (raw ? JSON.parse(raw) : {}) as T;
};

export const assertMethod = (req: any, res: any, allowed: string[]) => {
  if (allowed.includes(req.method || "")) return true;
  res.setHeader("Allow", allowed.join(", "));
  json(res, 405, { error: "Method not allowed." });
  return false;
};

/**
 * Tabs announce which version of the page they run. A tab still running older
 * code would misread reports whose photos are stored separately, so it is told
 * to reload instead of being served.
 */
export const MIN_CLIENT_VERSION = 3;
export const RELOAD_MESSAGE = "ProofIT was updated. Reload this page to keep saving to the cloud.";
export const assertClientVersion = (req: any, res: any) => {
  if (Number(req.headers?.["x-proofit-client"]) >= MIN_CLIENT_VERSION) return true;
  json(res, 409, { code: "reload", error: RELOAD_MESSAGE });
  return false;
};

export const assertSameOrigin = (req: any) => {
  const origin = req.headers?.origin;
  const host = req.headers?.host;
  if (!origin || !host) return true;
  try { return new URL(origin).host === host; } catch { return false; }
};
