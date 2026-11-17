import type { MediaKind } from "./mediaKinds.js";
import type { QueryFilter } from "./types.js";
import {
  librarySearchStateToQueryFilter,
  parseLibrarySearchInput,
  type SearchPerson,
} from "./librarySearch/index.js";

export type LibraryFilterOptions = {
  people?: SearchPerson[];
  primaryPersonId?: string;
  familyAliases?: Record<string, string>;
  now?: Date;
};

/** Deterministic Search Hub grammar (Assumption Q30 / spec §6.3). */
export function parseSearchHub(input: string, now = new Date()): QueryFilter {
  const text = input.trim();
  if (!text) return {};

  const filter: QueryFilter = {};
  const lower = text.toLowerCase();

  if (/^photos?$/.test(lower)) return { kind: "photo" };
  if (/^videos?$/.test(lower)) return { kind: "video" };
  if (/^(music|audio)$/.test(lower)) return { kind: "audio" };
  if (/^recent\s*20$/.test(lower)) return { mostRecentN: 20, sort: "newest" };
  if (/^recent\s*50$/.test(lower)) return { mostRecentN: 50, sort: "newest" };
  if (/^nsfw\s*only$/.test(lower)) return { nsfwMode: "only" };
  if (/^has\s*faces?$/.test(lower)) return { hasFaces: true };
  if (/^edited(\s*only)?$/.test(lower)) return { editedOnly: true };
  if (/^camera\s*roll$/.test(lower)) return { kind: "photo", backupSource: "camera" };
  if (/^messages?$/.test(lower)) return { backupSource: "messages" };
  if (/^backup\s*music$/.test(lower)) return { kind: "audio", backupSource: "music" };
  if (/^archived?$/.test(lower)) return { archived: "only" };
  if (/^alone$/.test(lower)) return { alone: true, hasFaces: true, mappedPeopleCount: 1 };

  if (/\bhide\s*nsfw\b/.test(lower)) filter.nsfwMode = "exclude";
  if (/\bnsfw\s*only\b/.test(lower)) filter.nsfwMode = "only";

  const kindMatch = lower.match(/\b(kind|type):\s*(photo|video|audio)\b/);
  if (kindMatch) filter.kind = kindMatch[2] as MediaKind;
  if (/\bvideos?\b/.test(lower) && !filter.kind) {
    if (/\bfrom\b|\bin\b|\bof\b|20\d{2}/.test(lower) || /videos?\s+from/.test(lower)) {
      filter.kind = "video";
    }
  }

  if (/\brating\s*-?\s*desc\b|\bhighest\s*rated\b/.test(lower)) filter.sort = "rating-desc";

  const ratingGe = lower.match(/\brating\s*:?\s*>=\s*([1-5])\b/);
  if (ratingGe) filter.ratingMin = Number(ratingGe[1]);
  const ratingEq = lower.match(/\brating\s*[:=]\s*([1-5])\b/);
  if (ratingEq && filter.ratingMin === undefined) {
    filter.ratingMin = Number(ratingEq[1]);
    filter.ratingMax = Number(ratingEq[1]);
  }

  const tags = [...lower.matchAll(/\btag:([a-z0-9_-]+)\b/g)].map((m) => m[1]);
  if (tags.length) filter.tagsAny = tags;

  if (/\b(has\s*gps|has\s*geo|on\s*map|with\s*location)\b/.test(lower)) filter.hasGeo = true;
  if (/\b(no\s*location|without\s*gps|no\s*gps)\b/.test(lower)) filter.hasGeo = false;

  const inPlace = lower.match(/\bin\s+([a-z][a-z\s-]{1,40})$/) || lower.match(/\bin\s+([a-z][a-z-]+)\b/);
  if (inPlace && !/in\s+the\b/.test(lower)) {
    filter.placeQuery = inPlace[1]!.trim();
    filter.placeCity = inPlace[1]!.trim();
  }

  if (/\balone\b/.test(lower)) {
    filter.alone = true;
    filter.hasFaces = true;
    filter.mappedPeopleCount = 1;
  }
  if (/\bhas\s*faces?\b/.test(lower)) filter.hasFaces = true;
  if (/\bedited\b/.test(lower)) filter.editedOnly = true;

  const year = now.getUTCFullYear();
  const holiday = holidayRange(lower, year);
  if (holiday) {
    filter.dateFrom = holiday.from;
    filter.dateTo = holiday.to;
  }

  const yearMatch = lower.match(/\byear:(\d{4})\b/) || lower.match(/\b(?:from|in)\s+(20\d{2})\b/);
  if (yearMatch) {
    const y = Number(yearMatch[1]);
    filter.dateFrom = Date.UTC(y, 0, 1);
    filter.dateTo = Date.UTC(y, 11, 31, 23, 59, 59, 999);
  }

  let free = text
    .replace(/\b(kind|type):\s*(photo|video|audio)\b/gi, "")
    .replace(/\brating\s*:?\s*>=\s*[1-5]\b/gi, "")
    .replace(/\brating\s*[:=]\s*[1-5]\b/gi, "")
    .replace(/\brating\s*-?\s*desc\b/gi, "")
    .replace(/\btag:[a-z0-9_-]+\b/gi, "")
    .replace(/\byear:\d{4}\b/gi, "")
    .replace(/\b(has\s*gps|has\s*geo|on\s*map|with\s*location|no\s*location|without\s*gps|no\s*gps)\b/gi, "")
    .replace(/\b(has\s*faces?|alone|edited(\s*only)?|hide\s*nsfw|nsfw\s*only)\b/gi, "")
    .replace(/\bin\s+[a-z][a-z\s-]{1,40}/gi, "")
    .replace(
      /\b(new\s*year'?s(\s*day)?|independence\s*day|halloween|thanksgiving|christmas)\b/gi,
      "",
    )
    .replace(/\b(from|in)\s+20\d{2}\b/gi, "")
    .replace(/\bvideos?\b/gi, "")
    .trim();
  if (free) filter.text = free;

  return filter;
}

/**
 * Natural-language library search → QueryFilter.
 * Uses MediaManager-parity parseLibrarySearchInput, then fills gaps from the hub grammar.
 */
export function libraryFilter(
  message: string,
  nowOrOpts: Date | LibraryFilterOptions = new Date(),
  maybeOpts?: LibraryFilterOptions,
): QueryFilter {
  const opts: LibraryFilterOptions =
    nowOrOpts instanceof Date
      ? { ...(maybeOpts ?? {}), now: nowOrOpts }
      : { ...nowOrOpts };
  const now = opts.now ?? new Date();
  const people = opts.people ?? [];

  const state = parseLibrarySearchInput(message, {
    people,
    primaryPersonId: opts.primaryPersonId,
    familyAliases: opts.familyAliases,
  });
  const fromNl = librarySearchStateToQueryFilter(state, people);
  const hub = parseSearchHub(message, now);

  return mergeFilters(fromNl, hub, message, now);
}

/** True for "photos of X" / "with" / "featuring" — people-only, not broad text OR. */
export function isExplicitPersonQuery(message: string): boolean {
  return (
    /\b(?:photos?|pictures?|images?|videos?|selfies?|audio|music|songs?)\s+(?:of|with|featuring)\b/i.test(
      message,
    ) || /\b(?:music|songs?)\s+from\b/i.test(message)
  );
}

function mergeFilters(
  primary: QueryFilter,
  hub: QueryFilter,
  message: string,
  now: Date,
): QueryFilter {
  const filter: QueryFilter = { ...hub, ...primary };

  // Prefer resolved person IDs from NL person resolution.
  if (primary.personIds?.length) {
    filter.personIds = primary.personIds;
    filter.personMatch = primary.personMatch;
    if (primary.peopleAny) filter.peopleAny = primary.peopleAny;
    if (primary.peopleAll) filter.peopleAll = primary.peopleAll;
    // Explicit "photos of X" stays people-only. Bare "Barbie" keeps text for
    // person ∪ tag ∪ caption ∪ name broad search.
    if (isExplicitPersonQuery(message)) {
      delete filter.text;
    } else if (!filter.text?.trim()) {
      const fromPeople =
        primary.peopleAny?.[0] ||
        primary.peopleAll?.[0] ||
        message.trim();
      if (fromPeople) filter.text = fromPeople;
    }
  }

  if (primary.excludePersonIds?.length) {
    filter.excludePersonIds = primary.excludePersonIds;
    if (primary.peopleExclude) filter.peopleExclude = primary.peopleExclude;
  }

  if (primary.ratingMin === undefined && hub.ratingMin !== undefined) {
    filter.ratingMin = hub.ratingMin;
    filter.ratingMax = hub.ratingMax;
  }
  if (!primary.tagsAny?.length && !primary.tagsAll?.length && hub.tagsAny?.length) {
    filter.tagsAny = hub.tagsAny;
  }
  if (primary.dateFrom === undefined && hub.dateFrom !== undefined) {
    filter.dateFrom = hub.dateFrom;
    filter.dateTo = hub.dateTo;
  }
  if (primary.kind === undefined && hub.kind !== undefined) filter.kind = hub.kind;
  // Bare "photos/images" (without of/with) still imply photo kind — MediaManager parity for NL.
  if (
    filter.kind === undefined &&
    /\b(photos?|pictures?|images?)\b/i.test(message) &&
    !/\bvideos?\b/i.test(message)
  ) {
    filter.kind = "photo";
  }
  if (/\bvideos?\b/i.test(message) && filter.kind !== "audio") {
    filter.kind = "video";
  }
  if (primary.hasGeo === undefined && hub.hasGeo !== undefined) filter.hasGeo = hub.hasGeo;
  if (!primary.placeQuery && hub.placeQuery) {
    filter.placeQuery = hub.placeQuery;
    filter.placeCity = hub.placeCity;
  }
  if (primary.nsfwMode === undefined && hub.nsfwMode !== undefined) filter.nsfwMode = hub.nsfwMode;
  if (primary.hasFaces === undefined && hub.hasFaces) filter.hasFaces = true;
  if (primary.alone === undefined && hub.alone) {
    filter.alone = true;
    filter.mappedPeopleCount = hub.mappedPeopleCount ?? 1;
  }
  if (primary.editedOnly === undefined && hub.editedOnly) filter.editedOnly = true;
  if (primary.backupSource === undefined && hub.backupSource) filter.backupSource = hub.backupSource;
  if (primary.mostRecentN === undefined && hub.mostRecentN !== undefined) {
    filter.mostRecentN = hub.mostRecentN;
    filter.sort = hub.sort ?? filter.sort;
  }
  if (primary.sort === undefined && hub.sort) filter.sort = hub.sort;

  // Legacy NL cleanups when free text survived without person resolution.
  if (/\blast year\b/i.test(message) && filter.dateFrom === undefined) {
    const y = now.getUTCFullYear() - 1;
    filter.dateFrom = Date.UTC(y, 0, 1);
    filter.dateTo = Date.UTC(y, 11, 31, 23, 59, 59, 999);
  }

  if (filter.text) {
    const cleaned = filter.text
      .replace(/^(please\s+)?(show|find|search(?: for)?|get)\s+/i, "")
      .replace(/\bhow many\b/gi, " ")
      .replace(/\bdo i have\b/gi, " ")
      .replace(/\bcount\b/gi, " ")
      .replace(/\b(photos?|pictures?|images?|videos?|clips?)\b/gi, "")
      .replace(/\brated\s+[1-5]\b/gi, "")
      .replace(/\b(rank|rating)\s*\d\+?/gi, "")
      .replace(/\b(from|in|last)\s+(year|20\d{2})\b/gi, "")
      .replace(/\b(with faces|has faces|do i have|in my library|me)\b/gi, "")
      .replace(/[?!.]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned || /^(from|in|of|show|find|the|my|how|many)$/i.test(cleaned)) delete filter.text;
    else filter.text = cleaned;
  }

  // Drop disambiguation payload from browse filters unless a caller wants it.
  // Keep it on the object for Search Hub / assistant to surface.
  return filter;
}

export const SEARCH_PRESETS: Array<{ id: string; label: string; filter: QueryFilter }> = [
  { id: "photos", label: "Photos", filter: { kind: "photo" } },
  { id: "videos", label: "Videos", filter: { kind: "video" } },
  { id: "music", label: "Music", filter: { kind: "audio" } },
  { id: "camera", label: "Camera roll", filter: { kind: "photo", backupSource: "camera" } },
  { id: "messages", label: "Messages", filter: { backupSource: "messages" } },
  { id: "backup-music", label: "Backup music", filter: { kind: "audio", backupSource: "music" } },
  { id: "faces", label: "Has faces", filter: { hasFaces: true } },
  { id: "nsfw", label: "NSFW only", filter: { nsfwMode: "only" } },
  { id: "recent20", label: "Recent 20", filter: { mostRecentN: 20, sort: "newest" } },
  { id: "recent50", label: "Recent 50", filter: { mostRecentN: 50, sort: "newest" } },
];

function holidayRange(lower: string, year: number): { from: number; to: number } | null {
  if (/new\s*year'?s(\s*day)?/.test(lower)) {
    return { from: Date.UTC(year, 0, 1), to: Date.UTC(year, 0, 1, 23, 59, 59, 999) };
  }
  if (/independence\s*day/.test(lower)) {
    return { from: Date.UTC(year, 6, 4), to: Date.UTC(year, 6, 4, 23, 59, 59, 999) };
  }
  if (/halloween/.test(lower)) {
    return { from: Date.UTC(year, 9, 31), to: Date.UTC(year, 9, 31, 23, 59, 59, 999) };
  }
  if (/thanksgiving/.test(lower)) {
    const first = new Date(Date.UTC(year, 10, 1));
    const day = first.getUTCDay();
    const firstThu = 1 + ((4 - day + 7) % 7);
    const fourth = firstThu + 21;
    return {
      from: Date.UTC(year, 10, fourth),
      to: Date.UTC(year, 10, fourth, 23, 59, 59, 999),
    };
  }
  if (/christmas/.test(lower)) {
    return { from: Date.UTC(year, 11, 25), to: Date.UTC(year, 11, 25, 23, 59, 59, 999) };
  }
  return null;
}
