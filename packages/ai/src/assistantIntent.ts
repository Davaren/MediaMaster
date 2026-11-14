import {
  DEFAULT_ASSISTANT_CAPABILITIES,
  newId,
  parseSearchHub,
  type AssistantCapabilities,
  type AssistantChatResponse,
  type QueryFilter,
} from "@mediamaster/shared";

const REFUSAL = "I can't help with sexual content involving minors.";

export function routeAssistant(
  message: string,
  capabilities: AssistantCapabilities = DEFAULT_ASSISTANT_CAPABILITIES,
  opts: { now?: Date; selectedIds?: string[] } = {},
): AssistantChatResponse {
  const text = message.trim();
  const lower = text.toLowerCase();
  const caps = capabilities;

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

  if (/\banimate\b/.test(lower) && /\blast\b/.test(lower)) {
    return generation(caps, "video", text, true);
  }

  if (/\banimate\b/.test(lower)) {
    return libraryAction(caps, "animate", "Animate the selected photo", text);
  }

  if (isVideoPrompt(lower)) {
    return generation(caps, "video", text, false);
  }
  if (isImagePrompt(lower)) {
    return generation(caps, "image", text, false);
  }

  if (/\borganiz/.test(lower)) {
    return libraryAction(caps, "organize", "Organize into year and month folders", text);
  }
  if (/\bduplicat/.test(lower)) {
    return libraryAction(caps, "duplicates", "Scan for duplicate files", text);
  }
  if (/\b(analy[sz]e|analysis)\b/.test(lower)) {
    return libraryAction(caps, "analyze", "Analyze the library", text);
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
    const filter = libraryFilter(text, opts.now ?? new Date());
    if (count || Object.keys(filter).length > 0) {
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

function generation(
  caps: AssistantCapabilities,
  mode: "image" | "video",
  prompt: string,
  useLastGenerated: boolean,
): AssistantChatResponse {
  if (!caps.tools.generateMedia) return toolOff(mode === "video" ? "Video generation" : "Image generation");
  if (mode === "video" && !caps.video) return toolOff("Video generation");
  if (mode === "image" && !caps.image) return toolOff("Image generation");
  const reply = useLastGenerated
    ? "I'll animate the last image from this session. It stays out of the library until you save it."
    : mode === "video"
      ? "I'll start a video. It stays out of the library until you save it."
      : "I'll start an image. It stays out of the library until you save it.";
  return {
    reply,
    tool: "generateMedia",
    generation: { mode, prompt, useLastGenerated },
  };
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

export function libraryFilter(message: string, now: Date): QueryFilter {
  const lower = message.toLowerCase();
  let working = message
    .replace(/\bhow many\b/gi, " ")
    .replace(/\bdo i have\b/gi, " ")
    .replace(/\bcount\b/gi, " ")
    .replace(/[?!.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const filter = parseSearchHub(working, now);

  if (/\blast year\b/.test(lower)) {
    const y = now.getUTCFullYear() - 1;
    filter.dateFrom = Date.UTC(y, 0, 1);
    filter.dateTo = Date.UTC(y, 11, 31, 23, 59, 59, 999);
  }

  const rated = lower.match(/\brated\s+([1-5])\b/);
  if (rated && filter.ratingMin === undefined) {
    filter.ratingMin = Number(rated[1]);
    filter.ratingMax = Number(rated[1]);
  }

  const ofPerson = message.match(
    /\b(?:photos?|images?|pictures?|videos?)\s+of\s+([A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*)?)/,
  );
  if (ofPerson) filter.peopleAny = [titleName(ofPerson[1]!)];

  const withoutPerson = message.match(
    /\bwithout\s+([A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*)?)/,
  );
  if (withoutPerson) filter.peopleExclude = [titleName(withoutPerson[1]!)];

  if (/\b(photos?|pictures?|images?)\b/.test(lower) && filter.kind !== "video") filter.kind = "photo";
  if (/\bvideos?\b/.test(lower)) filter.kind = "video";
  if (/\bwith faces\b|\bpictures with faces\b|\bhas faces\b/.test(lower)) filter.hasFaces = true;

  if (filter.text) {
    const cleaned = filter.text
      .replace(/^(please\s+)?(show|find|search(?: for)?|get)\s+/i, "")
      .replace(/\b(photos?|pictures?|images?|videos?|clips?)\b/gi, "")
      .replace(/\bof\s+[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*)?/g, "")
      .replace(/\bwithout\s+[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*)?/gi, "")
      .replace(/\brated\s+[1-5]\b/gi, "")
      .replace(/\b(from|in|last)\s+(year|20\d{2})\b/gi, "")
      .replace(/\b(with faces|has faces|do i have|in my library|me)\b/gi, "")
      .replace(/[?!.]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned || /^(from|in|of|show|find|the|my)$/i.test(cleaned)) delete filter.text;
    else filter.text = cleaned;
  }

  return filter;
}

function titleName(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}
