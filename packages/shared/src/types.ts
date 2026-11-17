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

export type ViewMode =
  | "xlarge"
  | "large"
  | "medium"
  | "small"
  | "tiles"
  | "list"
  | "details";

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
  caption: string | null;
  notes: string | null;
  tags: string[];
  archived: boolean;
  gpsLat: number | null;
  gpsLon: number | null;
  missing: boolean;
  raw: boolean;
  hasThumb: boolean;
  nsfw: boolean;
  liveCompanionId?: string | null;
  isLivePrimary?: boolean;
  isLiveCompanion?: boolean;
  videoCodec?: string | null;
  placeCountry?: string | null;
  placeCity?: string | null;
  hasFaces?: boolean;
  hasEdits?: boolean;
  stackId?: string | null;
  backupSource?: "camera" | "messages" | "music" | "other" | null;
  messageChatId?: string | null;
  messageId?: string | null;
  originPath?: string | null;
};

export type ItemDetail = ItemSummary & {
  dateOverride: number | null;
  gpsCleared: boolean;
  fileGpsLat: number | null;
  fileGpsLon: number | null;
  sha256: string | null;
  camera: string | null;
  technical: Record<string, string | number | null>;
  /** AI-suggested scene tags pending accept/dismiss (kind=llm). */
  suggestedTags?: Array<{ tag: string; confidence: number | null }>;
  captionSource?: "user" | "ai" | null;
};

export type QueryFilter = {
  kind?: MediaKind | "any";
  sort?: "newest" | "oldest" | "name" | "rating-desc";
  group?: "none" | "year" | "month" | "day" | "type" | "country" | "city";
  locationId?: string;
  albumId?: string;
  smartAlbumId?: string;
  limit?: number;
  offset?: number;
  text?: string;
  ratingMin?: number;
  ratingMax?: number;
  dateFrom?: number;
  dateTo?: number;
  tagsAny?: string[];
  tagsAll?: string[];
  caption?: string;
  notes?: string;
  hasGeo?: boolean;
  mapBounds?: { north: number; south: number; east: number; west: number };
  nsfwMode?: "exclude" | "only" | "include";
  archived?: boolean | "only";
  recentlyDeleted?: boolean;
  /** When true, query only the profile secure vault catalog (requires unlock). */
  secureVault?: boolean;
  hideLiveCompanions?: boolean;
  /** When true, show every stack member. Default collapses to the cover. */
  showStackMembers?: boolean;
  mostRecentN?: number;
  hasFaces?: boolean;
  peopleAny?: string[];
  peopleAll?: string[];
  peopleExclude?: string[];
  /** Stable person IDs (assigned faces only). Prefer over peopleAny when IDs are known. */
  personIds?: string[];
  /** How multiple personIds combine: any = union, all = same photo. Default all when length > 1. */
  personMatch?: "any" | "all";
  /** Exclude files that include any of these assigned person IDs. */
  excludePersonIds?: string[];
  /** Exact count of distinct assigned people on the file (alone → 1). */
  mappedPeopleCount?: number;
  alone?: boolean;
  /** When person name resolution matches multiple people, UI can prompt. */
  personDisambiguation?: { query: string; optionIds: string[] };
  editedOnly?: boolean;
  backupSource?: "camera" | "messages" | "music";
  /** When set with backupSource=messages, limit to attachments from one chat. */
  messageChatId?: string;
  placeQuery?: string;
  placeCountry?: string;
  placeCity?: string;
};

export type QueryResult = {
  items: ItemSummary[];
  total: number;
  revision: number;
  reset?: boolean;
  /** True when knownRevision matched the browse cache; items/mapPoints may be empty. */
  unchanged?: boolean;
  mapPoints?: Array<{ id: string; lat: number; lon: number }>;
};

export type AlbumSummary = {
  id: string;
  name: string;
  coverFileId: string | null;
  itemCount: number;
  sortOrder: number;
};

export type CollectionSummary = {
  id: string;
  name: string;
  albumIds: string[];
  sortOrder: number;
};

export type SmartAlbumSummary = {
  id: string;
  name: string;
  filter: QueryFilter;
  coverFileId: string | null;
  sortOrder: number;
};

export type RecentlyDeletedItem = {
  id: string;
  fileId: string;
  catalogId: string;
  name: string;
  originalRelativePath: string;
  trashedAt: number;
  expiresAt: number;
  holdingPath: string | null;
  kind?: MediaKind;
  raw?: boolean;
  hasThumb?: boolean;
};

export type UploadBatch = {
  id: string;
  profileId: string;
  locationId: string;
  catalogId: string;
  albumId: string | null;
  duplicatePolicy: "skip" | "keep-both";
  /** When true, bytes go to the profile passphrase vault (encrypted). */
  secure?: boolean;
  state: TaskState;
  files: UploadFileProgress[];
};

export type UploadFileProgress = {
  name: string;
  relativePath: string;
  state: "pending" | "uploading" | "success" | "skip" | "failure" | "cancelled";
  fileId?: string;
  message?: string;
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

export type SessionRestoreState = {
  profileId: string;
  browseTarget: string | null;
  filter: QueryFilter | null;
  viewMode: string | null;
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
  | { type: "upload.progress"; upload: UploadBatch }
  | { type: "health"; health: HealthResponse };
