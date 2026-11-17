import type { QueryFilter } from "./types.js";

export type AssistantTool =
  | "queryLibrary"
  | "describeMedia"
  | "listLibrary"
  | "generateMedia"
  | "libraryAction"
  | "chat"
  | "unavailable";

export type AssistantAction = "animate" | "organize" | "duplicates" | "analyze";

export type AssistantCapabilities = {
  enabled: boolean;
  search: boolean;
  chat: boolean;
  image: boolean;
  video: boolean;
  autoSpeak: boolean;
  confirmDestructive: boolean;
  tools: {
    queryLibrary: boolean;
    describeMedia: boolean;
    listLibrary: boolean;
    generateMedia: boolean;
    libraryAction: boolean;
  };
  chatUrl: string;
  chatModel: string;
};

export type AssistantEnhanceSource = {
  fileId: string;
  instruction: string;
};

/** Build the Qwen enhance prompt from optional source instructions. */
export function buildEnhancePrompt(
  userPrompt: string | undefined,
  sources: Array<{ instruction?: string } | undefined>,
): string {
  const filled = sources
    .map((s, i) => ({ index: i + 2, instruction: s?.instruction?.trim() || "" }))
    .filter((s) => s.instruction);
  const base =
    userPrompt?.trim() ||
    (filled.length
      ? "Edit image 1. Keep everything else on image 1 unchanged."
      : "Restore sharpness and facial detail. Keep the same people, pose, clothing, background, and framing.");
  if (!filled.length) return base;
  const parts = filled.map((s) => `From image ${s.index}: ${s.instruction}`);
  return `${base} ${parts.join(" ")}`.trim();
}

export function enhanceOutputSize(width?: number | null, height?: number | null): string {
  const w = width && width > 0 ? width : 1024;
  const h = height && height > 0 ? height : 1024;
  const long = Math.max(w, h);
  if (long <= 1024) return `${w}x${h}`;
  const scale = 1024 / long;
  return `${Math.max(1, Math.round(w * scale))}x${Math.max(1, Math.round(h * scale))}`;
}

export type AssistantGeneration = {
  mode: "image" | "video";
  prompt: string;
  useLastGenerated?: boolean;
  /** Use the current Browse selection as the Comfy/reference input. */
  useSelected?: boolean;
  /** Comfy action: enhance (Qwen) or swap (ReActor). */
  action?: "enhance" | "swap";
  /** Primary / target library file for enhance or swap. */
  primaryFileId?: string;
  /** Optional source photos with instructions (enhance only, max 2). */
  sources?: AssistantEnhanceSource[];
  /** Face reference library file for swap. */
  faceFileId?: string;
  /** Optional face detection id used to crop the swap reference. */
  faceId?: string;
};

export type AssistantListItem = {
  id: string;
  name: string;
  detail?: string;
};

/** Compact library mount the assistant can reason about. */
export type AssistantLibraryRef = {
  id: string;
  label: string;
  kind?: string;
  fileCount?: number;
};

/** Selected Browse item summary for the assistant (not full ItemDetail). */
export type AssistantSelectedMedia = {
  id: string;
  name: string;
  kind: string;
  caption?: string | null;
  captureTime?: number | null;
};

/** Explicit @-mentioned filmstrip target for one chat turn. */
export type AssistantMentionedTarget = {
  kind: "library" | "generated";
  label: string;
  /** Library file id when kind is library. */
  mediaId?: string;
};

/** Ambient UI context sent with each assistant chat turn. */
export type AssistantChatContext = {
  locationId?: string;
  locationLabel?: string;
  libraries?: AssistantLibraryRef[];
  selectedMedia?: AssistantSelectedMedia[];
  /** True when the client filmstrip has a focused image (library or generated). */
  hasImageTarget?: boolean;
  /** Library file id of the focused filmstrip thumb (preferred enhance/swap target). */
  focusedMediaId?: string;
  /** Items the user @-mentioned in this message (ordered as in the prompt). */
  mentionedTargets?: AssistantMentionedTarget[];
};

export type AssistantChatResponse = {
  reply: string;
  tool: AssistantTool;
  unavailable?: boolean;
  filter?: QueryFilter;
  navigateFilter?: boolean;
  resultCount?: number;
  sampleIds?: string[];
  confirmAction?: { id: string; label: string; action: AssistantAction };
  generation?: AssistantGeneration;
  list?: { kind: "people" | "locations"; items: AssistantListItem[] };
  /** When set by LLM tool mapping, prefer this over inferring from the user message. */
  listKind?: "people" | "locations";
  /** When true, describeMedia enrich looks up similar photos. */
  findSimilar?: boolean;
  executed?: { message?: string; taskId?: string; moved?: number; groups?: number };
};

/** Build a short plain-text block the LLM can use as ambient library context. */
export function formatAssistantContext(context?: AssistantChatContext | null): string {
  if (!context) return "";
  const lines: string[] = [];
  const libraries = context.libraries?.filter((l) => l.label?.trim()) ?? [];
  if (libraries.length) {
    lines.push(
      "Libraries: " +
        libraries
          .slice(0, 24)
          .map((l) => {
            const count = typeof l.fileCount === "number" ? ` (${l.fileCount})` : "";
            const kind = l.kind ? ` [${l.kind}]` : "";
            return `${l.label}${kind}${count}`;
          })
          .join("; "),
    );
  }
  if (context.locationLabel || context.locationId) {
    lines.push(`Current library: ${context.locationLabel || context.locationId}`);
  }
  const selected = context.selectedMedia?.filter((m) => m.id) ?? [];
  if (selected.length) {
    lines.push(
      `Selected media (${selected.length}): ` +
        selected
          .slice(0, 12)
          .map((m) => {
            const when = m.captureTime ? ` ${new Date(m.captureTime).toISOString().slice(0, 10)}` : "";
            const caption = m.caption?.trim() ? ` — ${m.caption.trim().slice(0, 80)}` : "";
            const focused =
              context.focusedMediaId && m.id === context.focusedMediaId ? " [focused]" : "";
            return `${m.name} id=${m.id} (${m.kind}${when})${focused}${caption}`;
          })
          .join("; "),
    );
    if (context.focusedMediaId) {
      const focused = selected.find((m) => m.id === context.focusedMediaId);
      lines.push(
        focused
          ? `Focused edit target: ${focused.name} id=${focused.id} — use this as enhance_photo primaryFileId unless the user names another.`
          : `Focused edit target id=${context.focusedMediaId} — use this as enhance_photo primaryFileId unless the user names another.`,
      );
    } else if (selected.length > 1) {
      lines.push(
        "Multiple photos are selected. For enhance_photo, set primaryFileId to the photo being edited (use the id= values above). Other selected photos can be sources with instructions. If unclear which is primary, ask briefly naming the files.",
      );
    }
  } else if (context.hasImageTarget) {
    lines.push("An image is focused for edit/animate prompts (assistant filmstrip).");
  }
  const mentioned = context.mentionedTargets?.filter((m) => m.label?.trim()) ?? [];
  if (mentioned.length) {
    lines.push(
      `User @-mentioned this turn (${mentioned.length}): ` +
        mentioned
          .slice(0, 8)
          .map((m) => {
            if (m.kind === "library" && m.mediaId) {
              return `${m.label} id=${m.mediaId} (library)`;
            }
            return `${m.label} (generated preview)`;
          })
          .join("; "),
    );
    const primary = mentioned[mentioned.length - 1]!;
    if (primary.kind === "library" && primary.mediaId) {
      lines.push(
        `Primary @-mention: ${primary.label} id=${primary.mediaId} — prefer this as enhance_photo primaryFileId / edit target unless the user names another.`,
      );
    } else {
      lines.push(
        `Primary @-mention: ${primary.label} (generated preview) — use this as the edit/animate target.`,
      );
    }
  }
  return lines.join("\n");
}

export const DEFAULT_ASSISTANT_CAPABILITIES: AssistantCapabilities = {
  enabled: true,
  search: true,
  chat: true,
  image: true,
  video: true,
  autoSpeak: false,
  confirmDestructive: true,
  tools: {
    queryLibrary: true,
    describeMedia: true,
    listLibrary: true,
    generateMedia: true,
    libraryAction: true,
  },
  chatUrl: "http://127.0.0.1:11434/v1",
  chatModel: "qwen3.8:27b",
};

export function readAssistantCapabilities(
  settings: Record<string, unknown> | null | undefined,
): AssistantCapabilities {
  const s = settings ?? {};
  const on = (key: string, fallback: boolean) => (s[key] === undefined ? fallback : Boolean(s[key]));
  return {
    enabled: on("assistantEnabled", true),
    search: on("assistantSearch", true),
    chat: on("assistantChat", true),
    image: on("assistantImage", true),
    video: on("assistantVideo", true),
    autoSpeak: on("assistantAutoSpeak", false),
    confirmDestructive: on("assistantConfirmDestructive", true),
    tools: {
      queryLibrary: on("assistantToolQuery", true),
      describeMedia: on("assistantToolDescribe", true),
      listLibrary: on("assistantToolList", true),
      generateMedia: on("assistantToolGenerate", true),
      libraryAction: on("assistantToolAction", true),
    },
    chatUrl: typeof s.assistantChatUrl === "string" ? s.assistantChatUrl : "",
    chatModel: typeof s.assistantChatModel === "string" ? s.assistantChatModel : "",
  };
}
