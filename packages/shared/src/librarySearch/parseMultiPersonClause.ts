import type { SearchPerson } from './types.js';
import { resolvePersonNames } from './personResolve.js';

export interface MultiPersonParseResult {
  personIds?: string[];
  personMatch?: 'any' | 'all';
  ambiguous?: { name: string; matches: SearchPerson[] };
}

const PERSON_CLAUSE =
  /\b(?:photos?|pictures?|images?|videos?|selfies?)\s+(?:of|with|featuring)\s+(.+?)(?:\s+(?:from|in|during|rank|rated|tagged|captioned)\b|$)/i;

const BARE_LIST_BLOCKERS =
  /\b(?:photos?|pictures?|images?|videos?|selfies?|from|in|during|between|rank|rated|tagged|captioned|hide\s+nsfw|nsfw|has\s+faces?|most recent|last|latest)\b/i;

function looksLikeBarePersonList(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || BARE_LIST_BLOCKERS.test(trimmed)) return false;
  return /,/.test(trimmed) || /\s+and\s+/i.test(trimmed) || /\s+or\s+/i.test(trimmed);
}

function splitPersonList(clause: string): string[] {
  let text = clause.trim();
  if (!text) return [];

  text = text.replace(/,\s+and\s+/gi, ', ');

  const orSplit = text.split(/\s+or\s+/i);
  if (orSplit.length > 1) {
    return orSplit.map((s) => s.trim()).filter(Boolean);
  }

  const segments: string[] = [];
  const commaParts = text.split(/\s*,\s*/);
  for (let i = 0; i < commaParts.length; i++) {
    let part = commaParts[i]!.trim();
    const andParts = part.split(/\s+and\s+/i);
    if (andParts.length > 1) {
      segments.push(...andParts.map((s) => s.trim()).filter(Boolean));
    } else if (part) {
      const cleaned = part.replace(/^\s*and\s+/i, '').trim();
      if (cleaned) segments.push(cleaned);
    }
  }

  if (segments.length === 0 && /\s+and\s+/i.test(text)) {
    return text.split(/\s+and\s+/i).map((s) => s.trim()).filter(Boolean);
  }

  return segments.length > 0 ? segments : [text];
}

function resolveNameSegments(
  segments: string[],
  people: SearchPerson[],
): { ids: string[]; ambiguous?: { name: string; matches: SearchPerson[] } } {
  const ids: string[] = [];
  for (const segment of segments) {
    const resolved = resolvePersonNames([segment], people);
    if (resolved.ambiguous.length > 0) {
      return { ids, ambiguous: resolved.ambiguous[0] };
    }
    if (resolved.ids?.length) {
      for (const id of resolved.ids) {
        if (!ids.includes(id)) ids.push(id);
      }
    }
  }
  return { ids };
}

function personMatchForClause(clause: string, hasOrInMessage: boolean): 'any' | 'all' {
  return hasOrInMessage || (/\s+or\s+/i.test(clause) && !/,/.test(clause)) ? 'any' : 'all';
}

/** Parse a person-name list clause (with optional and/or) into person ids. */
export function parsePersonListFromClause(
  clause: string,
  people: SearchPerson[],
): MultiPersonParseResult {
  const segments = splitPersonList(clause);
  const resolved = resolveNameSegments(segments, people);
  if (resolved.ambiguous) {
    return { ambiguous: resolved.ambiguous };
  }
  const personIds = resolved.ids;
  if (personIds.length === 0) return {};

  const personMatch = personMatchForClause(clause, false);
  return { personIds, personMatch };
}

export function parseMultiPersonClause(
  message: string,
  people: SearchPerson[],
): MultiPersonParseResult {
  if (people.length === 0) return {};

  const text = message.trim();
  const hasOr = /\b(?:either\s+)?\w[\w\s]*\s+or\s+\w/i.test(text) && !/\bor\s+higher\b/i.test(text);
  const together = /\b(together|same frame|same photo)\b/i.test(text);

  let clause = '';
  const match = PERSON_CLAUSE.exec(text);
  if (match) {
    clause = match[1]!;
  } else {
    const withMatch = text.match(/\b(?:with|featuring)\s+(.+?)(?:\s+(?:from|in|during)\b|$)/i);
    if (withMatch) clause = withMatch[1]!;
  }

  if (!clause) {
    if (looksLikeBarePersonList(text)) {
      clause = text;
    } else if (hasOr) {
      const orMatch = text.match(/\b([\w][\w\s.'-]*?)\s+or\s+([\w][\w\s.'-]*?)\b/i);
      if (orMatch) {
        clause = `${orMatch[1]} or ${orMatch[2]}`;
      }
    } else if (/\band\b/i.test(text)) {
      const andMatch = text.match(/\b([\w][\w\s.,'-]*?)\s+and\s+([\w][\w\s.'-]*?)\b/i);
      if (andMatch) {
        clause = `${andMatch[1]} and ${andMatch[2]}`;
      }
    }
  }

  if (!clause) return {};

  const parsed = parsePersonListFromClause(clause, people);
  if (parsed.ambiguous || !parsed.personIds?.length) {
    return parsed.ambiguous ? { ambiguous: parsed.ambiguous } : {};
  }

  const personMatch = personMatchForClause(clause, hasOr);

  if (together && parsed.personIds.length > 1) {
    return { personIds: parsed.personIds, personMatch: 'all' };
  }

  return { personIds: parsed.personIds, personMatch };
}
