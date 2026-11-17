import type { SearchPerson } from './types.js';
import { resolvePersonNames } from './personResolve.js';

export interface TagCaptionParseResult {
  tags?: string[];
  tagMatch?: 'any' | 'all';
  captionSearch?: string;
  captionTagOr?: boolean;
  search?: string;
  strippedText?: string;
}

const PERSON_OR_CLAUSE =
  /\b(?:photos?|pictures?|images?|videos?|selfies?)\s+(?:of|with|featuring)\s+.+\s+or\s+/i;

function orWordsLookLikePeople(a: string, b: string, people: SearchPerson[]): boolean {
  if (people.length === 0) return false;
  const left = resolvePersonNames([a], people);
  const right = resolvePersonNames([b], people);
  return left.ids.length > 0 && right.ids.length > 0 && left.ambiguous.length === 0 && right.ambiguous.length === 0;
}

function extractQuoted(text: string): { quote?: string; rest: string } {
  const m = text.match(/"([^"]+)"/);
  if (!m) return { rest: text };
  return {
    quote: m[1],
    rest: text.replace(m[0], ' '),
  };
}

export function parseTagCaptionIntent(
  message: string,
  people: SearchPerson[] = [],
): TagCaptionParseResult {
  const result: TagCaptionParseResult = {};
  let text = message;

  const captionedQuoted = text.match(/\bcaptioned\s+(?:with\s+)?"([^"]+)"/i);
  if (captionedQuoted) {
    result.captionSearch = captionedQuoted[1]!.trim();
    text = text.replace(captionedQuoted[0], ' ');
  }

  const captionedOrTagged = text.match(
    /\bcaptioned\s+(.+?)\s+or\s+tagged\s+(.+?)(?:\s|$)/i,
  );
  if (captionedOrTagged) {
    result.captionSearch = captionedOrTagged[1]!.replace(/"/g, '').trim();
    const tagPart = captionedOrTagged[2]!.replace(/"/g, '').trim();
    result.tags = tagPart.split(/\s+/).filter(Boolean).map((t) => t.toLowerCase());
    result.captionTagOr = true;
    result.tagMatch = 'any';
    text = text.replace(captionedOrTagged[0], ' ');
    result.strippedText = text.replace(/\s+/g, ' ').trim();
    return result;
  }

  const taggedOrList = text.match(/\btagged\s+(.+?)\s+or\s+tagged\s+(.+?)(?:\s|$)/i);
  if (taggedOrList) {
    const t1 = taggedOrList[1]!.trim().toLowerCase();
    const t2 = taggedOrList[2]!.trim().toLowerCase();
    result.tags = [t1, t2];
    result.tagMatch = 'any';
    text = text.replace(taggedOrList[0], ' ');
    result.strippedText = text.replace(/\s+/g, ' ').trim();
    return result;
  }

  const taggedSingle = text.match(/\btag(?:ged)?\s*:?\s*([^\s,]+)/i);
  if (taggedSingle) {
    result.tags = [...(result.tags ?? []), taggedSingle[1]!.toLowerCase()];
    text = text.replace(taggedSingle[0], ' ');
  }

  const orTags = text.match(/\b([\w-]+)\s+or\s+([\w-]+)\b/i);
  if (orTags && !/\bperson\b/i.test(orTags[0])) {
    const a = orTags[1]!.toLowerCase();
    const b = orTags[2]!.toLowerCase();
    const personOrQuery =
      PERSON_OR_CLAUSE.test(message) || orWordsLookLikePeople(orTags[1]!, orTags[2]!, people);
    if (!['and', 'from', 'in', 'with'].includes(a) && !personOrQuery) {
      result.tags = [...(result.tags ?? []), a, b];
      result.tagMatch = 'any';
      text = text.replace(orTags[0], ' ');
    }
  }

  const { quote, rest } = extractQuoted(text);
  if (quote && !result.captionSearch) {
    result.captionSearch = quote;
    text = rest;
  }

  if (result.tags?.length || result.captionSearch || result.tagMatch) {
    result.strippedText = text.replace(/\s+/g, ' ').trim();
  }

  return result;
}
