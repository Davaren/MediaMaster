import {
  newId,
  type AssistantCapabilities,
  type AssistantChatResponse,
  type AssistantSelectedMedia,
  type QueryFilter,
} from "@mediamaster/shared";

export type AssistantLlmToolCall = {
  name: string;
  arguments: Record<string, unknown>;
};

/** OpenAI-compatible tool definition. */
export type ChatToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

const emptyObjectParams = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

export function buildAssistantTools(caps: AssistantCapabilities): ChatToolDefinition[] {
  const tools: ChatToolDefinition[] = [];

  if (caps.search && caps.tools.queryLibrary) {
    tools.push({
      type: "function",
      function: {
        name: "query_library",
        description:
          "Search or count photos/videos in the library. Use for find/show/how-many questions about the media library.",
        parameters: {
          type: "object",
          properties: {
            text: { type: "string", description: "Free-text search terms" },
            kind: { type: "string", enum: ["photo", "video", "audio", "any"] },
            person: { type: "string", description: "Person name to include" },
            excludePerson: { type: "string", description: "Person name to exclude" },
            rating: { type: "integer", minimum: 1, maximum: 5 },
            year: { type: "integer", description: "Capture year, e.g. 2024" },
            hasFaces: { type: "boolean" },
            countOnly: {
              type: "boolean",
              description: "True when the user asked how many / count",
            },
          },
          additionalProperties: false,
        },
      },
    });
  }

  if (caps.tools.describeMedia) {
    tools.push({
      type: "function",
      function: {
        name: "describe_selected",
        description: "Describe the photo or media currently selected in Browse.",
        parameters: emptyObjectParams,
      },
    });
    tools.push({
      type: "function",
      function: {
        name: "find_similar",
        description: "Find photos similar to the currently selected item.",
        parameters: emptyObjectParams,
      },
    });
  }

  if (caps.tools.listLibrary) {
    tools.push({
      type: "function",
      function: {
        name: "list_people",
        description: "List named people in this library.",
        parameters: emptyObjectParams,
      },
    });
    tools.push({
      type: "function",
      function: {
        name: "list_locations",
        description: "List library locations / folders mounted for this profile.",
        parameters: emptyObjectParams,
      },
    });
  }

  if (caps.image && caps.tools.generateMedia) {
    tools.push({
      type: "function",
      function: {
        name: "generate_image",
        description: "Generate a new image from a text prompt using the user's image settings.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string", description: "Image generation prompt" },
          },
          required: ["prompt"],
          additionalProperties: false,
        },
      },
    });
    tools.push({
      type: "function",
      function: {
        name: "edit_selected_image",
        description:
          "Edit or modify the user's current edit target in the assistant (Browse selection or a generated preview they chose). Use for clothing, colors, background, style changes.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string", description: "What to change about the selected photo" },
          },
          required: ["prompt"],
          additionalProperties: false,
        },
      },
    });
    tools.push({
      type: "function",
      function: {
        name: "enhance_photo",
        description:
          "Enhance or composite-edit a library photo with ComfyUI Qwen. Primary is the photo being edited — pass its library file id from session context (id=… on selected media) or query_library. When several photos are selected, primary is the one being changed; put other selected photos in sources with instructions when the user wants elements from them. Omit primaryFileId only when exactly one photo is selected or the filmstrip focus is clear.",
        parameters: {
          type: "object",
          properties: {
            primaryFileId: {
              type: "string",
              description:
                "Library file id of the photo to edit (from Selected media id=… or Focused edit target). Omit only for a single selection.",
            },
            prompt: {
              type: "string",
              description: "Optional overall edit prompt. Default restores detail when no sources are set.",
            },
            sources: {
              type: "array",
              maxItems: 2,
              description: "Up to two source photos with instructions for what to apply.",
              items: {
                type: "object",
                properties: {
                  fileId: { type: "string" },
                  instruction: {
                    type: "string",
                    description:
                      "What to take from this photo, e.g. add the rug from this photo to the room",
                  },
                },
                required: ["fileId", "instruction"],
                additionalProperties: false,
              },
            },
          },
          additionalProperties: false,
        },
      },
    });
    tools.push({
      type: "function",
      function: {
        name: "swap_face",
        description:
          "Swap a face onto a library photo or every frame of a library video using ReActor. Requires a target file and a face reference photo.",
        parameters: {
          type: "object",
          properties: {
            targetFileId: {
              type: "string",
              description: "Library photo or video to modify. Omit to use the single selected item.",
            },
            faceFileId: {
              type: "string",
              description: "Library photo whose face should be applied.",
            },
            faceId: {
              type: "string",
              description: "Optional face detection id for cropping the reference face.",
            },
          },
          required: ["faceFileId"],
          additionalProperties: false,
        },
      },
    });
  }

  if (caps.video && caps.tools.generateMedia) {
    tools.push({
      type: "function",
      function: {
        name: "generate_video",
        description: "Generate a new video from a text prompt using the user's video settings.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string", description: "Video generation prompt" },
          },
          required: ["prompt"],
          additionalProperties: false,
        },
      },
    });
    tools.push({
      type: "function",
      function: {
        name: "animate_selected",
        description: "Animate the currently selected photo into a short video.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string", description: "Optional motion / scene instruction" },
          },
          additionalProperties: false,
        },
      },
    });
    tools.push({
      type: "function",
      function: {
        name: "animate_last_image",
        description: "Animate the last image generated in this assistant session.",
        parameters: emptyObjectParams,
      },
    });
  }

  if (caps.tools.libraryAction) {
    tools.push({
      type: "function",
      function: {
        name: "propose_organize",
        description: "Propose organizing library files into year/month folders. Requires user confirmation.",
        parameters: emptyObjectParams,
      },
    });
    tools.push({
      type: "function",
      function: {
        name: "propose_duplicate_scan",
        description: "Propose a duplicate-file scan. Requires user confirmation.",
        parameters: emptyObjectParams,
      },
    });
    tools.push({
      type: "function",
      function: {
        name: "propose_analyze",
        description: "Propose running library analysis (faces, embeddings, tags). Requires user confirmation.",
        parameters: emptyObjectParams,
      },
    });
  }

  return tools;
}

export function assistantToolsSystemAppendix(tools: ChatToolDefinition[]): string {
  if (!tools.length) {
    return "You have no action tools for this profile. Answer briefly in text only.";
  }
  const names = tools.map((t) => t.function.name).join(", ");
  return (
    "You can call these tools to act in MediaMaster: " +
    names +
    ". " +
    "Prefer a tool over refusing. Never say you cannot edit images or recommend Photoshop/external editors. " +
    "Use edit_selected_image for clothing/color/background/style changes; the client applies the user's chosen edit target (Browse selection or generated preview). " +
    "Use enhance_photo to restore a photo or apply elements from other photos (rug, clothing, etc.). " +
    "Selected media lines include id=… — pass those as primaryFileId / source fileId. Prefer the Focused edit target when set. " +
    "With two selected photos, if the user wants one edited using the other, set primaryFileId to the edited photo and put the other in sources with an instruction; do not ask which unless still ambiguous after reading the prompt. " +
    "Use swap_face to replace a face on a photo or video with a face from another photo. " +
    "Use query_library for find/show/count questions about the library. " +
    "propose_organize, propose_duplicate_scan, and propose_analyze only ask for confirmation — they do not run immediately. " +
    "If no tool fits, reply in plain text. Do not claim you already changed files."
  );
}

/** Lookup tools can run mid-conversation; enhance/swap end the loop. */
export function isAssistantLookupTool(name: string): boolean {
  return (
    name === "query_library" ||
    name === "list_people" ||
    name === "list_locations" ||
    name === "describe_selected" ||
    name === "find_similar"
  );
}

export function isAssistantJobTool(name: string): boolean {
  return name === "enhance_photo" || name === "swap_face";
}

/** True when the model refused, hedged, or gave an unusable reply. */
export function isUncertainOrRejectingAssistantReply(reply: string): boolean {
  const text = reply.trim();
  if (!text) return true;
  const lower = text.toLowerCase();
  if (lower === "thinking…" || lower === "thinking...") return true;

  if (
    /\b(can'?t|cannot|unable to|not able to|won'?t|will not|don'?t|do not)\b[\s\S]{0,48}\b(edit|modify|change|generate|create|help with|do that|assist with)\b/.test(
      lower,
    )
  ) {
    return true;
  }
  if (/\bi('m| am) (just |only )?(a )?(library|file[- ]?management|text|chat|language)\b/.test(lower)) {
    return true;
  }
  if (/\b(not (an? )?image editor|don'?t have (the )?ability|outside my (scope|capabilities)|beyond my (scope|capabilities))\b/.test(lower)) {
    return true;
  }
  if (/\b(photoshop|lightroom|external editor|snapseed|runway|krita)\b/.test(lower)) {
    return true;
  }
  if (
    /\b(not sure|unsure|unclear|don'?t know how|do not know how|i'?m not certain|could you clarify|can you clarify|more (details|context|information)|what (exactly|do you mean))\b/.test(
      lower,
    )
  ) {
    return true;
  }
  if (/\bi (don'?t|do not) understand\b/.test(lower)) return true;
  if (/\bi couldn'?t reach the configured chat model\b/.test(lower)) return true;
  if (/\bi didn'?t get a usable reply\b/.test(lower)) return true;
  return false;
}

/**
 * When Browse has a selection (or the client has a focused image target) and the
 * assistant would refuse or hedge, treat the user message as a prompt for image
 * edit or video animate using profile settings.
 */
export function fallbackSelectedMediaGeneration(
  message: string,
  opts: {
    capabilities: AssistantCapabilities;
    selectedIds?: string[];
    selectedMedia?: AssistantSelectedMedia[];
    hasImageTarget?: boolean;
  },
): AssistantChatResponse | null {
  const selectedIds = opts.selectedIds?.filter(Boolean) ?? [];
  const hasImageTarget = Boolean(opts.hasImageTarget) || selectedIds.length > 0;
  if (!hasImageTarget) return null;

  const caps = opts.capabilities;
  const lower = message.toLowerCase();
  const selectedKind = opts.selectedMedia?.find((m) => m.id === selectedIds[0])?.kind?.toLowerCase();
  const wantsVideo =
    /\b(animate|video|clip|motion|cinemagraph)\b/.test(lower) || selectedKind === "video";
  const targetOpts = { capabilities: caps, selectedIds, hasImageTarget: true };

  if (wantsVideo && caps.video && caps.tools.generateMedia) {
    return mapAssistantToolCall(
      {
        name: "animate_selected",
        arguments: { prompt: message.trim() || "Animate the selected photo" },
      },
      targetOpts,
    );
  }

  if (caps.image && caps.tools.generateMedia) {
    return mapAssistantToolCall(
      {
        name: "edit_selected_image",
        arguments: { prompt: message.trim() || "Edit the selected photo" },
      },
      targetOpts,
    );
  }

  if (caps.video && caps.tools.generateMedia) {
    return mapAssistantToolCall(
      {
        name: "animate_selected",
        arguments: { prompt: message.trim() || "Animate the selected photo" },
      },
      targetOpts,
    );
  }

  return null;
}

export function mapAssistantToolCall(
  call: AssistantLlmToolCall,
  opts: {
    capabilities: AssistantCapabilities;
    selectedIds?: string[];
    selectedMedia?: AssistantSelectedMedia[];
    locationId?: string;
    hasImageTarget?: boolean;
    focusedMediaId?: string;
  },
): AssistantChatResponse {
  const caps = opts.capabilities;
  const selectedCount = opts.selectedIds?.length ?? 0;
  const hasImageTarget = Boolean(opts.hasImageTarget) || selectedCount > 0;
  const name = call.name.trim();
  const args = call.arguments && typeof call.arguments === "object" ? call.arguments : {};

  const resolvePrimaryFileId = (explicit: string | undefined): string => {
    if (explicit) return explicit;
    const focused = opts.focusedMediaId?.trim();
    if (focused && (!selectedCount || opts.selectedIds!.includes(focused))) return focused;
    if (selectedCount === 1) return opts.selectedIds![0]!;
    if (selectedCount > 1) return opts.selectedIds![0]!;
    return "";
  };

  switch (name) {
    case "query_library": {
      if (!caps.search || !caps.tools.queryLibrary) {
        return { reply: "Library search is turned off in Settings.", tool: "chat" };
      }
      const filter = filterFromToolArgs(args, opts.locationId);
      const counting = Boolean(args.countOnly);
      return {
        reply: counting ? "Counting matching items." : "I parsed that into library filters.",
        tool: "queryLibrary",
        filter,
        navigateFilter: true,
      };
    }
    case "describe_selected": {
      if (!caps.tools.describeMedia) {
        return { reply: "Describe media is turned off in Settings.", tool: "chat" };
      }
      if (!selectedCount) {
        return {
          reply: "Select a photo in Browse, then ask me to describe it or find similar photos.",
          tool: "describeMedia",
        };
      }
      return {
        reply: selectedCount === 1 ? "Here is the selected item." : `Here are ${selectedCount} selected items.`,
        tool: "describeMedia",
      };
    }
    case "find_similar": {
      if (!caps.tools.describeMedia) {
        return { reply: "Describe media is turned off in Settings.", tool: "chat" };
      }
      if (!selectedCount) {
        return {
          reply: "Select a photo in Browse, then ask me to find similar photos.",
          tool: "describeMedia",
        };
      }
      return {
        reply: "Looking for similar photos.",
        tool: "describeMedia",
        findSimilar: true,
      };
    }
    case "list_people": {
      if (!caps.tools.listLibrary) {
        return { reply: "List people is turned off in Settings.", tool: "chat" };
      }
      return { reply: "People in this library:", tool: "listLibrary", listKind: "people" };
    }
    case "list_locations": {
      if (!caps.tools.listLibrary) {
        return { reply: "List locations is turned off in Settings.", tool: "chat" };
      }
      return { reply: "Library locations:", tool: "listLibrary", listKind: "locations" };
    }
    case "generate_image": {
      if (!caps.image || !caps.tools.generateMedia) {
        return { reply: "Image generation is turned off in Settings.", tool: "chat" };
      }
      const prompt = stringArg(args.prompt) || "Generate an image";
      return {
        reply: "I'll start an image. It stays out of the library until you save it.",
        tool: "generateMedia",
        generation: { mode: "image", prompt, useSelected: false },
      };
    }
    case "edit_selected_image": {
      if (!caps.image || !caps.tools.generateMedia) {
        return { reply: "Image generation is turned off in Settings.", tool: "chat" };
      }
      if (!hasImageTarget) {
        return {
          reply: "Select a photo in Browse, then ask me to edit or modify it.",
          tool: "generateMedia",
        };
      }
      const prompt = stringArg(args.prompt) || "Edit the selected photo";
      return {
        reply:
          "I'll edit the selected photo with your image settings. It stays out of the library until you save it.",
        tool: "generateMedia",
        generation: { mode: "image", prompt, useSelected: true },
      };
    }
    case "enhance_photo": {
      if (!caps.image || !caps.tools.generateMedia) {
        return { reply: "Image generation is turned off in Settings.", tool: "chat" };
      }
      const primaryFileId = resolvePrimaryFileId(stringArg(args.primaryFileId));
      if (!primaryFileId) {
        const named = (opts.selectedMedia || [])
          .slice(0, 6)
          .map((m) => `${m.name} (${m.id})`)
          .join(", ");
        return {
          reply: named
            ? `Which photo should I enhance? Selected: ${named}.`
            : "Tell me which photo to enhance, or select one in Browse.",
          tool: "generateMedia",
        };
      }
      const sourcesRaw = Array.isArray(args.sources) ? args.sources : [];
      const sources = sourcesRaw
        .map((s) => {
          if (!s || typeof s !== "object") return null;
          const row = s as { fileId?: unknown; instruction?: unknown };
          const fileId = stringArg(row.fileId);
          const instruction = stringArg(row.instruction);
          if (!fileId || !instruction) return null;
          return { fileId, instruction };
        })
        .filter((s): s is { fileId: string; instruction: string } => Boolean(s))
        .slice(0, 2);
      const prompt = stringArg(args.prompt);
      return {
        reply: sources.length
          ? "I'll enhance that photo using the source images you named."
          : "I'll enhance that photo.",
        tool: "generateMedia",
        generation: {
          mode: "image",
          prompt: prompt || "Enhance the photo",
          action: "enhance",
          primaryFileId,
          sources,
        },
      };
    }
    case "swap_face": {
      if (!caps.image || !caps.tools.generateMedia) {
        return { reply: "Image generation is turned off in Settings.", tool: "chat" };
      }
      const targetFileId = resolvePrimaryFileId(stringArg(args.targetFileId));
      const faceFileId = stringArg(args.faceFileId);
      if (!targetFileId || !faceFileId) {
        return {
          reply: "Face swap needs a target photo or video and a face reference photo.",
          tool: "generateMedia",
        };
      }
      const faceId = stringArg(args.faceId) || undefined;
      return {
        reply: "I'll swap that face onto the target.",
        tool: "generateMedia",
        generation: {
          mode: "image",
          prompt: "Face swap",
          action: "swap",
          primaryFileId: targetFileId,
          faceFileId,
          faceId,
        },
      };
    }
    case "generate_video": {
      if (!caps.video || !caps.tools.generateMedia) {
        return { reply: "Video generation is turned off in Settings.", tool: "chat" };
      }
      const prompt = stringArg(args.prompt) || "Generate a video";
      return {
        reply: "I'll start a video. It stays out of the library until you save it.",
        tool: "generateMedia",
        generation: { mode: "video", prompt },
      };
    }
    case "animate_selected": {
      if (!caps.video || !caps.tools.generateMedia) {
        return { reply: "Video generation is turned off in Settings.", tool: "chat" };
      }
      if (!hasImageTarget) {
        return {
          reply: "Select a photo in Browse, then ask me to animate it.",
          tool: "generateMedia",
        };
      }
      const prompt = stringArg(args.prompt) || "Animate the selected photo";
      return {
        reply:
          "I'll animate the selected photo with your video settings. It stays out of the library until you save it.",
        tool: "generateMedia",
        generation: { mode: "video", prompt, useSelected: true },
      };
    }
    case "animate_last_image": {
      if (!caps.video || !caps.tools.generateMedia) {
        return { reply: "Video generation is turned off in Settings.", tool: "chat" };
      }
      return {
        reply:
          "I'll animate the last image from this session. It stays out of the library until you save it.",
        tool: "generateMedia",
        generation: {
          mode: "video",
          prompt: "Animate the last generated image",
          useLastGenerated: true,
        },
      };
    }
    case "propose_organize":
      return proposeAction(caps, "organize", "Organize into year and month folders");
    case "propose_duplicate_scan":
      return proposeAction(caps, "duplicates", "Scan for duplicate files");
    case "propose_analyze":
      return proposeAction(caps, "analyze", "Analyze this location");
    default:
      return {
        reply: `I don't know how to run “${name}”. Try rephrasing your request.`,
        tool: "chat",
      };
  }
}

function proposeAction(
  caps: AssistantCapabilities,
  action: "organize" | "duplicates" | "analyze",
  label: string,
): AssistantChatResponse {
  if (!caps.tools.libraryAction) {
    return { reply: "Library actions are turned off in Settings.", tool: "chat" };
  }
  return {
    reply: caps.confirmDestructive
      ? "That needs confirmation before it runs."
      : `Starting: ${label}.`,
    tool: "libraryAction",
    confirmAction: { id: newId(), label, action },
  };
}

function stringArg(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function filterFromToolArgs(args: Record<string, unknown>, locationId?: string): QueryFilter {
  const filter: QueryFilter = {};
  const text = stringArg(args.text);
  if (text) filter.text = text;

  const kind = stringArg(args.kind);
  if (kind === "photo" || kind === "video" || kind === "audio" || kind === "any") {
    filter.kind = kind;
  }

  const person = stringArg(args.person);
  if (person) filter.peopleAny = [titleName(person)];

  const excludePerson = stringArg(args.excludePerson);
  if (excludePerson) filter.peopleExclude = [titleName(excludePerson)];

  const rating = numberArg(args.rating);
  if (rating != null && rating >= 1 && rating <= 5) {
    filter.ratingMin = Math.round(rating);
    filter.ratingMax = Math.round(rating);
  }

  const year = numberArg(args.year);
  if (year != null && year >= 1900 && year <= 2100) {
    const y = Math.round(year);
    filter.dateFrom = Date.UTC(y, 0, 1);
    filter.dateTo = Date.UTC(y, 11, 31, 23, 59, 59, 999);
  }

  if (typeof args.hasFaces === "boolean") filter.hasFaces = args.hasFaces;
  if (locationId) filter.locationId = locationId;
  return filter;
}

function numberArg(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

function titleName(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}
