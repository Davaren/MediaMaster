import type { ClientCapabilities, ClientKind } from "./capabilities.js";
import type { MediaKind } from "./mediaKinds.js";

export type RestrictionLevel = "block_nsfw" | "hide_nsfw" | "allow_nsfw";
export type ProfileRole = "editor" | "viewer";
export type AuthProviderId = "google" | "facebook" | "azure";
export type TaskTrack = "catalogue" | "ai";
export type TaskState =
  | "queued"
  | "running"
  | "paused"
  | "done"
  | "error"
  | "cancelled";

export type OauthProviderPublic = {
  id: AuthProviderId;
  label: string;
  enabled: boolean;
  configured: boolean;
};

export type AccountSummary = {
  id: string;
  email: string | null;
  displayName: string | null;
  isAdmin: boolean;
};

export type ProfileSummary = {
  id: string;
  name: string;
  role: ProfileRole;
  restriction: RestrictionLevel;
  restrictionLock: boolean;
  isLocalDefault: boolean;
};

export type SessionResponse = {
  authenticated: boolean;
  account: AccountSummary | null;
  profile: ProfileSummary;
  restriction: RestrictionLevel;
  role: ProfileRole;
  clientKind: ClientKind;
  clientCapabilities: ClientCapabilities;
  authRequired: boolean;
};

export type LocationKind = "folder" | "backup" | "takeout" | "icloud_stub";

export type LocationSummary = {
  id: string;
  catalogId: string;
  label: string;
  path: string;
  kind: LocationKind;
  offline: boolean;
  locked: boolean;
  sharedCatalog: boolean;
  otherMountCount: number;
  fileCount: number;
  discoverReady: boolean;
};

export type ItemSummary = {
  id: string;
  catalogId: string;
  relativePath: string;
  name: string;
  kind: MediaKind;
  size: number;
  mtime: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  captureTime: number | null;
  rating: number | null;
  missing: boolean;
  raw: boolean;
  hasThumb: boolean;
};

export type QueryFilter = {
  kind?: MediaKind | "any";
  sort?: "newest" | "oldest" | "name" | "rating-desc";
  group?: "none" | "year" | "month" | "day" | "type";
  locationId?: string;
  limit?: number;
  offset?: number;
  text?: string;
};

export type QueryResult = {
  items: ItemSummary[];
  total: number;
  revision: number;
  reset?: boolean;
};

export type TaskProgress = {
  id: string;
  profileId: string;
  track: TaskTrack;
  type: string;
  state: TaskState;
  phase?: string;
  progress?: number;
  message?: string;
  cancelable: boolean;
};

export type HealthResponse = {
  gateway: "up";
  catalogue: "up" | "down" | "starting";
  ai: "up" | "down" | "starting";
  pid: {
    gateway: number;
    catalogue: number | null;
    ai: number | null;
  };
};

export type SseEvent =
  | { type: "task.progress"; task: TaskProgress }
  | { type: "task.finished"; task: TaskProgress }
  | {
      type: "catalog.changed";
      profileId: string;
      revision: number;
      hints: string[];
      reset?: boolean;
    }
  | { type: "profile.changed"; profileId: string }
  | { type: "health"; health: HealthResponse };
