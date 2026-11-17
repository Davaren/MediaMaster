import { parseAgentDateRangeArgs, parseNaturalDatePhrase } from '../dateRangeQuery.js';
import type {
  SearchSessionHints,
  BackupSourceFilter,
  GroupBy,
  KindFilter,
  SearchPerson,
  SortMode,
} from './types.js';
import type { LibrarySearchState } from './librarySearchState.js';
import { defaultLibrarySearchState, hasActiveLibraryFilters } from './librarySearchState.js';
import { normalizeSearchInput } from './normalizeSearchInput.js';
import { parseMappedPeopleCountIntent } from './parseMappedPeopleCountIntent.js';
import { parseMultiPersonClause } from './parseMultiPersonClause.js';
import { parsePersonExcludeClause } from './parsePersonExcludeClause.js';
import { parsePlaceIntent } from './parsePlaceIntent.js';
import { parseRatingIntent } from './parseRatingIntent.js';
import { parseTagCaptionIntent } from './parseTagCaptionIntent.js';
import { parseResultLimit } from './parseResultLimit.js';
import { parsePetTerms, resolveRelationTerms } from './resolveRelationTerms.js';
import {
  extractPersonIdsFromMessage,
  personIdsFromMessageSuffix,
  resolvePersonNames,
  stripPersonIdMessageSuffix,
} from './personResolve.js';
import { isSearchRefinement } from './isSearchRefinement.js';

const MEDIA_KIND_PHOTO =
  /\b(?:photos?|pictures?|images?|selfies?)\s+(?:of|with|featuring)\b/i;
const MEDIA_KIND_VIDEO = /\b(?:videos?)\s+(?:of|with|featuring)\b/i;
const MEDIA_KIND_AUDIO =
  /\b(?:audio|music|songs?)\s+(?:of|from|by|with|featuring)\b/i;
const MEDIA_KIND_AUDIO_BARE = /\b(?:music\s+files?|audio\s+files?|songs?\s+from)\b/i;

const CLEAR_DATE_PHRASES =
  /\b(all dates|any time|any date|no date|remove date|without date|any year)\b/i;

export function inferMediaKindFromMessage(message: string): KindFilter | undefined {
  const text = stripPersonIdMessageSuffix(message).trim();
  const lower = text.toLowerCase();
  if (/\b(all media|everything)\b/i.test(lower)) return 'all';
  if (/\b(videos? only|only videos?)\b/.test(lower)) return 'video';
  if (/\b(photos? only|only photos?|pictures? only|only pictures?)\b/.test(lower)) return 'photo';
  if (MEDIA_KIND_VIDEO.test(text)) return 'video';
  if (MEDIA_KIND_AUDIO.test(text) || MEDIA_KIND_AUDIO_BARE.test(text)) return 'audio';
  if (MEDIA_KIND_PHOTO.test(text)) return 'photo';
  return undefined;
}

export function isNsfwOnlyIntent(message: string): boolean {
  const text = stripPersonIdMessageSuffix(message).trim().toLowerCase();
  if (/\b(hide\s+nsfw|without\s+nsfw|exclude\s+nsfw|not\s+nsfw|sfw\s+only|non[- ]?nsfw)\b/.test(text)) {
    return false;
  }
  return /\b(nsfw|not\s+safe\s+for\s+work|explicit(?:\s+content|\s+photos?|\s+images?)?|adult[- ]?only|adult\s+content)\b/.test(
    text,
  );
}

export function messageImpliesDateFilter(message: string): boolean {
  return /\b(?:from|in|during|between)\s+(?:\d{4}|last year|this year|last month|this month|past \d+ days?|january|february|march|april|may|june|july|august|september|october|november|december|thanksgiving|christmas|last summer)\b/i.test(
    message,
  );
}

export function enrichFastPathDateArgs(
  userMessage: string,
  state: LibrarySearchState,
): LibrarySearchState {
  const merged = { ...state };
  const yearMatch = userMessage.match(/\b(?:from|in|during)\s+(\d{4})\b/i);
  if (yearMatch && merged.dateFromMs === undefined) {
    const year = Number(yearMatch[1]);
    const dateArgs = parseAgentDateRangeArgs({ year });
    if (!('error' in dateArgs)) {
      merged.dateFromMs = dateArgs.dateFromMs;
      merged.dateToMs = dateArgs.dateToMs;
    }
  }
  const relMatch = userMessage.match(
    /\b(?:from|in|during)\s+([\w\s']+?)(?:\s+(?:rank|rated|tagged)\b|$)/i,
  );
  if (relMatch && merged.dateFromMs === undefined) {
    const phrase = relMatch[1]!.trim().toLowerCase();
    const natural = parseNaturalDatePhrase(phrase);
    if (natural?.dateFromMs !== undefined) {
      merged.dateFromMs = natural.dateFromMs;
      merged.dateToMs = natural.dateToMs;
    } else {
      const dateArgs = parseAgentDateRangeArgs({ relativeDate: phrase });
      if (!('error' in dateArgs)) {
        merged.dateFromMs = dateArgs.dateFromMs;
        merged.dateToMs = dateArgs.dateToMs;
      }
    }
  }
  const betweenMatch = userMessage.match(/\bbetween\s+(\d{4})\s+and\s+(\d{4})\b/i);
  if (betweenMatch && merged.dateFromMs === undefined) {
    const natural = parseNaturalDatePhrase(
      `between ${betweenMatch[1]} and ${betweenMatch[2]}`,
    );
    if (natural) {
      merged.dateFromMs = natural.dateFromMs;
      merged.dateToMs = natural.dateToMs;
    }
  }
  return merged;
}

function extractFreeTextRemainder(message: string, _state: LibrarySearchState): string {
  let remainder = stripPersonIdMessageSuffix(message).trim();
  if (!remainder) return '';

  remainder = remainder
    .replace(/\b(?:photos?|pictures?|images?|videos?|audio|music|songs?|selfies?)\s+(?:of|with|featuring)\s+[^.?!]+/gi, ' ')
    .replace(/\b(?:show\s+me|give\s+me|get|find|search)\s+/gi, ' ')
    .replace(/\b(?:most recent|latest|last|newest)\s+\d+\b/gi, ' ')
    .replace(/\b\d+\s+(?:most recent\s+)?(?:photos?|pictures?|images?|videos?)\s+of\s+[^.?!]+/gi, ' ')
    .replace(/\b(?:from|in|during|between)\s+(?:\d{4}|last year|this year|last month|this month)\b/gi, ' ')
    .replace(/\b(?:rank|rated?|rating|stars?)\s*\d[\d\s+\-]*/gi, ' ')
    .replace(/\b(?:videos? only|photos? only|only videos?|only photos?)\b/gi, ' ')
    .replace(/\b(?:hide\s+nsfw|nsfw\s+only|nsfw)\b/gi, ' ')
    .replace(/\b(?:has\s+faces?|tagged\s+\S+|captioned\s+[^"]+)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (remainder.length < 2) return '';
  return remainder;
}

function isBoilerplateRemainder(remainder: string): boolean {
  const stripped = remainder
    .replace(/\b(?:all|only|my|the)?\s*(?:photos?|pictures?|images?|videos?|audio|music|media|files?)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length < 2;
}

function finalizeParsedLibrarySearch(
  rawInput: string,
  state: LibrarySearchState,
  people: SearchPerson[],
): LibrarySearchState {
  const next = { ...state };
  const search = next.search?.trim();
  if (!search) {
    delete next.search;
    return next;
  }

  const searchLower = search.toLowerCase();
  const rawLower = rawInput.trim().toLowerCase();

  if (searchLower === rawLower) {
    delete next.search;
    return next;
  }

  if (next.personIds?.length) {
    const personNames = next.personIds
      .map((id) => people.find((p) => p.id === id)?.name.toLowerCase())
      .filter((name): name is string => Boolean(name));
    if (
      personNames.includes(searchLower) ||
      personNames.some(
        (name) =>
          searchLower === name ||
          searchLower.split(/\s+/).every((word) => name.includes(word)),
      )
    ) {
      delete next.search;
      return next;
    }
  }

  const hasStructuredFilter =
    (next.personIds?.length ?? 0) > 0 ||
    next.dateFromMs !== undefined ||
    next.mappedPeopleCount !== undefined ||
    next.minRating !== undefined ||
    next.maxRating !== undefined ||
    (next.tags?.length ?? 0) > 0 ||
    Boolean(next.captionSearch?.trim()) ||
    next.resultLimit !== undefined ||
    next.hasFaces === true ||
    next.nsfwOnly === true ||
    (next.kind !== undefined && next.kind !== 'all');

  if (hasStructuredFilter) {
    const remainder = extractFreeTextRemainder(rawInput, next);
    if (!remainder || isBoilerplateRemainder(remainder)) {
      delete next.search;
    }
  }

  return next;
}

function parseBaseDefaults(baseState?: LibrarySearchState): LibrarySearchState {
  const defaults = defaultLibrarySearchState();
  return {
    sort: baseState?.sort ?? defaults.sort,
    kind: baseState?.kind ?? defaults.kind,
    groupBy: baseState?.groupBy,
  };
}

function isRefinementInput(
  rawInput: string,
  session?: SearchSessionHints,
  baseState?: LibrarySearchState,
): boolean {
  if (!baseState) return false;
  const hasPrior =
    Boolean(session?.lastSearchFilters) || hasActiveLibraryFilters(baseState);
  if (!hasPrior) return false;
  return isSearchRefinement(rawInput, session);
}

function parseBackupSourceFromMessage(rawInput: string): BackupSourceFilter | undefined {
  const lower = rawInput.toLowerCase();
  if (/\b(camera roll|camera photos)\b/.test(lower)) return 'camera';
  if (/\b(from messages|text messages|message attachments)\b/.test(lower)) return 'messages';
  if (/\b(backup music|music backup)\b/.test(lower)) return 'music';
  return undefined;
}

function parseGroupByFromMessage(rawInput: string): GroupBy | undefined {
  const m = rawInput.match(/\bgroup by\s+(year|month|day|type|country|city|none)\b/i);
  if (!m) return undefined;
  const value = m[1]!.toLowerCase();
  if (
    value === 'year' ||
    value === 'month' ||
    value === 'day' ||
    value === 'type' ||
    value === 'country' ||
    value === 'city' ||
    value === 'none'
  ) {
    return value;
  }
  return undefined;
}

function parseRecencyWithoutLimit(rawInput: string): { recencyIntent: boolean; kind?: KindFilter } | null {
  if (/\b(most recent|latest|newest|recent)\s+\d+\b/i.test(rawInput)) return null;
  if (!/\b(recent|latest|newest)\b/i.test(rawInput)) return null;
  const kind = inferMediaKindFromMessage(rawInput);
  return { recencyIntent: true, kind: kind && kind !== 'all' ? kind : 'photo' };
}

export interface ParseLibrarySearchInputOptions {
  people?: SearchPerson[];
  session?: SearchSessionHints;
  baseState?: LibrarySearchState;
  primaryPersonId?: string;
  familyAliases?: Record<string, string>;
}

export function parseLibrarySearchInput(
  rawInput: string,
  options: ParseLibrarySearchInputOptions = {},
): LibrarySearchState {
  const { people = [], session, baseState, primaryPersonId, familyAliases } = options;
  const normalized = normalizeSearchInput(rawInput);
  if (!normalized.text) {
    return { ...parseBaseDefaults(baseState), rawInput, parsedFromNl: false };
  }

  let state: LibrarySearchState = isRefinementInput(rawInput, session, baseState)
    ? {
        ...baseState,
        sort: baseState?.sort ?? 'date-desc',
        kind: baseState?.kind ?? 'all',
        rawInput,
        parsedFromNl: true,
      }
    : {
        ...parseBaseDefaults(baseState),
        rawInput,
        parsedFromNl: true,
      };

  const rating = parseRatingIntent(rawInput);
  if (rating.minRating !== undefined) state.minRating = rating.minRating;
  if (rating.maxRating !== undefined) state.maxRating = rating.maxRating;
  if (rating.sort) state.sort = rating.sort;

  const place = parsePlaceIntent(rawInput);
  if (place.placeSearch) state.placeSearch = place.placeSearch;
  if (place.hasGeo !== undefined) state.hasGeo = place.hasGeo;

  const tagCaption = parseTagCaptionIntent(rawInput, people);
  if (tagCaption.tags?.length) state.tags = [...(state.tags ?? []), ...tagCaption.tags];
  if (tagCaption.tagMatch) state.tagMatch = tagCaption.tagMatch;
  if (tagCaption.captionSearch) state.captionSearch = tagCaption.captionSearch;
  if (tagCaption.captionTagOr) state.captionTagOr = true;

  const relation = resolveRelationTerms(rawInput, { people, primaryPersonId, familyAliases });
  if (relation.personIds?.length) {
    state.personIds = relation.personIds;
  }

  const exclude = parsePersonExcludeClause(rawInput, people);
  if (exclude.ambiguous) {
    state.personDisambiguation = {
      query: exclude.ambiguous.name,
      optionIds: exclude.ambiguous.matches.map((p) => p.id),
    };
  } else if (exclude.personIds?.length) {
    state.personIds = exclude.personIds;
    state.personMatch = exclude.personMatch;
    if (exclude.excludePersonIds?.length) {
      state.excludePersonIds = exclude.excludePersonIds;
    }
  }

  if (!state.personIds?.length && !state.personDisambiguation) {
    const multi = parseMultiPersonClause(rawInput, people);
    if (multi.ambiguous) {
      state.personDisambiguation = {
        query: multi.ambiguous.name,
        optionIds: multi.ambiguous.matches.map((p) => p.id),
      };
    } else if (multi.personIds?.length) {
      state.personIds = multi.personIds;
      state.personMatch = multi.personMatch;
    }
  }

  const fromSuffix = personIdsFromMessageSuffix(rawInput);
  if (fromSuffix?.length) {
    state.personIds = fromSuffix;
  } else if (!state.personIds?.length && people.length > 0) {
    const fromMessage = extractPersonIdsFromMessage(rawInput, people);
    if (fromMessage?.length) state.personIds = fromMessage;
  }

  const pet = parsePetTerms(rawInput, people);
  if (pet.personIds?.length) state.personIds = pet.personIds;
  if (pet.tags?.length) state.tags = [...(state.tags ?? []), ...pet.tags];
  if (pet.search) state.search = pet.search;

  const countIntent = parseMappedPeopleCountIntent(rawInput, state.personIds?.length ?? 0);
  if (countIntent.mappedPeopleCount !== undefined) {
    state.mappedPeopleCount = countIntent.mappedPeopleCount;
  }

  if (isNsfwOnlyIntent(rawInput)) {
    state.nsfwOnly = true;
  }

  if (/\bhas\s+faces?\b/i.test(rawInput)) state.hasFaces = true;

  const inferredKind = inferMediaKindFromMessage(rawInput);
  if (inferredKind && inferredKind !== 'all') state.kind = inferredKind;

  const limitParsed = parseResultLimit(rawInput);
  if (limitParsed.resultLimit) {
    state.resultLimit = limitParsed.resultLimit;
    state.recencyIntent = limitParsed.recencyIntent;
    if (limitParsed.kind) state.kind = limitParsed.kind;
    if (limitParsed.recencyIntent) state.sort = 'date-desc';
  } else {
    const recency = parseRecencyWithoutLimit(rawInput);
    if (recency) {
      state.recencyIntent = recency.recencyIntent;
      state.sort = 'date-desc';
      if (recency.kind && (!state.kind || state.kind === 'all')) state.kind = recency.kind;
    }
  }

  const backupSource = parseBackupSourceFromMessage(rawInput);
  if (backupSource) state.backupSource = backupSource;

  const groupBy = parseGroupByFromMessage(rawInput);
  if (groupBy) state.groupBy = groupBy;

  state = enrichFastPathDateArgs(rawInput, state);

  if (CLEAR_DATE_PHRASES.test(rawInput)) {
    state.dateFromMs = undefined;
    state.dateToMs = undefined;
  } else if (session?.lastSearchFilters && !state.dateFromMs) {
    const refining = /\b(only|just|also|most recent)\b/i.test(rawInput);
    if (refining && session.lastSearchFilters.dateFromMs !== undefined) {
      state.dateFromMs = session.lastSearchFilters.dateFromMs;
      state.dateToMs = session.lastSearchFilters.dateToMs;
    }
  }

  const tagMatch = rawInput.match(/\btag:\s*([^\s,]+)/i);
  if (tagMatch) {
    state.tags = [...(state.tags ?? []), tagMatch[1].toLowerCase()];
  }

  const workingMessage = rating.strippedText ?? tagCaption.strippedText ?? rawInput;
  const remainder = extractFreeTextRemainder(workingMessage, state);
  if (remainder && !state.personIds?.length && !state.personDisambiguation) {
    const resolution = resolvePersonNames([remainder], people);
    if (resolution.ids.length === 1 && resolution.ambiguous.length === 0) {
      state.personIds = resolution.ids;
    } else if (resolution.ambiguous.length > 0) {
      const first = resolution.ambiguous[0]!;
      state.personDisambiguation = {
        query: first.name,
        optionIds: first.matches.map((p) => p.id),
      };
    } else if (!state.captionSearch && !isBoilerplateRemainder(remainder)) {
      state.search = remainder;
    }
  } else if (
    !state.personIds?.length &&
    !state.dateFromMs &&
    !state.resultLimit &&
    !state.captionSearch
  ) {
    const tokens = normalized.tokens.filter(
      (t) => !people.some((p) => p.name.toLowerCase() === t),
    );
    if (tokens.length > 0 && !state.search) {
      state.search = tokens.join(' ');
    }
  }

  state = stripTagsMatchingResolvedPeople(state, people);

  return finalizeParsedLibrarySearch(rawInput, state, people);
}

function stripTagsMatchingResolvedPeople(
  state: LibrarySearchState,
  people: SearchPerson[],
): LibrarySearchState {
  if (!state.personIds?.length || !state.tags?.length) return state;

  const resolvedTokens = new Set<string>();
  for (const id of [...state.personIds, ...(state.excludePersonIds ?? [])]) {
    const person = people.find((p) => p.id === id);
    if (!person) continue;
    resolvedTokens.add(person.name.toLowerCase());
    for (const token of person.name.toLowerCase().split(/\s+/)) {
      if (token.length > 1) resolvedTokens.add(token);
    }
  }

  const remaining = state.tags.filter((tag) => !resolvedTokens.has(tag.toLowerCase()));
  if (remaining.length === state.tags.length) return state;

  const next = { ...state };
  if (remaining.length > 0) next.tags = remaining;
  else {
    delete next.tags;
    if (!next.captionSearch && !next.captionTagOr) delete next.tagMatch;
  }
  return next;
}

export function librarySearchStateToToolArgs(state: LibrarySearchState): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  if (state.search?.trim()) args.search = state.search.trim();
  if (state.captionSearch?.trim()) args.captionSearch = state.captionSearch.trim();
  if (state.captionTagOr) args.captionTagOr = true;
  if (state.personIds?.length) {
    args.personIds = state.personIds;
    args.personMatch =
      state.personMatch ?? (state.personIds.length > 1 ? 'all' : undefined);
  }
  if (state.excludePersonIds?.length) args.excludePersonIds = state.excludePersonIds;
  if (state.mappedPeopleCount !== undefined) args.mappedPeopleCount = state.mappedPeopleCount;
  if (state.minRating !== undefined) args.minRating = state.minRating;
  if (state.maxRating !== undefined) args.maxRating = state.maxRating;
  if (state.tags?.length) args.tags = state.tags;
  if (state.tagMatch) args.tagMatch = state.tagMatch;
  if (state.hasFaces) args.hasFaces = true;
  if (state.nsfwOnly) args.nsfwOnly = true;
  if (state.kind && state.kind !== 'all') args.kind = state.kind;
  if (state.backupSource && state.backupSource !== 'all') args.backupSource = state.backupSource;
  if (state.locationIds?.length) args.locationIds = state.locationIds;
  if (state.placeIds?.length) args.placeIds = state.placeIds;
  if (state.placeSearch?.trim()) args.placeSearch = state.placeSearch.trim();
  if (state.hasGeo !== undefined) args.hasGeo = state.hasGeo;
  if (state.geoBounds) args.geoBounds = state.geoBounds;
  if (state.dateFromMs !== undefined) args.dateFromMs = state.dateFromMs;
  if (state.dateToMs !== undefined) args.dateToMs = state.dateToMs;
  if (state.sort) args.sort = state.sort;
  if (state.groupBy) args.groupBy = state.groupBy;
  if (state.resultLimit) args.limit = state.resultLimit;
  if (state.offset !== undefined) args.offset = state.offset;
  return args;
}

export function hasActionableSearchState(state: LibrarySearchState): boolean {
  if ((state.personIds?.length ?? 0) > 0) return true;
  if (state.search?.trim()) return true;
  if (state.captionSearch?.trim()) return true;
  if ((state.tags?.length ?? 0) > 0) return true;
  if (state.mappedPeopleCount !== undefined) return true;
  if (state.minRating !== undefined || state.maxRating !== undefined) return true;
  if (state.hasFaces) return true;
  if (state.nsfwOnly) return true;
  if (state.dateFromMs !== undefined || state.dateToMs !== undefined) return true;
  if (state.placeSearch?.trim()) return true;
  if ((state.placeIds?.length ?? 0) > 0) return true;
  if (state.hasGeo !== undefined) return true;
  if (state.resultLimit) return true;
  if (state.kind && state.kind !== 'all') return true;
  return false;
}

export function parseGroupBy(value: unknown): GroupBy | undefined {
  if (
    value === 'none' ||
    value === 'year' ||
    value === 'month' ||
    value === 'day' ||
    value === 'type' ||
    value === 'country' ||
    value === 'city'
  ) {
    return value;
  }
  return undefined;
}

export function parseBackupSource(value: unknown): BackupSourceFilter | undefined {
  if (value === 'camera' || value === 'messages' || value === 'music' || value === 'all') {
    return value;
  }
  return undefined;
}

export function parseKindFilter(value: unknown): KindFilter | undefined {
  if (value === 'all' || value === 'photo' || value === 'video' || value === 'audio') {
    return value;
  }
  return undefined;
}

export function parseSort(value: unknown): SortMode | undefined {
  if (
    value === 'date-desc' ||
    value === 'date-asc' ||
    value === 'name' ||
    value === 'rating-desc'
  ) {
    return value;
  }
  return undefined;
}
