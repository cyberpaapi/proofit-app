import { get, put } from "@vercel/blob";

export const WORKSPACE_PATH = "proofit/workspace.json";
export interface StoredWorkspace { version: 1; reports: any[]; documents: any[]; branding: Record<string, unknown>; updatedAt: string; }
export const emptyWorkspace = (): StoredWorkspace => ({ version: 1, reports: [], documents: [], branding: {}, updatedAt: new Date(0).toISOString() });
export const readWorkspace = async (): Promise<StoredWorkspace> => {
  const result = await get(WORKSPACE_PATH, { access: "private", useCache: false });
  if (!result || result.statusCode === 304 || !result.stream) return emptyWorkspace();
  const parsed = JSON.parse(await new Response(result.stream as ReadableStream).text());
  return { version: 1, reports: Array.isArray(parsed?.reports) ? parsed.reports : [], documents: Array.isArray(parsed?.documents) ? parsed.documents : [], branding: parsed?.branding && typeof parsed.branding === "object" ? parsed.branding : {}, updatedAt: typeof parsed?.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString() };
};
export const writeWorkspace = async (value: Partial<StoredWorkspace>) => {
  const normalized: StoredWorkspace = { version: 1, reports: Array.isArray(value.reports) ? value.reports : [], documents: Array.isArray(value.documents) ? value.documents : [], branding: value.branding && typeof value.branding === "object" ? value.branding : {}, updatedAt: new Date().toISOString() };
  await put(WORKSPACE_PATH, JSON.stringify(normalized), { access: "private", allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 60 });
  return normalized;
};
