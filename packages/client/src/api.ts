import type {
  HealthResponse,
  ItemSummary,
  LocationSummary,
  OauthProviderPublic,
  ProfileSummary,
  QueryFilter,
  QueryResult,
  SessionResponse,
  TaskProgress,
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
  mediaUrl: (id: string, variant: "thumb" | "preview" | "original" = "thumb") =>
    `/api/media/${id}?variant=${variant}`,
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
};
