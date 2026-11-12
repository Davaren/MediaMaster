export type ClientKind = "desktop" | "browser" | "mobile";

export type CapabilityKey =
  | "managedFolders"
  | "organize"
  | "delete"
  | "revealInFolder"
  | "openExternal"
  | "phoneBackup"
  | "aiHub"
  | "libraryAssistant"
  | "videoThumbnails"
  | "browse"
  | "oauth"
  | "profiles";

export type ClientCapabilities = Record<CapabilityKey, boolean>;

const MATRIX: Record<ClientKind, ClientCapabilities> = {
  desktop: {
    managedFolders: true,
    organize: true,
    delete: true,
    revealInFolder: true,
    openExternal: true,
    phoneBackup: true,
    aiHub: true,
    libraryAssistant: true,
    videoThumbnails: true,
    browse: true,
    oauth: true,
    profiles: true,
  },
  browser: {
    managedFolders: true,
    organize: true,
    delete: true,
    revealInFolder: false,
    openExternal: false,
    phoneBackup: true,
    aiHub: true,
    libraryAssistant: true,
    videoThumbnails: true,
    browse: true,
    oauth: true,
    profiles: true,
  },
  mobile: {
    managedFolders: false,
    organize: false,
    delete: true,
    revealInFolder: false,
    openExternal: false,
    phoneBackup: false,
    aiHub: false,
    libraryAssistant: true,
    videoThumbnails: false,
    browse: true,
    oauth: true,
    profiles: true,
  },
};

export function capabilitiesFor(kind: ClientKind): ClientCapabilities {
  return { ...MATRIX[kind] };
}

export function parseClientKind(value: string | undefined | null): ClientKind {
  if (value === "desktop" || value === "mobile" || value === "browser") return value;
  return "browser";
}
