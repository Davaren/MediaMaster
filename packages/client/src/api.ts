import type {
  AlbumSummary,
  CollectionSummary,
  EditDocument,
  ExportMode,
  HealthResponse,
  ItemDetail,
  ItemSummary,
  LocationSummary,
  OauthProviderPublic,
  ProfileSummary,
  QueryFilter,
  QueryResult,
  RecentlyDeletedItem,
  SessionResponse,
  SessionRestoreState,
  SmartAlbumSummary,
  TaskProgress,
  UploadBatch,
  UploadFileProgress,
} from "@mediamaster/shared/browser";

const CLIENT_KIND = "browser";

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("X-Client-Kind", CLIENT_KIND);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const res = await fetch(path, { ...init, headers, credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data as { error?: { message?: string } })?.error?.message || res.statusText;
    throw new Error(msg);
  }
  return data as T;
}

export const clientApi = {
  health: () => api<HealthResponse>("/api/health"),
  session: () => api<SessionResponse>("/api/session"),
  providers: () => api<{ providers: OauthProviderPublic[] }>("/api/auth/providers"),
  startAuth: (provider: string) =>
    api<{ authorizeUrl: string }>("/api/auth/start", {
      method: "POST",
      body: JSON.stringify({ provider }),
    }),
  signOut: () => api<{ ok: boolean }>("/api/auth/sign-out", { method: "POST", body: "{}" }),
  profiles: () => api<{ profiles: ProfileSummary[] }>("/api/profiles"),
  createProfile: (name: string) =>
    api<{ profile: ProfileSummary }>("/api/profiles", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  switchProfile: (profileId: string) =>
    api<SessionResponse>("/api/session/profile", {
      method: "POST",
      body: JSON.stringify({ profileId }),
    }),
  patchProfile: (id: string, patch: Record<string, unknown>) =>
    api<{ profile: ProfileSummary }>(`/api/profiles/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteProfile: (id: string) =>
    api<{ ok: boolean }>(`/api/profiles/${id}`, { method: "DELETE", body: "{}" }),
  deploymentSettings: () => api<Record<string, unknown>>("/api/deployment/settings"),
  saveDeployment: (body: Record<string, unknown>) =>
    api<{ ok: boolean }>("/api/deployment/settings", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  saveProvider: (body: Record<string, unknown>) =>
    api<{ providers: OauthProviderPublic[] }>("/api/deployment/providers", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  locations: () => api<{ locations: LocationSummary[] }>("/api/locations"),
  addLocation: (folderPath: string, label?: string) =>
    api<{ locationId: string; catalogId: string; reused: boolean; task: TaskProgress | null }>(
      "/api/locations",
      { method: "POST", body: JSON.stringify({ path: folderPath, label }) },
    ),
  rescan: (locationId: string) =>
    api<{ task: TaskProgress }>(`/api/locations/${locationId}/rescan`, {
      method: "POST",
      body: "{}",
    }),
  removeLocation: (locationId: string, mode: "detach" | "keep-caches" | "purge") =>
    api<{ ok: boolean }>(`/api/locations/${locationId}`, {
      method: "DELETE",
      body: JSON.stringify({ mode }),
    }),
  relink: (locationId: string, newPath: string) =>
    api<{ sample: string[] }>("/api/locations/relink", {
      method: "POST",
      body: JSON.stringify({ locationId, newPath }),
    }),
  pauseIndexing: () => api("/api/indexing/pause", { method: "POST", body: "{}" }),
  resumeIndexing: () => api("/api/indexing/resume", { method: "POST", body: "{}" }),
  query: (filter: QueryFilter) =>
    api<QueryResult>("/api/query", { method: "POST", body: JSON.stringify({ filter }) }),
  item: (id: string) => api<ItemSummary>(`/api/items/${id}`),
  itemDetail: (id: string) => api<ItemDetail>(`/api/items/${id}/detail`),
  patchItem: (id: string, patch: Record<string, unknown>) =>
    api<{ ok: boolean }>(`/api/items/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  batchItems: (fileIds: string[], patch: Record<string, unknown>) =>
    api<{ ok: boolean }>("/api/items/batch", {
      method: "POST",
      body: JSON.stringify({ fileIds, patch }),
    }),
  trash: (ids: string[]) =>
    api<{ deleted: RecentlyDeletedItem[] }>("/api/items", {
      method: "DELETE",
      body: JSON.stringify({ ids }),
    }),
  recentlyDeleted: () => api<{ items: RecentlyDeletedItem[] }>("/api/recently-deleted"),
  restoreDeleted: (id: string) =>
    api<{ ok: boolean }>(`/api/recently-deleted/${id}/restore`, {
      method: "POST",
      body: "{}",
    }),
  permanentDelete: (id: string) =>
    api<{ ok: boolean }>(`/api/recently-deleted/${id}`, {
      method: "DELETE",
      body: "{}",
    }),
  mediaUrl: (id: string, variant: "thumb" | "preview" | "original" | "edited" = "thumb") =>
    `/api/media/${id}?variant=${variant}`,
  getEdit: (id: string) =>
    api<{ document: EditDocument; revision: number; hasEdits: boolean }>(`/api/items/${id}/edit`),
  saveEdit: (id: string, document: EditDocument) =>
    api<{ revision: number; hasEdits: boolean }>(`/api/items/${id}/edit`, {
      method: "PUT",
      body: JSON.stringify({ document }),
    }),
  revertEdit: (id: string) =>
    api<{ ok: boolean }>(`/api/items/${id}/edit/revert`, { method: "POST", body: "{}" }),
  exportEdit: (id: string, body: { catalogId: string; mode: ExportMode }) =>
    api<{ path: string; mode: ExportMode }>(`/api/items/${id}/export`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  rotateItem: (id: string, body: { catalogId: string; degrees: 90 | 180 | 270 }) =>
    api<{ ok: boolean }>(`/api/items/${id}/rotate`, { method: "POST", body: JSON.stringify(body) }),
  straightenItem: (id: string, body: { catalogId: string; degrees: number }) =>
    api<{ ok: boolean }>(`/api/items/${id}/straighten`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  repairItem: (id: string, body: { catalogId: string }) =>
    api<{ ok: boolean; message?: string }>(`/api/items/${id}/repair`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  scanDuplicates: (locationId: string) =>
    api<{
      groups: Array<{ id: string; kind: string; fileIds: string[]; keeperId: string | null }>;
    }>("/api/duplicates/scan", {
      method: "POST",
      body: JSON.stringify({ locationId }),
    }),
  organizePlan: (locationId: string, mode: string) =>
    api<{ plan: { items: Array<{ fromRelative: string; toRelative: string }>; mode: string } }>(
      "/api/organize/plan",
      { method: "POST", body: JSON.stringify({ locationId, mode }) },
    ),
  organizeApply: (locationId: string, plan: unknown) =>
    api<{ moved: number; errors: string[] }>("/api/organize/apply", {
      method: "POST",
      body: JSON.stringify({ locationId, plan }),
    }),
  exportLibrary: (locationId: string, outDir?: string, fileIds?: string[]) =>
    api<{ outDir: string; fileCount: number; deduped: number; indexPath: string }>(
      "/api/export/library",
      { method: "POST", body: JSON.stringify({ locationId, outDir, fileIds }) },
    ),
  cancelTask: (taskId: string) =>
    api<{ cancelled: boolean }>(`/api/tasks/${taskId}/cancel`, {
      method: "POST",
      body: "{}",
    }),
  startAiFixture: (durationMs = 20_000) =>
    api<{ task: TaskProgress }>("/api/ai/fixture", {
      method: "POST",
      body: JSON.stringify({ durationMs }),
    }),
  setPriority: (ids: string[]) =>
    api("/api/priority", { method: "POST", body: JSON.stringify({ ids }) }),
  albums: () => api<{ albums: AlbumSummary[] }>("/api/albums"),
  createAlbum: (name: string) =>
    api<{ album: AlbumSummary }>("/api/albums", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  patchAlbum: (id: string, body: Record<string, unknown>) =>
    api<{ ok: boolean }>(`/api/albums/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  deleteAlbum: (id: string) =>
    api<{ ok: boolean }>(`/api/albums/${id}`, { method: "DELETE", body: "{}" }),
  collections: () => api<{ collections: CollectionSummary[] }>("/api/collections"),
  createCollection: (name: string) =>
    api<{ collection: CollectionSummary }>("/api/collections", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  smartAlbums: () => api<{ smartAlbums: SmartAlbumSummary[] }>("/api/smart-albums"),
  createSmartAlbum: (name: string, filter: QueryFilter) =>
    api<{ smartAlbum: SmartAlbumSummary }>("/api/smart-albums", {
      method: "POST",
      body: JSON.stringify({ name, filter }),
    }),
  deleteSmartAlbum: (id: string) =>
    api<{ ok: boolean }>(`/api/smart-albums/${id}`, { method: "DELETE", body: "{}" }),
  parseSearch: (q: string) =>
    api<{ filter: QueryFilter; presets: Array<{ id: string; label: string; filter: QueryFilter }> }>(
      "/api/search/parse",
      { method: "POST", body: JSON.stringify({ q }) },
    ),
  searchPresets: () =>
    api<{ presets: Array<{ id: string; label: string; filter: QueryFilter }> }>(
      "/api/search/presets",
    ),
  tagSuggest: (prefix = "") =>
    api<{ tags: string[] }>(`/api/tags/suggest?prefix=${encodeURIComponent(prefix)}`),
  getRestore: () => api<SessionRestoreState>("/api/session/restore"),
  saveRestore: (body: {
    browseTarget?: string;
    filter?: QueryFilter;
    viewMode?: string;
  }) => api<{ ok: boolean }>("/api/session/restore", { method: "POST", body: JSON.stringify(body) }),
  startUpload: (body: {
    locationId: string;
    albumId?: string | null;
    duplicatePolicy?: "skip" | "keep-both";
    files: Array<{ name: string; relativePath: string }>;
  }) => api<{ upload: UploadBatch }>("/api/uploads", { method: "POST", body: JSON.stringify(body) }),
  uploadFile: (
    uploadId: string,
    payload: { index: number; relativePath: string; contentBase64: string },
  ) =>
    api<{ file: UploadFileProgress }>(`/api/uploads/${uploadId}/files`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  cancelUpload: (uploadId: string) =>
    api<{ cancelled: boolean }>(`/api/uploads/${uploadId}/cancel`, {
      method: "POST",
      body: "{}",
    }),
  finishUpload: (uploadId: string) =>
    api<{ upload: UploadBatch }>(`/api/uploads/${uploadId}/finish`, {
      method: "POST",
      body: "{}",
    }),
};
