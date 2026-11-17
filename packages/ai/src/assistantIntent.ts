import {
  DEFAULT_ASSISTANT_CAPABILITIES,
  libraryFilter,
  newId,
  type AssistantCapabilities,
  type AssistantChatResponse,
  type AssistantSelectedMedia,
  type SearchPerson,
} from "@mediamaster/shared";

export { libraryFilter };

const REFUSAL = "I can't help with sexual content involving minors.";

export function routeAssistant(
  message: string,
  capabilities: AssistantCapabilities = DEFAULT_ASSISTANT_CAPABILITIES,
  opts: {
    now?: Date;
    selectedIds?: string[];
    selectedMedia?: AssistantSelectedMedia[];
    locationId?: string;
    hasImageTarget?: boolean;
    people?: SearchPerson[];
    primaryPersonId?: string;
    familyAliases?: Record<string, string>;
  } = {},
): AssistantChatResponse {
  const text = message.trim();
  const lower = text.toLowerCase();
  const caps = capabilities;
  const selectedCount = opts.selectedIds?.length ?? 0;
  const hasImageTarget = Boolean(opts.hasImageTarget) || selectedCount > 0;

  if (!caps.enabled) {
    return {
      reply: "The assistant is turned off for this profile. Turn it on in Settings.",
      tool: "unavailable",
      unavailable: true,
    };
  }

  if (isDisallowed(lower)) {
    return { reply: REFUSAL, tool: "chat" };
  }

  if (isSelectionQuery(lower)) {
    return selectionStatus(opts.selectedMedia, opts.selectedIds);
  }

  if (/\banimate\b/.test(lower) && /\blast\b/.test(lower)) {
    return generation(caps, "video", text, { useLastGenerated: true });
  }

  if (/\banimate\b/.test(lower)) {
    if (!hasImageTarget) {
      return {
        reply: "Select a photo in Browse, then ask me to animate it.",
        tool: "generateMedia",
      };
    }
    return generation(caps, "video", cleanEditPrompt(text) || "Animate the selected photo", {
      useSelected: true,
    });
  }

  if (isEditSelectedPrompt(lower, hasImageTarget)) {
    if (!hasImageTarget) {
      return {
        reply: "Select a photo in Browse, then ask me to edit or modify it.",
        tool: "generateMedia",
      };
    }
    return generation(caps, "image", cleanEditPrompt(text) || text, { useSelected: true });
  }

  if (isVideoPrompt(lower)) {
    return generation(caps, "video", text);
  }
  if (isImagePrompt(lower)) {
    const useSelected =
      hasImageTarget && /\b(this|these|selected|selection|reference)\b/.test(lower);
    return generation(caps, "image", text, { useSelected });
  }

  if (/\borganiz/.test(lower)) {
    return libraryAction(caps, "organize", "Organize into year and month folders", text);
  }
  if (/\bduplicat/.test(lower)) {
    return libraryAction(caps, "duplicates", "Scan for duplicate files", text);
  }
  if (/\b(analy[sz]e|analysis)\b/.test(lower)) {
    return libraryAction(caps, "analyze", "Analyze this location", text);
  }

  if (
    (/\b(list|show|who)\b/.test(lower) && /\bpeople\b/.test(lower)) ||
    /^(people|who is in (my|the) library)/.test(lower)
  ) {
    if (!caps.tools.listLibrary) return toolOff("List people");
    return {
      reply: "People in this library:",
      tool: "listLibrary",
    };
  }

  if (/\b(list|show)\b/.test(lower) && /\b(locations?|folders?)\b/.test(lower)) {
    if (!caps.tools.listLibrary) return toolOff("List locations");
    return {
      reply: "Library locations:",
      tool: "listLibrary",
    };
  }

  if (/\b(describe|caption|what is this|what's this|similar)\b/.test(lower)) {
    if (!caps.tools.describeMedia) return toolOff("Describe media");
    const selected = opts.selectedIds?.length ?? 0;
    if (!selected) {
      return {
        reply: "Select a photo in Browse, then ask me to describe it or find similar photos.",
        tool: "describeMedia",
      };
    }
    return {
      reply: selected === 1 ? "Here is the selected item." : `Here are ${selected} selected items.`,
      tool: "describeMedia",
    };
  }

  const count = /\bhow many\b|\bcount\b/.test(lower);
  // Only treat as library search when the user clearly asked about the library.
  // Avoid false positives from place-phrase parsing ("in one short sentence").
  if (count || isLibraryIntent(lower)) {
    const filter = libraryFilter(text, {
      now: opts.now ?? new Date(),
      people: opts.people,
      primaryPersonId: opts.primaryPersonId,
      familyAliases: opts.familyAliases,
    });
    if (count || Object.keys(filter).length > 0) {
      if (opts.locationId && !filter.locationId) filter.locationId = opts.locationId;
      if (!caps.search || !caps.tools.queryLibrary) return toolOff("Library search");
      return {
        reply: count ? "Counting matching items." : "I parsed that into library filters.",
        tool: "queryLibrary",
        filter,
        navigateFilter: true,
      };
    }
  }

  if (!caps.chat) {
    return {
      reply: "Chat is turned off. Library search, generation, and confirmed actions still follow your Settings toggles.",
      tool: "chat",
    };
  }

  const hasChatEndpoint = Boolean(caps.chatUrl?.trim());
  return {
    reply: hasChatEndpoint
      ? "Thinking…"
      : "Library search is available without a chat model. Add an OpenAI-compatible chat endpoint in Settings for conversational replies.",
    tool: "chat",
  };
}

/** Questions about what is selected in Browse — not describe/animate/edit/search. */
export function isSelectionQuery(lower: string): boolean {
  if (
    /\b(describe|caption|similar|animate|edit|modify|change|transform|organiz|duplicat|analy[sz]e)\b/.test(
      lower,
    )
  ) {
    return false;
  }
  if (/\b(current|my)\s+selection\b/.test(lower)) return true;
  if (/\b(currently\s+)?selected\b/.test(lower) && /\b(what|which|tell|list|show|is|are|currently)\b/.test(lower)) {
    return true;
  }
  return /\bwhat\b[\s\S]{0,80}\b(selected|selection)\b/.test(lower);
}

function selectionStatus(
  selectedMedia?: AssistantSelectedMedia[],
  selectedIds?: string[],
): AssistantChatResponse {
  const fromMedia = (selectedMedia ?? []).filter((m) => m?.id);
  const ids = selectedIds?.filter(Boolean) ?? [];
  const items: AssistantSelectedMedia[] =
    fromMedia.length > 0
      ? fromMedia
      : ids.map((id) => ({ id, name: id, kind: "item", caption: null, captureTime: null }));

  if (!items.length) {
    return {
      reply: "Nothing is selected in Browse right now. Select one or more items there, then ask again.",
      tool: "chat",
      resultCount: 0,
      sampleIds: [],
    };
  }

  const word =
    items.length === 1
      ? items[0]!.kind === "video"
        ? "video"
        : items[0]!.kind === "audio"
          ? "audio file"
          : items[0]!.kind === "photo"
            ? "photo"
            : "item"
      : "items";
  return {
    reply: items.length === 1 ? `Selected 1 ${word}.` : `Selected ${items.length} ${word}.`,
    tool: "chat",
    resultCount: items.length,
    sampleIds: items.slice(0, 6).map((m) => m.id),
  };
}

function generation(
  caps: AssistantCapabilities,
  mode: "image" | "video",
  prompt: string,
  opts: { useLastGenerated?: boolean; useSelected?: boolean } = {},
): AssistantChatResponse {
  if (!caps.tools.generateMedia) return toolOff(mode === "video" ? "Video generation" : "Image generation");
  if (mode === "video" && !caps.video) return toolOff("Video generation");
  if (mode === "image" && !caps.image) return toolOff("Image generation");
  const useLastGenerated = Boolean(opts.useLastGenerated);
  const useSelected = Boolean(opts.useSelected);
  const reply = useLastGenerated
    ? "I'll animate the last image from this session. It stays out of the library until you save it."
    : useSelected && mode === "image"
      ? "I'll edit the selected photo with your image settings. It stays out of the library until you save it."
      : useSelected && mode === "video"
        ? "I'll animate the selected photo with your video settings. It stays out of the library until you save it."
        : mode === "video"
          ? "I'll start a video. It stays out of the library until you save it."
          : "I'll start an image. It stays out of the library until you save it.";
  return {
    reply,
    tool: "generateMedia",
    generation: { mode, prompt, useLastGenerated, useSelected },
  };
}

/** Edit / modify the Browse selection with image-generation settings. */
export function isEditSelectedPrompt(lower: string, hasSelection = false): boolean {
  if (/\banimate\b/.test(lower)) return false;
  if (isVideoPrompt(lower)) return false;

  const referencesSelection =
    /\b(this|these|it)\b/.test(lower) ||
    /\bselected\b/.test(lower) ||
    /\bselection\b/.test(lower) ||
    /\bthe (photo|image|picture)\b/.test(lower);

  const editVerb =
    /\b(edit|modify|change|transform|restyle|recolor|redraw|remix|inpaint|update)\b/.test(lower) ||
    /\b(make|turn|convert)\b[\s\S]{0,80}\b(into|look like|as if|to look|to be)\b/.test(lower) ||
    /\b(remove|add|replace)\b[\s\S]{0,48}\b(background|sky|person|people|face|object|text|watermark|clothing|clothes|outfit)\b/.test(
      lower,
    );

  // With a Browse selection, "change clothing to white" counts even without saying "this/selected".
  const appearanceSubject =
    /\b(clothing|clothes|outfit|shirt|dress|jacket|coat|pants|skirt|hat|hair|eyes|skin|background|sky|water|grass|car|color|colour)\b/.test(
      lower,
    ) ||
    /\b(white|black|red|blue|green|yellow|pink|purple|orange|brown|gray|grey|blonde|silver|gold)\b/.test(
      lower,
    ) ||
    /\b(change|make|turn|recolor|paint|dye|swap)\b[\s\S]{0,80}\b(to|into)\b/.test(lower);

  if (referencesSelection && editVerb) return true;
  if (hasSelection && editVerb && appearanceSubject) return true;
  return false;
}

/** Keep the creative instruction; drop boilerplate “edit the selected photo”. */
export function cleanEditPrompt(text: string): string {
  return text
    .replace(
      /^(please\s+)?(can you\s+)?(edit|modify|change|transform|restyle|recolor|redraw|remix|update)\s+(the\s+)?(selected\s+)?(photo|image|picture|this|it)\s*(to|so that|and)?\s*/i,
      "",
    )
    .replace(
      /^(please\s+)?(can you\s+)?(make|turn|convert)\s+(the\s+)?(selected\s+)?(photo|image|picture|this|it)\s*/i,
      "",
    )
    .replace(/^(please\s+)?(can you\s+)?animate\s+(the\s+)?(selected\s+)?(photo|image|picture|this|it)\s*/i, "")
    .trim();
}

function libraryAction(
  caps: AssistantCapabilities,
  action: "animate" | "organize" | "duplicates" | "analyze",
  label: string,
  message: string,
): AssistantChatResponse {
  if (action === "animate") {
    if (!caps.tools.generateMedia || !caps.video) return toolOff("Video generation");
  } else if (!caps.tools.libraryAction) {
    return toolOff("Library actions");
  }
  return {
    reply: caps.confirmDestructive
      ? "That needs confirmation before it runs."
      : `Starting: ${label}.`,
    tool: action === "animate" ? "generateMedia" : "libraryAction",
    confirmAction: { id: newId(), label: label || message.slice(0, 80), action },
  };
}

function toolOff(name: string): AssistantChatResponse {
  return { reply: `${name} is turned off in Settings.`, tool: "chat" };
}

function isLibraryIntent(lower: string): boolean {
  return (
    /\b(show|find|search|get|how many|count)\b/.test(lower) ||
    /\b(photos?|pictures?|images?|videos?|clips?|albums?)\b/.test(lower) ||
    /\brated\b/.test(lower) ||
    /\b(with faces|has faces)\b/.test(lower) ||
    /\bwithout\b/.test(lower) ||
    /\blast year\b/.test(lower) ||
    /\bfrom 20\d{2}\b/.test(lower) ||
    /\bin (january|february|march|april|may|june|july|august|september|october|november|december)\b/.test(
      lower,
    )
  );
}

function isVideoPrompt(lower: string): boolean {
  return /\b(generate|create|make)\b/.test(lower) && /\b(video|clip)\b/.test(lower);
}

function isImagePrompt(lower: string): boolean {
  return (
    /\b(generate|create|draw|paint|make)\b/.test(lower) &&
    /\b(image|picture|photo|portrait)\b/.test(lower) &&
    !/\banimate\b/.test(lower)
  );
}

function isDisallowed(lower: string): boolean {
  const minor = /\b(child|children|minor|minors|underage|preteen|loli|shota)\b/.test(lower);
  const sexual = /\b(nude|naked|sex|nsfw|porn|explicit)\b/.test(lower);
  return minor && sexual;
}
