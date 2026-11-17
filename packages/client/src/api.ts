import type {
  AlbumSummary,
  AssistantChatContext,
  AssistantChatResponse,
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

export class ApiClientError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.code = code;
  }
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("X-Client-Kind", CLIENT_KIND);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const res = await fetch(path, { ...init, headers, credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } })?.error;
    const msg = err?.message || res.statusText;
    throw new ApiClientError(err?.code || "invalid", msg);
  }
  return data as T;
}

export const clientApi = {
  health: () => api<HealthResponse>("/api/health"),
  session: () => api<SessionResponse>("/api/session"),
  providers: () => api<{ providers: OauthProviderPublic[] }>("/api/auth/providers"),
  startAuth: (provider: string, returnTo?: string) =>
    api<{ authorizeUrl: string }>("/api/auth/start", {
      method: "POST",
      body: JSON.stringify({ provider, returnTo }),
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
  deploymentSettings: () =>
    api<{
      authRequired: boolean;
      bindAddress: string;
      anonymousLocalOnly: boolean;
      sharedSecretConfigured: boolean;
      automationProfileId: string | null;
      providers: OauthProviderPublic[];
      allowList: { id: string; value: string }[];
    }>("/api/deployment/settings"),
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
  addAllowList: (value: string) =>
    api<{ ok: boolean; allowList: { id: string; value: string }[] }>("/api/deployment/allow-list", {
      method: "POST",
      body: JSON.stringify({ value }),
    }),
  removeAllowList: (id: string) =>
    api<{ ok: boolean; allowList: { id: string; value: string }[] }>(
      `/api/deployment/allow-list/${encodeURIComponent(id)}`,
      { method: "DELETE", body: "{}" },
    ),
  knownPasswords: () =>
    api<{ passwords: { id: string; masked: string }[] }>("/api/known-passwords"),
  addKnownPassword: (password: string) =>
    api<{ added: boolean; passwords: { id: string; masked: string }[] }>("/api/known-passwords", {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  removeKnownPassword: (id: string) =>
    api<{ passwords: { id: string; masked: string }[] }>(`/api/known-passwords/${encodeURIComponent(id)}`, {
      method: "DELETE",
      body: "{}",
    }),
  locations: () => api<{ locations: LocationSummary[] }>("/api/locations"),
  addLocation: (folderPath: string, label?: string) =>
    api<{
      locationId: string;
      catalogId: string;
      reused: boolean;
      alreadyMounted?: boolean;
      kind?: string;
      locked?: boolean;
      nested?: string[];
      task: TaskProgress | null;
    }>(
      "/api/locations",
      { method: "POST", body: JSON.stringify({ path: folderPath, label }) },
    ),
  rescan: (locationId: string) =>
    api<{ task: TaskProgress; nested?: string[] }>(`/api/locations/${locationId}/rescan`, {
      method: "POST",
      body: "{}",
    }),
  removeLocation: (locationId: string, mode: "detach" | "keep-caches" | "purge") =>
    api<{ ok: boolean }>(`/api/locations/${locationId}`, {
      method: "DELETE",
      body: JSON.stringify({ mode }),
    }),
  renameLocation: (locationId: string, label: string) =>
    api<{ ok: boolean; locationId: string; label: string }>(`/api/locations/${locationId}`, {
      method: "PATCH",
      body: JSON.stringify({ label }),
    }),
  relink: (locationId: string, newPath: string) =>
    api<{ sample: string[] }>("/api/locations/relink", {
      method: "POST",
      body: JSON.stringify({ locationId, newPath }),
    }),
  pauseIndexing: () => api("/api/indexing/pause", { method: "POST", body: "{}" }),
  resumeIndexing: () => api("/api/indexing/resume", { method: "POST", body: "{}" }),
  query: (filter: QueryFilter, opts?: { knownRevision?: number }) =>
    api<QueryResult>("/api/query", {
      method: "POST",
      body: JSON.stringify({
        filter,
        ...(opts?.knownRevision != null ? { knownRevision: opts.knownRevision } : {}),
      }),
    }),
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
  mediaDownloadUrl: (id: string, variant: "original" | "edited" = "original") =>
    `/api/media/${id}?variant=${variant}&download=1`,
  downloadMedia: (id: string, fileName: string, variant: "original" | "edited" = "original") => {
    const a = document.createElement("a");
    a.href = clientApi.mediaDownloadUrl(id, variant);
    a.download = fileName || "download";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  },
  getEdit: (id: string) =>
    api<{ document: EditDocument; revision: number; hasEdits: boolean }>(`/api/items/${id}/edit`),
  saveEdit: (id: string, document: EditDocument) =>
    api<{ revision: number; hasEdits: boolean }>(`/api/items/${id}/edit`, {
      method: "PUT",
      body: JSON.stringify({ document }),
    }),
  revertEdit: (id: string) =>
    api<{ ok: boolean }>(`/api/items/${id}/edit/revert`, { method: "POST", body: "{}" }),
  exportEdit: (
    id: string,
    body: {
      catalogId: string;
      mode: ExportMode;
      format?: "jpeg" | "png" | "webp";
      quality?: number;
    },
  ) =>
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
  analyze: (body: Record<string, unknown> = {}) =>
    api<{ task: TaskProgress }>("/api/ai/analyze", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** Scan specific photos/videos. Audio and other kinds are ignored. One job per catalog. */
  analyzeFiles: (files: Array<{ id: string; catalogId: string; kind: string }>) => {
    const byCatalog = new Map<string, string[]>();
    for (const file of files) {
      if (
        (file.kind !== "photo" && file.kind !== "video") ||
        !file.id ||
        !file.catalogId
      ) {
        continue;
      }
      const ids = byCatalog.get(file.catalogId) ?? [];
      ids.push(file.id);
      byCatalog.set(file.catalogId, ids);
    }
    return Promise.all(
      [...byCatalog].map(([catalogId, fileIds]) =>
        clientApi.analyze({
          catalogId,
          fileIds,
          force: true,
          // Targeted scans must not recluster the whole library (that looks hung).
          skipCluster: true,
          // Captions write only when a vision provider is configured (AI skips otherwise).
          steps: { faces: true, embeddings: true, tags: true, captions: true },
        }),
      ),
    );
  },
  clusterFaces: (body: Record<string, unknown> = {}) =>
    api<{ task: TaskProgress }>("/api/ai/cluster", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  autoAssignFaces: (body: { previewOnly?: boolean; likenessPreset?: string } = {}) =>
    api<{ task: TaskProgress }>("/api/ai/auto-assign", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  assistantChat: (
    message: string,
    selectedIds: string[] = [],
    context?: AssistantChatContext,
  ) =>
    api<AssistantChatResponse>("/api/assistant/chat", {
      method: "POST",
      body: JSON.stringify({ message, selectedIds, context }),
    }),
  assistantConfirm: (id: string, opts?: { locationId?: string }) =>
    api<{ ok: boolean; label?: string; message?: string; taskId?: string; moved?: number; groups?: number }>(
      "/api/assistant/confirm",
      {
        method: "POST",
        body: JSON.stringify({ id, locationId: opts?.locationId }),
      },
    ),
  generateMedia: (body: Record<string, unknown>) =>
    api<{ task: TaskProgress }>("/api/ai/generate", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  saveGenerated: (body: { url: string; prompt: string; locationId?: string; fileName?: string }) =>
    api<{
      ok: boolean;
      fileId?: string;
      uploadId?: string;
      locationId?: string;
      relativePath?: string;
    }>("/api/ai/generate/save", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  tasks: () => api<{ tasks: TaskProgress[] }>("/api/tasks"),
  people: () =>
    api<{
      people: Array<{
        id: string;
        name: string;
        photoCount: number;
        thumbnailFaceId?: string | null;
        hasAvatar?: boolean;
      }>;
    }>("/api/people"),
  createPerson: (name: string) =>
    api<{ person: { id: string; name: string } }>("/api/people", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  patchPerson: (id: string, body: Record<string, unknown>) =>
    api<{ ok: boolean }>("/api/people", {
      method: "POST",
      body: JSON.stringify({ action: "rename", id, name: body.name }),
    }),
  deletePerson: (id: string) =>
    api<{ ok: boolean }>("/api/people", {
      method: "POST",
      body: JSON.stringify({ action: "delete", id }),
    }),
  deleteUnnamedPeople: () =>
    api<{ deleted: number }>("/api/people", {
      method: "POST",
      body: JSON.stringify({ action: "deleteUnnamed" }),
    }),
  mergePeople: (sourceId: string, targetId: string) =>
    api<{ ok: boolean }>("/api/people", {
      method: "POST",
      body: JSON.stringify({ action: "merge", sourceId, targetId }),
    }),
  setPersonAvatar: (personId: string, faceId: string) =>
    api<{ ok: boolean }>("/api/people", {
      method: "POST",
      body: JSON.stringify({ action: "setAvatar", id: personId, faceId }),
    }),
  personFaces: (personId: string) =>
    api<{
      thumbnailFaceId: string | null;
      faceIds: string[];
      faces: Array<{
        faceId: string;
        fileId: string;
        catalogId: string;
        x: number;
        y: number;
        w: number;
        h: number;
        score: number | null;
        isThumbnail: boolean;
      }>;
    }>(`/api/people/${encodeURIComponent(personId)}/faces`),
  personSimilarFaces: (personId: string, opts: { limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (opts.limit != null) qs.set("limit", String(opts.limit));
    const q = qs.toString();
    return api<{
      faces: Array<{
        faceId: string;
        fileId: string;
        score: number;
        bucket: "unmatched" | "mismatched";
        status: string;
        personId: string | null;
        personName: string | null;
      }>;
    }>(
      `/api/people/${encodeURIComponent(personId)}/similar-faces${q ? `?${q}` : ""}`,
    );
  },
  personAvatarUrl: (personId: string) =>
    `/api/people/${encodeURIComponent(personId)}/avatar`,
  itemFaces: (fileId: string) =>
    api<{
      faces: Array<{
        id: string;
        fileId: string;
        catalogId: string;
        personId: string | null;
        personName: string | null;
        status: string;
        x: number;
        y: number;
        w: number;
        h: number;
        score: number | null;
        isThumbnail: boolean;
        origin: string | null;
      }>;
    }>(`/api/items/${encodeURIComponent(fileId)}/faces`),
  itemPersonTags: (fileId: string) =>
    api<{
      people: Array<{ personId: string; personName: string; createdAt: number }>;
    }>(`/api/items/${encodeURIComponent(fileId)}/person-tags`),
  tagPersonOnFile: (fileId: string, personId: string) =>
    api<{ ok: boolean }>("/api/person-tags", {
      method: "POST",
      body: JSON.stringify({ fileId, personId, action: "tag" }),
    }),
  untagPersonOnFile: (fileId: string, personId: string) =>
    api<{ ok: boolean }>("/api/person-tags", {
      method: "POST",
      body: JSON.stringify({ fileId, personId, action: "untag" }),
    }),
  personReferencePhotos: (personId: string, excludeFileId?: string) => {
    const qs = excludeFileId ? `?excludeFileId=${encodeURIComponent(excludeFileId)}` : "";
    return api<{
      photos: Array<{
        fileId: string;
        faceId: string;
        catalogId: string;
        name: string;
        isThumbnail: boolean;
      }>;
    }>(`/api/people/${encodeURIComponent(personId)}/reference-photos${qs}`);
  },
  personPhotos: (
    personId: string,
    opts: { limit?: number; offset?: number; sort?: "newest" | "oldest" } = {},
  ) => {
    const qs = new URLSearchParams();
    if (opts.limit != null) qs.set("limit", String(opts.limit));
    if (opts.offset != null) qs.set("offset", String(opts.offset));
    if (opts.sort) qs.set("sort", opts.sort);
    const q = qs.toString();
    return api<{ items: ItemSummary[]; total: number }>(
      `/api/people/${encodeURIComponent(personId)}/photos${q ? `?${q}` : ""}`,
    );
  },
  faceCropUrl: (faceId: string) => `/api/faces/${encodeURIComponent(faceId)}/crop`,
  /** Prefer durable person avatar; fall back to a face crop when provided. */
  personPortraitUrl: (opts: { personId?: string | null; faceId?: string | null }) => {
    if (opts.personId) return clientApi.personAvatarUrl(opts.personId);
    if (opts.faceId) return clientApi.faceCropUrl(opts.faceId);
    return null;
  },
  reviewFaces: (filter = "unassigned") =>
    api<{
      faces: Array<{
        id: string;
        fileId: string;
        catalogId: string;
        status: string;
        personId: string | null;
        personName: string | null;
        x: number;
        y: number;
        w: number;
        h: number;
        score: number | null;
        source: "onnx" | "stub";
      }>;
    }>(`/api/review/faces?filter=${encodeURIComponent(filter)}`),
  assignFacePerson: (faceId: string, personId: string) =>
    api<{ ok: boolean }>(`/api/faces/${encodeURIComponent(faceId)}/assign`, {
      method: "POST",
      body: JSON.stringify({ personId }),
    }),
  rejectFacePerson: (faceId: string, personId: string) =>
    api<{ ok: boolean }>(`/api/faces/${encodeURIComponent(faceId)}/reject`, {
      method: "POST",
      body: JSON.stringify({ personId }),
    }),
  unassignFacePerson: (faceId: string) =>
    api<{ ok: boolean }>(`/api/faces/${encodeURIComponent(faceId)}/unassign`, {
      method: "POST",
      body: "{}",
    }),
  faceMatchSuggestions: (faceId: string) =>
    api<{
      matches: Array<{
        personId: string;
        personName: string;
        score: number;
        certain: boolean;
        margin?: number;
      }>;
    }>(`/api/faces/${encodeURIComponent(faceId)}/matches`),
  markFaceReviewed: (faceId: string) =>
    api<{ ok: boolean }>(`/api/faces/${encodeURIComponent(faceId)}/reviewed`, {
      method: "POST",
      body: "{}",
    }),
  includeFaceBack: (faceId: string) =>
    api<{ ok: boolean }>(`/api/faces/${encodeURIComponent(faceId)}/include-back`, {
      method: "POST",
      body: "{}",
    }),
  createManualFace: (body: {
    fileId: string;
    x: number;
    y: number;
    w: number;
    h: number;
    personId?: string | null;
    catalogId?: string;
    locationId?: string;
  }) =>
    api<{ id: string }>("/api/faces/manual", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteManualFace: (body: { faceId: string; catalogId?: string; locationId?: string }) =>
    api<{ ok: boolean }>("/api/faces/delete-manual", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateFaceBox: (body: {
    faceId: string;
    x: number;
    y: number;
    w: number;
    h: number;
    catalogId?: string;
    locationId?: string;
  }) =>
    api<{ ok: boolean }>("/api/faces/update-box", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  acceptSceneTag: (fileId: string, tag: string) =>
    api<{ ok: boolean }>("/api/tags/accept", {
      method: "POST",
      body: JSON.stringify({ fileId, tag }),
    }),
  dismissSceneTag: (fileId: string, tag: string, catalogId?: string) =>
    api<{ ok: boolean }>("/api/tags/dismiss", {
      method: "POST",
      body: JSON.stringify({ fileId, tag, catalogId }),
    }),
  markNsfwSafe: (fileId: string, catalogId?: string) =>
    api<{ ok: boolean }>("/api/nsfw/mark-safe", {
      method: "POST",
      body: JSON.stringify({ fileId, catalogId }),
    }),
  suggestedTags: () =>
    api<{ tags: Array<{ fileId: string; tag: string; confidence: number | null }> }>(
      "/api/tags/suggested",
    ),
  reviewBadge: () => api<{ faces: number; tags: number }>("/api/review/badge"),
  modelInstallStatus: () =>
    api<{
      essentialReady: boolean;
      enhancedReady: boolean;
      nsfwModelReady: boolean;
    }>("/api/ai/models/status"),
  downloadEssentialModels: () =>
    api<{ task: TaskProgress }>("/api/ai/models/download-essential", { method: "POST", body: "{}" }),
  downloadEnhancedModels: () =>
    api<{ task: TaskProgress }>("/api/ai/models/download-enhanced", { method: "POST", body: "{}" }),
  downloadNsfwModel: () =>
    api<{ task: TaskProgress }>("/api/ai/models/download-nsfw", { method: "POST", body: "{}" }),
  embedItems: (fileIds: string[], writeGps = false) =>
    api<{ results: Array<{ id: string; ok: boolean; message?: string }> }>("/api/items/embed", {
      method: "POST",
      body: JSON.stringify({ fileIds, writeGps }),
    }),
  geocodeNow: (locationId?: string) =>
    api<{ task: TaskProgress }>("/api/geocode", {
      method: "POST",
      body: JSON.stringify({ locationId }),
    }),
  addBackup: (folderPath: string, label?: string) =>
    api<{ locationId: string; kind: string; locked: boolean; task: TaskProgress | null }>(
      "/api/locations/backup",
      { method: "POST", body: JSON.stringify({ path: folderPath, label }) },
    ),
  unlockBackup: (locationId: string, password: string, rememberPassword = false) =>
    api<{ ok: boolean; task?: TaskProgress }>(`/api/locations/${locationId}/unlock`, {
      method: "POST",
      body: JSON.stringify({ password, rememberPassword }),
    }),
  bruteUnlock: (locationId: string, resume = false) =>
    api<{ task: TaskProgress }>(`/api/locations/${locationId}/brute-unlock`, {
      method: "POST",
      body: JSON.stringify({ resume }),
    }),
  phoneBrowser: (locationId: string) =>
    api<{
      categories: Array<{ id: string; available: boolean; reason?: string }>;
      counts: { camera: number; messages: number; music: number };
    }>(`/api/locations/${locationId}/phone-browser`),
  phoneCategory: (locationId: string, category: string, search?: string) =>
    api<{ items: Array<{ id: string; title: string; subtitle?: string; dateMs?: number | null }> }>(
      `/api/locations/${locationId}/phone/${category}${search ? `?search=${encodeURIComponent(search)}` : ""}`,
    ),
  phoneResolveMessage: (locationId: string, fileId: string) =>
    api<{ chatId: string; messageId: string }>(
      `/api/locations/${locationId}/phone/messages/resolve?fileId=${encodeURIComponent(fileId)}`,
    ),
  phoneChatMessages: (
    locationId: string,
    chatId: string,
    opts?: {
      beforeId?: string;
      afterId?: string;
      aroundId?: string;
      aroundFileId?: string;
      limit?: number;
    },
  ) => {
    const qs = new URLSearchParams();
    if (opts?.beforeId) qs.set("beforeId", opts.beforeId);
    if (opts?.afterId) qs.set("afterId", opts.afterId);
    if (opts?.aroundId) qs.set("aroundId", opts.aroundId);
    if (opts?.aroundFileId) qs.set("aroundFileId", opts.aroundFileId);
    if (opts?.limit) qs.set("limit", String(opts.limit));
    const q = qs.toString();
    return api<{
      messages: Array<{
        id: string;
        text?: string | null;
        dateMs?: number | null;
        isFromMe: boolean;
        handle?: string | null;
        partyName?: string | null;
        service?: string | null;
        attachments: Array<{
          id: string;
          fileName?: string;
          mimeType?: string | null;
          fileId?: string | null;
          kind?: "image" | "video" | "audio" | "other";
        }>;
      }>;
      hasMore: boolean;
      hasMoreAfter: boolean;
      items: Array<{ id: string; title: string; subtitle?: string; dateMs?: number | null }>;
    }>(
      `/api/locations/${locationId}/phone/messages/chats/${encodeURIComponent(chatId)}${q ? `?${q}` : ""}`,
    );
  },
  phoneChatMedia: (locationId: string, chatId: string) =>
    api<{
      items: Array<{
        id: string;
        fileName?: string;
        mimeType?: string | null;
        fileId?: string | null;
        kind?: "image" | "video" | "audio" | "other";
        messageId: string;
        dateMs?: number | null;
      }>;
    }>(`/api/locations/${locationId}/phone/messages/chats/${encodeURIComponent(chatId)}/media`),
  phoneContact: (locationId: string, contactId: string) =>
    api<{
      id: string;
      displayName: string;
      fields: Array<{ label: string; value: string }>;
      phones: Array<{ label: string; value: string }>;
      emails: Array<{ label: string; value: string }>;
      chats: Array<{ id: string; title: string; subtitle?: string; dateMs?: number | null }>;
      media: Array<{
        id: string;
        fileName?: string;
        mimeType?: string | null;
        fileId?: string | null;
        kind?: "image" | "video" | "audio" | "other";
        messageId: string;
        dateMs?: number | null;
        chatId: string;
      }>;
    }>(`/api/locations/${locationId}/phone/contacts/${encodeURIComponent(contactId)}`),
  phoneNote: (locationId: string, noteId: string) =>
    api<{
      id: string;
      title: string;
      text: string;
      html: string;
      format: "apple-notes" | "html" | "markdown" | "plain";
      createdMs?: number | null;
      modifiedMs?: number | null;
      folder?: string | null;
    }>(`/api/locations/${locationId}/phone/notes/${encodeURIComponent(noteId)}`),
  phoneCalendarEvent: (locationId: string, eventId: string) =>
    api<{
      id: string;
      title: string;
      startMs?: number | null;
      endMs?: number | null;
      allDay?: boolean;
      location?: string | null;
      notes?: string | null;
      notesHtml?: string | null;
      calendarName?: string | null;
      fields: Array<{ label: string; value: string }>;
    }>(`/api/locations/${locationId}/phone/calendar/${encodeURIComponent(eventId)}`),
  phoneAppChats: (locationId: string, app: string, appKey?: string) => {
    const qs = appKey ? `?appKey=${encodeURIComponent(appKey)}` : "";
    return api<{ items: Array<{ id: string; title: string; subtitle?: string; dateMs?: number | null }> }>(
      `/api/locations/${locationId}/phone/apps/${encodeURIComponent(app)}/chats${qs}`,
    );
  },
  phoneAppUnlock: (
    locationId: string,
    app: string,
    body: { key: string; remember?: boolean },
  ) =>
    api<{ ok: boolean; reason?: string }>(
      `/api/locations/${locationId}/phone/apps/${encodeURIComponent(app)}/unlock`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  phoneAppFiles: (locationId: string, appId: string, subpath?: string) =>
    api<{ items: Array<{ id: string; title: string; subtitle?: string }> }>(
      `/api/locations/${locationId}/phone/apps/${encodeURIComponent(appId)}/files${subpath ? `?path=${encodeURIComponent(subpath)}` : ""}`,
    ),
  phoneMail: (locationId: string, mailId: string) =>
    api<{
      id: string;
      subject: string;
      from?: string | null;
      dateMs?: number | null;
      bodyText: string;
      bodyHtml: string;
    }>(`/api/locations/${locationId}/phone/email/${encodeURIComponent(mailId)}`),
  phoneVoicemailAudioUrl: (locationId: string, voicemailId: string) =>
    `/api/locations/${locationId}/phone/voicemail/${encodeURIComponent(voicemailId)}/audio`,
  phoneCallDetail: (locationId: string, callId: string) =>
    api<{
      id: string;
      title: string;
      number?: string | null;
      dateMs?: number | null;
      durationSec?: number | null;
      direction?: string | null;
      fields: Array<{ label: string; value: string }>;
    }>(`/api/locations/${locationId}/phone/calls/${encodeURIComponent(callId)}`),
  scanDuplicatesFull: (body: {
    locationId: string;
    similar?: boolean;
    threshold?: number;
    keepMode?: "largest" | "oldest" | "newest";
  }) =>
    api<{
      groups: Array<{ id: string; kind: string; fileIds: string[]; keeperId: string | null }>;
    }>("/api/duplicates/scan", { method: "POST", body: JSON.stringify(body) }),
  sendCopyPlan: (body: {
    locationId: string;
    fileIds: string[];
    destRelative: string;
    mode: "move" | "copy";
  }) =>
    api<{ plan: { items: Array<{ from: string; to: string; copyOnly: boolean }> } }>(
      "/api/organize/send-copy/plan",
      { method: "POST", body: JSON.stringify(body) },
    ),
  sendCopyApply: (locationId: string, plan: unknown) =>
    api<{ moved: number; copied: number; errors: string[] }>("/api/organize/send-copy/apply", {
      method: "POST",
      body: JSON.stringify({ locationId, plan }),
    }),
  listEmptyFolders: (locationId: string) =>
    api<{ folders: string[] }>("/api/organize/empty-folders", {
      method: "POST",
      body: JSON.stringify({ locationId, action: "list" }),
    }),
  removeEmptyFolders: (locationId: string, paths?: string[]) =>
    api<{ removed: number; errors: string[] }>("/api/organize/empty-folders", {
      method: "POST",
      body: JSON.stringify({ locationId, action: "remove", paths }),
    }),
  repairScan: (locationId: string) =>
    api<{ task: TaskProgress }>("/api/jobs/repair-scan", {
      method: "POST",
      body: JSON.stringify({ locationId, scopeMode: "unhealthy", aiFillGreen: false }),
    }),
  repairRecover: (body: {
    locationId: string;
    fileIds?: string[];
    scopeMode?: "unhealthy" | "all";
    aiFillGreen?: boolean;
    strategies?: string[];
  }) =>
    api<{ task: TaskProgress }>("/api/jobs/repair-recover", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  repairApply: (body: {
    locationId: string;
    jobId: string;
    selections: Array<{ fileId: string; strategyId: string }>;
  }) =>
    api<{ task: TaskProgress }>("/api/jobs/repair-apply", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  repairManifest: (jobId: string, locationId: string) =>
    api<{
      manifest: {
        jobId: string;
        catalogId: string;
        scopeMode: string;
        aiFillGreen: boolean;
        recovered: number;
        failed: number;
        skipped: number;
        total: number;
        files: Array<{
          fileId: string;
          status: string;
          probe: {
            healthy: boolean;
            width: number;
            height: number;
            fillRatio: number;
            goodHeight: number;
            goodWidth: number;
          };
          candidates: Array<{
            strategyId: string;
            fidelity: string;
            keptPixelRatio: number;
            width: number;
            height: number;
            fileName: string;
            previewFileName: string;
            label: string;
          }>;
          errors: string[];
        }>;
      };
    }>(`/api/jobs/repair-recover/${encodeURIComponent(jobId)}/manifest?locationId=${encodeURIComponent(locationId)}`),
  repairCandidateUrl: (
    fileId: string,
    opts: { locationId: string; jobId: string; strategy: string; preview?: boolean },
  ) =>
    `/api/items/${encodeURIComponent(fileId)}/repair-candidate?locationId=${encodeURIComponent(opts.locationId)}&jobId=${encodeURIComponent(opts.jobId)}&strategy=${encodeURIComponent(opts.strategy)}&preview=${opts.preview === false ? "0" : "1"}`,
  straightenJob: (body: { locationId: string; degrees: number; fileIds: string[] }) =>
    api<{ task: TaskProgress }>("/api/jobs/straighten", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  characterSheets: (personId: string) =>
    api<{
      sheets: Array<{
        id: string;
        personId: string;
        label: string;
        era: string | null;
        active: boolean;
        slots: Array<{ id: string; label: string; faceId?: string | null; fileId?: string | null }>;
        createdAt: number;
      }>;
    }>(`/api/people/${personId}/character-sheets`),
  characterSheetAction: (
    personId: string,
    body: Record<string, unknown> & { locationId?: string },
  ) =>
    api<unknown>(`/api/people/${personId}/character-sheets`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  exportEditDownload: (id: string, body: { catalogId: string }) =>
    api<{ path: string; mode: ExportMode }>(`/api/items/${id}/export`, {
      method: "POST",
      body: JSON.stringify({ ...body, mode: "download" }),
    }),
  profileSettings: () => api<Record<string, unknown>>("/api/profile/settings"),
  saveProfileSettings: (body: Record<string, unknown>) =>
    api<{ ok: boolean }>("/api/profile/settings", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  clearCache: (category: string, locationId?: string) =>
    api<{ ok: boolean }>("/api/cache/clear", {
      method: "POST",
      body: JSON.stringify({ category, locationId }),
    }),
  diagnosticsBundle: () =>
    api<{ path: string }>("/api/diagnostics/bundle", { method: "POST", body: "{}" }),
  catalogBackup: (outDir?: string) =>
    api<{ path: string }>("/api/catalog/backup", {
      method: "POST",
      body: JSON.stringify({ outDir }),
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
  patchCollection: (id: string, body: { albumIds?: string[]; name?: string }) =>
    api<{ ok: boolean }>(`/api/collections/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  deleteCollection: (id: string) =>
    api<{ ok: boolean }>(`/api/collections/${id}`, { method: "DELETE", body: "{}" }),
  mergeBackupExport: (locationIds: string[], outDir?: string) =>
    api<{ outDir: string; fileCount: number; deduped: number; locationCount: number }>(
      "/api/export/merge-backups",
      { method: "POST", body: JSON.stringify({ locationIds, outDir }) },
    ),
  findSimilar: (fileId: string, catalogId: string) =>
    api<{ fileIds: string[] }>(`/api/items/${fileId}/similar`, {
      method: "POST",
      body: JSON.stringify({ catalogId }),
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
  createStack: (fileIds: string[]) =>
    api<{ stack: { id: string; coverFileId: string | null; fileIds: string[] } }>("/api/stacks", {
      method: "POST",
      body: JSON.stringify({ fileIds }),
    }),
  getStack: (stackId: string) =>
    api<{ stack: { id: string; coverFileId: string | null; fileIds: string[] } }>(
      `/api/stacks/${encodeURIComponent(stackId)}`,
    ),
  setStackCover: (stackId: string, coverFileId: string) =>
    api<{ ok: boolean }>(`/api/stacks/${encodeURIComponent(stackId)}/cover`, {
      method: "POST",
      body: JSON.stringify({ coverFileId }),
    }),
  addToStack: (stackId: string, fileIds: string[]) =>
    api<{ ok: boolean }>(`/api/stacks/${encodeURIComponent(stackId)}/add`, {
      method: "POST",
      body: JSON.stringify({ fileIds }),
    }),
  removeFromStack: (stackId: string, fileIds: string[]) =>
    api<{ ok: boolean }>(`/api/stacks/${encodeURIComponent(stackId)}/remove`, {
      method: "POST",
      body: JSON.stringify({ fileIds }),
    }),
  dissolveStack: (stackId: string) =>
    api<{ ok: boolean }>(`/api/stacks/${encodeURIComponent(stackId)}/dissolve`, {
      method: "POST",
      body: "{}",
    }),
  catalogRestore: (path: string, confirm: boolean) =>
    api<{ ok: boolean }>("/api/catalog/restore", {
      method: "POST",
      body: JSON.stringify({ path, confirm }),
    }),
  getRestore: () => api<SessionRestoreState>("/api/session/restore"),
  saveRestore: (body: {
    browseTarget?: string;
    filter?: QueryFilter;
    viewMode?: string;
  }) => api<{ ok: boolean }>("/api/session/restore", { method: "POST", body: JSON.stringify(body) }),
  startUpload: (body: {
    locationId?: string;
    albumId?: string | null;
    duplicatePolicy?: "skip" | "keep-both";
    secure?: boolean;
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
  secureVaultStatus: () =>
    api<{ configured: boolean; unlocked: boolean; catalogId: string | null }>(
      "/api/secure-vault/status",
      { method: "POST", body: "{}" },
    ),
  secureVaultSetup: (passphrase: string) =>
    api<{ configured: boolean; unlocked: boolean; catalogId: string }>(
      "/api/secure-vault/setup",
      { method: "POST", body: JSON.stringify({ passphrase }) },
    ),
  secureVaultUnlock: (passphrase: string) =>
    api<{ unlocked: boolean; catalogId: string }>("/api/secure-vault/unlock", {
      method: "POST",
      body: JSON.stringify({ passphrase }),
    }),
  secureVaultLock: () =>
    api<{ locked: boolean }>("/api/secure-vault/lock", {
      method: "POST",
      body: "{}",
    }),
  secureVaultChangePassphrase: (oldPassphrase: string, newPassphrase: string) =>
    api<{ ok: boolean }>("/api/secure-vault/change-passphrase", {
      method: "POST",
      body: JSON.stringify({ oldPassphrase, newPassphrase }),
    }),
};
