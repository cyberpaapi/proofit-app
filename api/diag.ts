// TEMPORARY self-test of the storage behaviour the save code relies on. Preview branch only; never merge.
import { createHash, randomBytes } from "node:crypto";
import { BlobPreconditionFailedError, del, get, head, put } from "@vercel/blob";
import { generateClientTokenFromReadWriteToken, put as clientPut } from "@vercel/blob/client";
import { canonicalEtag, readWorkspace, WORKSPACE_PATH } from "../server/workspace.js";

const KEY_HASH = "df0ec6f295566829fccfaf1b2cb89f073a25f026556af02b2fa94f2e340ec407";
const describe = (error: any) => ({ name: error?.constructor?.name, isPrecondition: error instanceof BlobPreconditionFailedError, message: String(error?.message || error).slice(0, 300) });
const attempt = async (fn: () => Promise<any>) => { try { return { ok: true, ...(await fn()) }; } catch (error) { return { ok: false, error: describe(error) }; } };

export default async function handler(req: any, res: any) {
  const key = String(req.query?.key || "");
  if (createHash("sha256").update(key).digest("hex") !== KEY_HASH) { res.statusCode = 404; return res.end("Not found"); }
  const id = randomBytes(6).toString("hex");
  const indexPath = `proofit/_diag/${id}/index.json`;
  const reportPath = `proofit/reports/_diag-${id}/${Date.now()}-a.json`;
  const reportPathMultipart = `proofit/reports/_diag-${id}/${Date.now()}-b.json`;
  const report: Record<string, any> = { node: process.version };
  const base = { access: "private" as const, contentType: "application/json", cacheControlMaxAge: 60 };
  try {
    report.put1 = await attempt(async () => { const r = await put(indexPath, JSON.stringify({ v: 1 }), { ...base, allowOverwrite: false }); return { etag: r.etag }; });
    report.get1 = await attempt(async () => { const r = await get(indexPath, { access: "private", useCache: false }); return { statusCode: r?.statusCode, etag: r?.blob.etag, headerEtag: r?.headers.get("etag"), contentEncoding: r?.headers.get("content-encoding"), cacheControl: r?.headers.get("cache-control"), vercelCache: r?.headers.get("x-vercel-cache"), body: r?.stream ? await new Response(r.stream as any).text() : null }; });
    report.head1 = await attempt(async () => { const r = await head(indexPath); return { etag: r.etag }; });
    report.putIfMatchGetEtag = await attempt(async () => { const r = await put(indexPath, JSON.stringify({ v: 2 }), { ...base, ifMatch: report.get1.etag }); return { etag: r.etag }; });
    report.head2 = await attempt(async () => { const r = await head(indexPath); return { etag: r.etag }; });
    report.putIfMatchHeadEtag = await attempt(async () => { const r = await put(indexPath, JSON.stringify({ v: 3 }), { ...base, ifMatch: report.head2.etag }); return { etag: r.etag }; });
    const lastPutEtag = report.putIfMatchHeadEtag.etag || report.putIfMatchGetEtag.etag || report.put1.etag;
    report.putIfMatchPutEtag = await attempt(async () => { const r = await put(indexPath, JSON.stringify({ v: 4 }), { ...base, ifMatch: lastPutEtag }); return { etag: r.etag, used: lastPutEtag }; });
    report.getAfterPut = await attempt(async () => { const r = await get(indexPath, { access: "private", useCache: false }); return { etag: r?.blob.etag, body: r?.stream ? await new Response(r.stream as any).text() : null }; });
    report.putIfMatchBogus = await attempt(async () => { const r = await put(indexPath, "{}", { ...base, ifMatch: '"bogus"' }); return { etag: r.etag }; });
    report.putNoOverwriteExisting = await attempt(async () => { const r = await put(indexPath, "{}", { ...base, allowOverwrite: false }); return { etag: r.etag }; });
    // What the real index looks like to the save code (no content returned, sizes and etags only).
    report.realIndex = await attempt(async () => { const snap = await readWorkspace(); const h = await head(WORKSPACE_PATH); return { readEtag: snap.etag, headEtag: h.etag, sizeBytes: h.size, reports: snap.reports.length, documents: snap.documents.length, brandingBytes: JSON.stringify(snap.branding).length, withRevision: snap.reports.filter((r: any) => typeof r?.revision === "number").length, updatedAt: snap.updatedAt }; });
    // Same shape as the real index: a large JSON file, read then conditionally rewritten.
    const bigPath = `proofit/_diag/${id}/big.json`;
    const bigBody = (n: number) => JSON.stringify({ n, filler: Array.from({ length: 60000 }, (_, i) => `entry-${i}-${n}`) });
    report.bigPut = await attempt(async () => { const r = await put(bigPath, bigBody(1), { ...base, allowOverwrite: false }); return { etag: r.etag, bytes: bigBody(1).length }; });
    report.bigGet = await attempt(async () => { const r = await get(bigPath, { access: "private", useCache: false }); if (r?.stream) await new Response(r.stream as any).text(); return { rawEtag: r?.blob.etag, canonical: canonicalEtag(r?.blob.etag), contentEncoding: r?.headers.get("content-encoding") }; });
    report.bigPutIfMatchRaw = await attempt(async () => { const r = await put(bigPath, bigBody(2), { ...base, ifMatch: report.bigGet.rawEtag }); return { etag: r.etag }; });
    report.bigGet2 = await attempt(async () => { const r = await get(bigPath, { access: "private", useCache: false }); if (r?.stream) await new Response(r.stream as any).text(); return { rawEtag: r?.blob.etag, canonical: canonicalEtag(r?.blob.etag) }; });
    report.bigPutIfMatchCanonical = await attempt(async () => { const r = await put(bigPath, bigBody(3), { ...base, ifMatch: report.bigGet2.canonical }); return { etag: r.etag }; });
    report.bigPutIfMatchStale = await attempt(async () => { const r = await put(bigPath, bigBody(4), { ...base, ifMatch: report.bigGet2.canonical }); return { etag: r.etag }; });
    report.bigCleanup = await attempt(async () => { await del([bigPath]); return {}; });
    report.realIndexAfterFix = await attempt(async () => { const snap = await readWorkspace(); const h = await head(WORKSPACE_PATH); return { readEtag: snap.etag, headEtag: h.etag, match: snap.etag === h.etag }; });
    // Browser-style upload with a client token, as the app does for report files.
    const tokenOptions = { allowedContentTypes: ["application/json"], maximumSizeInBytes: 200 * 1024 * 1024, addRandomSuffix: false, allowOverwrite: false, cacheControlMaxAge: 60, validUntil: Date.now() + 5 * 60 * 1000 };
    report.clientUpload = await attempt(async () => { const token = await generateClientTokenFromReadWriteToken({ ...tokenOptions, pathname: reportPath } as any); const r = await clientPut(reportPath, JSON.stringify({ hello: "world" }), { access: "private", token, contentType: "application/json" } as any); return { pathname: r.pathname }; });
    report.clientUploadMultipart = await attempt(async () => { const token = await generateClientTokenFromReadWriteToken({ ...tokenOptions, pathname: reportPathMultipart } as any); const r = await clientPut(reportPathMultipart, "x".repeat(6 * 1024 * 1024), { access: "private", token, contentType: "application/json", multipart: true } as any); return { pathname: r.pathname }; });
    report.getUploaded = await attempt(async () => { const r = await get(reportPath, { access: "private", useCache: false }); return { statusCode: r?.statusCode, body: r?.stream ? await new Response(r.stream as any).text() : null }; });
  } finally {
    report.cleanup = await attempt(async () => { await del([indexPath, reportPath, reportPathMultipart]); return {}; });
  }
  res.statusCode = 200; res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(report, null, 2));
}

export const config = { maxDuration: 60 };
