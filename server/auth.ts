import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "proofit_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;
const base64UrlEncode = (value: string | Buffer) => Buffer.from(value).toString("base64url");
const safeEqual = (left: string, right: string) => {
  const a = Buffer.from(left); const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};
const getCookies = (req: any) => {
  const raw: string = typeof req.headers?.cookie === "string" ? req.headers.cookie : "";
  return raw.split(";").reduce<Record<string, string>>((cookies, part) => {
    const separator = part.indexOf("="); if (separator < 0) return cookies;
    const name = part.slice(0, separator).trim(); const value = part.slice(separator + 1).trim();
    if (name) cookies[name] = decodeURIComponent(value); return cookies;
  }, {});
};
export const isCloudConfigured = () => Boolean(process.env.APP_PASSWORD_HASH && process.env.SESSION_SECRET && (process.env.BLOB_READ_WRITE_TOKEN || (process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN)));
const signSessionPayload = (payload: string) => createHmac("sha256", process.env.SESSION_SECRET || "").update(payload).digest("base64url");
export const createSessionToken = () => {
  const payload = base64UrlEncode(JSON.stringify({ sub: "proofit-owner", exp: Date.now() + SESSION_MAX_AGE_SECONDS * 1000, nonce: randomBytes(12).toString("hex") }));
  return `${payload}.${signSessionPayload(payload)}`;
};
export const isAuthenticated = (req: any) => {
  if (!isCloudConfigured()) return false;
  const token = getCookies(req)[SESSION_COOKIE]; if (!token) return false;
  const [payload, signature] = token.split("."); if (!payload || !signature || !safeEqual(signature, signSessionPayload(payload))) return false;
  try { const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); return parsed?.sub === "proofit-owner" && Number(parsed?.exp) > Date.now(); } catch { return false; }
};
export const verifyPassword = (password: string) => {
  const [algorithm, salt, expected] = (process.env.APP_PASSWORD_HASH || "").split("$");
  if (algorithm !== "scrypt" || !salt || !expected) return false;
  return safeEqual(scryptSync(password, salt, 64).toString("hex"), expected);
};
export const sessionCookie = (token: string) => `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}`;
export const expiredSessionCookie = () => `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
export const requireAuth = (req: any, res: any) => {
  if (isAuthenticated(req)) return true;
  res.statusCode = 401; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.end(JSON.stringify({ error: "Authentication required." })); return false;
};
