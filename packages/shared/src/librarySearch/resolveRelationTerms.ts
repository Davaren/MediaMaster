import type { SearchPerson } from './types.js';

export interface RelationResolveResult {
  personIds?: string[];
  unresolved?: string;
  disambiguationQuery?: string;
}

export interface RelationResolverContext {
  people: SearchPerson[];
  primaryPersonId?: string;
  familyAliases?: Record<string, string>;
}

const MY_RELATION = /\bmy\s+([\w\s'-]+?)(?:\s+(?:from|in|during|photos?)\b|$)/i;
const ME_PATTERN = /\b(?:^|\s)(?:me|myself|I)\b/i;

export function resolveRelationTerms(
  message: string,
  ctx: RelationResolverContext,
): RelationResolveResult {
  const text = message.trim();
  const { people, primaryPersonId, familyAliases = {} } = ctx;

  if (ME_PATTERN.test(text) && primaryPersonId) {
    return { personIds: [primaryPersonId] };
  }
  if (ME_PATTERN.test(text) && !primaryPersonId) {
    return { unresolved: 'me', disambiguationQuery: 'me' };
  }

  const myMatch = MY_RELATION.exec(text);
  if (myMatch) {
    const relation = myMatch[1]!.trim().toLowerCase();
    const aliasId = familyAliases[relation];
    if (aliasId) return { personIds: [aliasId] };

    const fuzzy = people.filter((p) => p.name.toLowerCase().includes(relation));
    if (fuzzy.length === 1) return { personIds: [fuzzy[0]!.id] };
    if (fuzzy.length > 1) {
      return { unresolved: relation, disambiguationQuery: `my ${relation}` };
    }
    return { unresolved: relation, disambiguationQuery: `my ${relation}` };
  }

  return {};
}

export interface PetParseResult {
  tags?: string[];
  search?: string;
  personIds?: string[];
}

const PET_NAME = /\b(?:our|my|the)\s+(?:dog|cat|pet)\s+([\w'-]+)\b/i;
const PET_KIND = /\b(?:dogs?|cats?|pets?)\b/i;

export function parsePetTerms(message: string, people: SearchPerson[]): PetParseResult {
  const result: PetParseResult = {};
  const text = message.trim();

  const named = PET_NAME.exec(text);
  if (named) {
    const name = named[1]!.trim();
    const person = people.find((p) => p.name.toLowerCase() === name.toLowerCase());
    if (person) {
      result.personIds = [person.id];
      return result;
    }
    result.tags = ['pet'];
    if (/\bdog\b/i.test(text)) result.tags.push('dog');
    if (/\bcat\b/i.test(text)) result.tags.push('cat');
    result.search = name;
    return result;
  }

  if (PET_KIND.test(text)) {
    result.tags = ['pet'];
    if (/\bdogs?\b/i.test(text)) result.tags.push('dog');
    if (/\bcats?\b/i.test(text)) result.tags.push('cat');
  }

  return result;
}
