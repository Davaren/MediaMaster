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

export type AssistantGeneration = {
  mode: "image" | "video";
  prompt: string;
  useLastGenerated?: boolean;
};

export type AssistantListItem = {
  id: string;
  name: string;
  detail?: string;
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
  executed?: { message?: string; taskId?: string; moved?: number; groups?: number };
};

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
  chatUrl: "",
  chatModel: "",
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
