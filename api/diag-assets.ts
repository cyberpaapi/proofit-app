// TEMPORARY self-test of photo storage against the real store, through the app's real handlers. Preview branch only; never merge.
import { createHash, randomBytes } from "node:crypto";
import { del } from "@vercel/blob";
import { put as clientPut } from "@vercel/blob/client";
import { createSessionToken, SESSION_COOKIE } from "../server/auth.js";
import uploadHandler from "./blob/upload.js";
import urlHandler from "./blob/url.js";
import workspaceHandler from "./workspace.js";

const KEY_HASH = "df0ec6f295566829fccfaf1b2cb89f073a25f026556af02b2fa94f2e340ec407";
export const config = { maxDuration: 60 };
const describe = (error: any) => ({ name: error?.constructor?.name, message: String(error?.message || error).slice(0, 300) });
const attempt = async (fn: () => Promise<any>) => { const t = Date.now(); try { return { ok: true, ms: Date.now() - t, ...(await fn()) }; } catch (error) { return { ok: false, ms: Date.now() - t, error: describe(error) }; } };

export default async function handler(req: any, res: any) {
  const key = String(req.query?.key || "");
  if (createHash("sha256").update(key).digest("hex") !== KEY_HASH) { res.statusCode = 404; return res.end("Not found"); }
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(createSessionToken())}`;
  const call = async (h: any, method: string, body: any, headers: Record<string, string> = { "x-proofit-client": "3" }, query: any = {}) => {
    let status = 200; let payload = "";
    const r: any = { set statusCode(v: number) { status = v; }, get statusCode() { return status; }, setHeader() {}, end(t: string) { payload = t; } };
    await h({ method, headers: { cookie, host: req.headers.host, origin: `https://${req.headers.host}`, ...headers }, body, query, url: req.url }, r);
    let parsed: any = null; try { parsed = payload ? JSON.parse(payload) : null; } catch { parsed = payload; }
    return { status, body: parsed };
  };
  const out: Record<string, any> = {};
  const ids = Array.from({ length: 12 }, () => randomBytes(16).toString("hex"));
  const photos = ids.map(() => randomBytes(180 * 1024));
  const paths = ids.map((id) => `proofit/assets/${id}.jpg`);
  const reportPath = `proofit/reports/_diag-${ids[0].slice(0, 8)}/${Date.now()}-a.json`;
  try {
    out.tokens = await attempt(async () => { const r = await call(uploadHandler, "POST", { type: "proofit.asset-tokens", assets: ids.map((id) => ({ id, ext: "jpg", contentType: "image/jpeg" })) }); return { status: r.status, count: r.body?.tokens?.length, error: r.body?.error }; });
    const tokenResponse = await call(uploadHandler, "POST", { type: "proofit.asset-tokens", assets: ids.map((id) => ({ id, ext: "jpg", contentType: "image/jpeg" })) });
    const tokens: any[] = tokenResponse.body?.tokens || [];
    out.uploadPhotos = await attempt(async () => { await Promise.all(tokens.map((t, i) => clientPut(t.pathname, new Blob([photos[i]], { type: "image/jpeg" }), { access: "private", token: t.token, contentType: "image/jpeg" } as any))); return { uploaded: tokens.length }; });
    out.uploadSamePhotoAgain = await attempt(async () => { await clientPut(tokens[0].pathname, new Blob([photos[0]], { type: "image/jpeg" }), { access: "private", token: tokens[0].token, contentType: "image/jpeg" } as any); return {}; });
    out.wrongTypeRefused = await attempt(async () => { await clientPut(tokens[1].pathname, new Blob(["<html>"], { type: "text/html" }), { access: "private", token: tokens[1].token, contentType: "text/html" } as any); return {}; });
    out.badAssetNameRefused = await attempt(async () => { const r = await call(uploadHandler, "POST", { type: "proofit.asset-tokens", assets: [{ id: "../../workspace", ext: "json" }] }); return { status: r.status }; });
    out.links = await attempt(async () => { const r = await call(urlHandler, "POST", { pathnames: paths }); return { status: r.status, count: r.body?.urls ? Object.keys(r.body.urls).length : 0, error: r.body?.error }; });
    const linkResponse = await call(urlHandler, "POST", { pathnames: paths });
    out.downloadPhotos = await attempt(async () => {
      let identical = 0; let contentType = "";
      await Promise.all(paths.map(async (p, i) => { const r = await fetch(linkResponse.body.urls[p], { cache: "no-store" }); contentType = r.headers.get("content-type") || ""; const bytes = Buffer.from(await r.arrayBuffer()); if (r.ok && bytes.equals(photos[i])) identical += 1; }));
      return { identical, of: paths.length, contentType };
    });
    out.linksOldPageRefused = await attempt(async () => { const r = await call(urlHandler, "POST", { pathnames: paths.slice(0, 1) }, {}); return { status: r.status, code: r.body?.code }; });
    out.singleLinkStillWorks = await attempt(async () => { const r = await call(urlHandler, "GET", undefined, { "x-proofit-client": "3" }, { pathname: paths[0] }); const f = r.body?.url ? await fetch(r.body.url) : null; return { status: r.status, fetched: f?.status }; });
    // Report file upload: real token flow with and without the page version.
    out.reportTokenCurrentPage = await attempt(async () => { const r = await call(uploadHandler, "POST", { type: "blob.generate-client-token", payload: { pathname: reportPath, callbackUrl: `https://${req.headers.host}/api/blob/upload`, clientPayload: "3", multipart: false } }); if (r.body?.clientToken) await clientPut(reportPath, JSON.stringify({ hello: "world" }), { access: "private", token: r.body.clientToken, contentType: "application/json" } as any); return { status: r.status, gotToken: Boolean(r.body?.clientToken), error: r.body?.error }; });
    out.reportTokenOldPageRefused = await attempt(async () => { const r = await call(uploadHandler, "POST", { type: "blob.generate-client-token", payload: { pathname: reportPath.replace("-a.json", "-b.json"), callbackUrl: `https://${req.headers.host}/api/blob/upload`, clientPayload: null, multipart: false } }); return { status: r.status, error: r.body?.error }; });
    out.indexReadCurrentPage = await attempt(async () => { const r = await call(workspaceHandler, "GET", undefined); return { status: r.status, reports: r.body?.reports?.length, hasEtag: Boolean(r.body?.etag) }; });
    out.indexReadOldPageRefused = await attempt(async () => { const r = await call(workspaceHandler, "GET", undefined, {}); return { status: r.status, code: r.body?.code }; });
  } catch (error) {
    out.fatal = describe(error);
  } finally {
    out.cleanup = await attempt(async () => { await del([...paths, reportPath]); return {}; });
  }
  res.statusCode = 200; res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(out, null, 1));
}
