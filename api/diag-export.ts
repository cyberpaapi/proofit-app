// TEMPORARY: lets the workspace owner pull one report out of storage to rebuild its PDF. Preview branch only; never merge.
import { createHash } from "node:crypto";
import { get } from "@vercel/blob";
import { readWorkspace } from "../server/workspace.js";

const KEY_HASH = "df0ec6f295566829fccfaf1b2cb89f073a25f026556af02b2fa94f2e340ec407";
export const config = { maxDuration: 60 };
const readText = async (pathname: string) => { const r = await get(pathname, { access: "private", useCache: false }); if (!r || r.statusCode !== 200 || !r.stream) return null; return await new Response(r.stream as any).text(); };
const readBytes = async (pathname: string) => { const r = await get(pathname, { access: "private", useCache: false }); if (!r || r.statusCode !== 200 || !r.stream) return null; return Buffer.from(await new Response(r.stream as any).arrayBuffer()); };

export default async function handler(req: any, res: any) {
  const q = req.query || {};
  if (createHash("sha256").update(String(q.key || "")).digest("hex") !== KEY_HASH) { res.statusCode = 404; return res.end("Not found"); }
  const send = (body: any) => { res.statusCode = 200; res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store"); res.end(JSON.stringify(body)); };
  try {
    const ws = await readWorkspace();
    if (q.list) {
      const rows = [...ws.reports].sort((a: any, b: any) => String(b.updatedAt || b.uploadDate || "").localeCompare(String(a.updatedAt || a.uploadDate || ""))).slice(0, Number(q.list) || 15)
        .map((r: any) => ({ id: r.id, name: r.name, address: r.address, updatedAt: r.updatedAt, revision: r.revision, updatedBy: r.updatedBy, status: r.status, versions: (r.versions || []).map((v: any) => ({ rev: v.revision, at: v.savedAt, by: v.by, notMerged: !!v.conflict, path: v.path })) }));
      return send({ rows });
    }
    if (q.part === "branding") return send({ branding: ws.branding });
    if (q.part === "file") { const text = await readText(String(q.path)); return send({ path: q.path, text }); }
    if (q.part === "assets") {
      const ids = String(q.ids || "").split(",").filter(Boolean);
      const out: any[] = []; let total = 0;
      for (const name of ids) {
        if (!/^[0-9a-f]{32}\.(jpg|png|webp|gif)$/.test(name)) continue;
        const bytes = await readBytes(`proofit/assets/${name}`);
        if (!bytes) { out.push({ name, missing: true }); continue; }
        if (total + bytes.length > 2_900_000 && out.length > 0) break;
        total += bytes.length; out.push({ name, b64: bytes.toString("base64") });
      }
      return send({ assets: out });
    }
    send({ error: "unknown request" });
  } catch (error: any) { send({ error: String(error?.message || error).slice(0, 300) }); }
}
