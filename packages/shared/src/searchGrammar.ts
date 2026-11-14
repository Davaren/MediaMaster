import type { MediaKind } from "./mediaKinds.js";
import type { QueryFilter } from "./types.js";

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
  if (/^alone$/.test(lower)) return { alone: true, hasFaces: true };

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

  const withoutPerson = [...text.matchAll(/\bwithout\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/g)].map(
    (m) => m[1]!,
  );
  if (withoutPerson.length) filter.peopleExclude = withoutPerson;

  const ofPeople = [...text.matchAll(/\b(?:photos?|images?|pictures?)\s+of\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/g)].map(
    (m) => m[1]!,
  );
  if (ofPeople.length) filter.peopleAny = ofPeople;

  if (/\balone\b/.test(lower)) {
    filter.alone = true;
    filter.hasFaces = true;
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
    .replace(/\bwithout\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?/g, "")
    .replace(/\b(?:photos?|images?|pictures?)\s+of\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?/g, "")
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
