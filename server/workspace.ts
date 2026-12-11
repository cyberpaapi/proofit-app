import { BlobPreconditionFailedError, get, put } from "@vercel/blob";

export const WORKSPACE_PATH = "proofit/workspace.json";
export interface StoredWorkspace { version: 1; reports: any[]; documents: any[]; branding: Record<string, unknown>; updatedAt: string; }
/** `etag` identifies the exact copy that was read; a write must present it so two computers can never silently overwrite each other's index. */
export interface WorkspaceSnapshot extends StoredWorkspace { etag: string; }
export class WorkspaceChangedError extends Error {
  constructor() { super("The workspace was changed by another computer. Retrying with the latest copy."); }
}
export const emptyWorkspace = (): StoredWorkspace => ({ version: 1, reports: [], documents: [], branding: {}, updatedAt: new Date(0).toISOString() });
const normalize = (value: Partial<StoredWorkspace> | null | undefined, updatedAt: string): StoredWorkspace => ({
  version: 1,
  reports: Array.isArray(value?.reports) ? value!.reports : [],
  documents: Array.isArray(value?.documents) ? value!.documents : [],
  branding: value?.branding && typeof value.branding === "object" ? value.branding : {},
  updatedAt,
});
export const readWorkspace = async (): Promise<WorkspaceSnapshot> => {
  const result = await get(WORKSPACE_PATH, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return { ...emptyWorkspace(), etag: "" };
  const parsed = JSON.parse(await new Response(result.stream as ReadableStream).text());
  return { ...normalize(parsed, typeof parsed?.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString()), etag: result.blob.etag || "" };
};
/**
 * Compare-and-swap write. `baseEtag` must be the etag returned by the read this
 * write is based on ("" only when the workspace file does not exist yet).
 */
export const writeWorkspace = async (value: Partial<StoredWorkspace>, baseEtag: string): Promise<WorkspaceSnapshot> => {
  const normalized = normalize(value, new Date().toISOString());
  try {
    const written = await put(WORKSPACE_PATH, JSON.stringify(normalized), {
      access: "private",
      contentType: "application/json",
      cacheControlMaxAge: 60,
      ...(baseEtag ? { ifMatch: baseEtag } : { allowOverwrite: false }),
    });
    return { ...normalized, etag: written.etag || "" };
  } catch (error: any) {
    if (error instanceof BlobPreconditionFailedError) throw new WorkspaceChangedError();
    // Creating the file for the first time while another computer just created it.
    if (!baseEtag && /already exists/i.test(String(error?.message || ""))) throw new WorkspaceChangedError();
    throw error;
  }
};
