// TEMPORARY read-only inventory of the report store (metadata only, no report content). Preview branch only; never merge.
import { createHash } from "node:crypto";
import { get, list } from "@vercel/blob";
import { readWorkspace } from "../server/workspace.js";

const KEY_HASH = "df0ec6f295566829fccfaf1b2cb89f073a25f026556af02b2fa94f2e340ec407";
export const config = { maxDuration: 60 };

export default async function handler(req: any, res: any) {
  const key = String(req.query?.key || "");
  if (createHash("sha256").update(key).digest("hex") !== KEY_HASH) { res.statusCode = 404; return res.end("Not found"); }
  const out: Record<string, any> = { now: new Date().toISOString() };
  try {
    const blobs: { pathname: string; size: number; uploadedAt: Date }[] = [];
    let cursor: string | undefined;
    do {
      const page: any = await list({ prefix: "proofit/", limit: 1000, cursor });
      for (const b of page.blobs) blobs.push({ pathname: b.pathname, size: b.size, uploadedAt: new Date(b.uploadedAt) });
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);

    const ws = await readWorkspace();
    const referenced = new Map<string, string>();
    for (const r of ws.reports) {
      if (typeof r?.cloudPath === "string") referenced.set(r.cloudPath, "current");
      for (const v of Array.isArray(r?.versions) ? r.versions : []) if (typeof v?.path === "string" && !referenced.has(v.path)) referenced.set(v.path, v.conflict ? "not-merged" : "version");
    }
    for (const d of ws.documents) if (typeof d?.pathname === "string") referenced.set(d.pathname, "document");

    const iso = (d: Date) => d.toISOString();
    const mb = (n: number) => Math.round((n / 1048576) * 10) / 10;
    const legacy = blobs.filter((b) => /^proofit\/reports\/[^/]+\.json$/.test(b.pathname));
    const versioned = blobs.filter((b) => /^proofit\/reports\/[^/]+\/[^/]+\.json$/.test(b.pathname));
    const docs = blobs.filter((b) => b.pathname.startsWith("proofit/documents/"));
    const others = blobs.filter((b) => !legacy.includes(b) && !versioned.includes(b) && !docs.includes(b) && !b.pathname.startsWith("proofit/_diag/errors/"));
    const since = new Date("2026-12-09T00:00:00Z");
    const recent = (arr: typeof blobs) => arr.filter((b) => b.uploadedAt >= since).sort((a, b) => +b.uploadedAt - +a.uploadedAt);
    const short = (p: string) => p.replace("proofit/reports/", "");

    out.totals = { files: blobs.length, totalMB: mb(blobs.reduce((s, b) => s + b.size, 0)), legacyReportFiles: legacy.length, legacyMB: mb(legacy.reduce((s, b) => s + b.size, 0)), versionedReportFiles: versioned.length, versionedMB: mb(versioned.reduce((s, b) => s + b.size, 0)), documentFiles: docs.length, documentsMB: mb(docs.reduce((s, b) => s + b.size, 0)), otherFiles: others.map((b) => ({ p: b.pathname, mb: mb(b.size), at: iso(b.uploadedAt) })) };
    out.largestReportFilesMB = [...legacy, ...versioned].sort((a, b) => b.size - a.size).slice(0, 8).map((b) => ({ p: short(b.pathname), mb: mb(b.size), at: iso(b.uploadedAt) }));
    out.legacyWritesSinceDec9 = recent(legacy).slice(0, 40).map((b) => ({ p: short(b.pathname), mb: mb(b.size), at: iso(b.uploadedAt), ref: referenced.get(b.pathname) || "UNREFERENCED" }));
    out.versionedWritesSinceDec9 = recent(versioned).slice(0, 60).map((b) => ({ p: short(b.pathname), mb: mb(b.size), at: iso(b.uploadedAt), ref: referenced.get(b.pathname) || "ORPHAN" }));
    out.orphans = { count: versioned.filter((b) => !referenced.has(b.pathname)).length, mb: mb(versioned.filter((b) => !referenced.has(b.pathname)).reduce((s, b) => s + b.size, 0)) };
    out.index = {
      updatedAt: ws.updatedAt, reports: ws.reports.length,
      missingFiles: ws.reports.filter((r: any) => typeof r?.cloudPath === "string" && !blobs.some((b) => b.pathname === r.cloudPath)).map((r: any) => ({ id: r.id, path: short(r.cloudPath) })),
      noCloudPath: ws.reports.filter((r: any) => typeof r?.cloudPath !== "string").length,
      withRevision: ws.reports.filter((r: any) => typeof r?.revision === "number").map((r: any) => ({ id: r.id, revision: r.revision, updatedAt: r.updatedAt, updatedBy: r.updatedBy, path: short(String(r.cloudPath)), versions: (r.versions || []).map((v: any) => ({ rev: v.revision, at: v.savedAt, by: v.by, mb: v.size ? mb(v.size) : null, notMerged: !!v.conflict, exists: blobs.some((b) => b.pathname === v.path) })) })),
      recentlyUpdatedEntries: [...ws.reports].filter((r: any) => typeof r?.updatedAt === "string").sort((a: any, b: any) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 15).map((r: any) => ({ id: r.id, updatedAt: r.updatedAt, uploadDate: r.uploadDate, status: r.status, layout: typeof r?.revision === "number" ? "new" : "old", path: short(String(r.cloudPath)) })),
    };
    // Failed-save records written by browsers (newest first).
    const errorBlobs = blobs.filter((b) => b.pathname.startsWith("proofit/_diag/errors/")).sort((a, b) => +b.uploadedAt - +a.uploadedAt);
    out.failureRecords = { count: errorBlobs.length, latest: [] as any[] };
    for (const b of errorBlobs.slice(0, 40)) {
      try { const r = await get(b.pathname, { access: "private", useCache: false }); if (r?.stream) out.failureRecords.latest.push(JSON.parse(await new Response(r.stream as any).text())); } catch { /* skip */ }
    }
  } catch (error: any) {
    out.error = String(error?.message || error).slice(0, 400);
  }
  res.statusCode = 200; res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(out));
}
