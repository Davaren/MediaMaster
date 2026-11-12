import type { MediaKind } from "./mediaKinds.js";
import type { QueryFilter } from "./types.js";

/** Deterministic Search Hub grammar (Assumption Q30). */
export function parseSearchHub(input: string, now = new Date()): QueryFilter {
  const text = input.trim();
  if (!text) return {};

  const filter: QueryFilter = {};
  const lower = text.toLowerCase();

  // Preset-like phrases
  if (/^photos?$/.test(lower)) return { kind: "photo" };
  if (/^videos?$/.test(lower)) return { kind: "video" };
  if (/^(music|audio)$/.test(lower)) return { kind: "audio" };
  if (/^recent\s*20$/.test(lower)) return { mostRecentN: 20, sort: "newest" };
  if (/^recent\s*50$/.test(lower)) return { mostRecentN: 50, sort: "newest" };
  if (/^nsfw\s*only$/.test(lower)) return { nsfwMode: "only" };
  if (/^has\s*faces?$/.test(lower)) return { text: "has faces" }; // faces land in Phase 8; keep parseable
  if (/^camera\s*roll$/.test(lower)) return { kind: "photo", text: "camera" };
  if (/^messages?$/.test(lower)) return { text: "messages" };
  if (/^backup\s*music$/.test(lower)) return { kind: "audio", text: "backup" };
  if (/^archived?$/.test(lower)) return { archived: "only" };

  // kind:
  const kindMatch = lower.match(/\b(kind|type):\s*(photo|video|audio)\b/);
  if (kindMatch) filter.kind = kindMatch[2] as MediaKind;

  // rating:>=N / rating:N / rating >= N
  const ratingGe = lower.match(/\brating\s*:?\s*>=\s*([1-5])\b/);
  if (ratingGe) filter.ratingMin = Number(ratingGe[1]);
  const ratingEq = lower.match(/\brating\s*[:=]\s*([1-5])\b/);
  if (ratingEq && filter.ratingMin === undefined) {
    filter.ratingMin = Number(ratingEq[1]);
    filter.ratingMax = Number(ratingEq[1]);
  }

  // tag:foo
  const tags = [...lower.matchAll(/\btag:([a-z0-9_-]+)\b/g)].map((m) => m[1]);
  if (tags.length) filter.tagsAny = tags;

  // geo / map
  if (/\b(has\s*gps|has\s*geo|on\s*map)\b/.test(lower)) filter.hasGeo = true;

  // holidays (US, Assumption Q30)
  const year = now.getUTCFullYear();
  const holiday = holidayRange(lower, year);
  if (holiday) {
    filter.dateFrom = holiday.from;
    filter.dateTo = holiday.to;
  }

  // year:2020
  const yearMatch = lower.match(/\byear:(\d{4})\b/);
  if (yearMatch) {
    const y = Number(yearMatch[1]);
    filter.dateFrom = Date.UTC(y, 0, 1);
    filter.dateTo = Date.UTC(y, 11, 31, 23, 59, 59, 999);
  }

  // leftover free text (strip operators)
  let free = text
    .replace(/\b(kind|type):\s*(photo|video|audio)\b/gi, "")
    .replace(/\brating\s*:?\s*>=\s*[1-5]\b/gi, "")
    .replace(/\brating\s*[:=]\s*[1-5]\b/gi, "")
    .replace(/\btag:[a-z0-9_-]+\b/gi, "")
    .replace(/\byear:\d{4}\b/gi, "")
    .replace(/\b(has\s*gps|has\s*geo|on\s*map)\b/gi, "")
    .replace(
      /\b(new\s*year'?s(\s*day)?|independence\s*day|halloween|thanksgiving|christmas)\b/gi,
      "",
    )
    .trim();
  if (free) filter.text = free;

  return filter;
}

export const SEARCH_PRESETS: Array<{ id: string; label: string; filter: QueryFilter }> = [
  { id: "photos", label: "Photos", filter: { kind: "photo" } },
  { id: "videos", label: "Videos", filter: { kind: "video" } },
  { id: "music", label: "Music", filter: { kind: "audio" } },
  { id: "camera", label: "Camera roll", filter: { kind: "photo" } },
  { id: "messages", label: "Messages", filter: { text: "messages" } },
  { id: "backup-music", label: "Backup music", filter: { kind: "audio", text: "backup" } },
  { id: "faces", label: "Has faces", filter: { text: "has faces" } },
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
    // fourth Thursday of November (US)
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
