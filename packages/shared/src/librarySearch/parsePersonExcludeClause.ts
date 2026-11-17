import type { SearchPerson } from './types.js';
import { resolvePersonNames } from './personResolve.js';
import { parsePersonListFromClause, type MultiPersonParseResult } from './parseMultiPersonClause.js';

export interface PersonExcludeParseResult extends MultiPersonParseResult {
  excludePersonIds?: string[];
}

const EXCLUDE_AFTER_MEDIA =
  /\b(?:photos?|pictures?|images?|videos?|selfies?)\s+(?:of|with|featuring)\s+(.+?)\s+(?:without|but\s+not|excluding|except)\s+(.+?)(?:\s+(?:from|in|during|between|rank|rated|tagged|captioned|hide\s+nsfw|nsfw|has\s+faces?|most recent|last|latest)\b|$)/i;

const EXCLUDE_NOT_AFTER_MEDIA =
  /\b(?:photos?|pictures?|images?|videos?|selfies?)\s+(?:of|with|featuring)\s+(.+?)\s+not\s+(?!nsfw|rated|tagged|captioned|from|in|during|between|safe\b)([\w][\w\s.'-]*?)(?:\s+(?:from|in|during|between|rank|rated|tagged|captioned|hide\s+nsfw|nsfw|has\s+faces?|most recent|last|latest)\b|$)/i;

const BARE_EXCLUDE =
  /^([\w][\w\s.,'-]*?)\s+(?:without|but\s+not|excluding|except)\s+([\w][\w\s.'-]*?)$/i;

const BARE_EXCLUDE_NOT =
  /^([\w][\w\s.,'-]*?)\s+not\s+(?!nsfw|rated|tagged|captioned|from|in|during\b)([\w][\w\s.'-]*?)$/i;

function resolveExcludeNames(
  clause: string,
  people: SearchPerson[],
): { ids: string[]; ambiguous?: MultiPersonParseResult['ambiguous'] } {
  const resolution = resolvePersonNames([clause.trim()], people);
  if (resolution.ambiguous.length > 0) {
    return { ids: [], ambiguous: resolution.ambiguous[0] };
  }
  return { ids: resolution.ids };
}

export function parsePersonExcludeClause(
  message: string,
  people: SearchPerson[],
): PersonExcludeParseResult {
  if (people.length === 0) return {};

  const text = message.trim();
  let includeClause = '';
  let excludeClause = '';

  const mediaWithout = EXCLUDE_AFTER_MEDIA.exec(text);
  if (mediaWithout) {
    includeClause = mediaWithout[1]!.trim();
    excludeClause = mediaWithout[2]!.trim();
  } else {
    const mediaNot = EXCLUDE_NOT_AFTER_MEDIA.exec(text);
    if (mediaNot) {
      includeClause = mediaNot[1]!.trim();
      excludeClause = mediaNot[2]!.trim();
    } else {
      const bareWithout = BARE_EXCLUDE.exec(text);
      if (bareWithout) {
        includeClause = bareWithout[1]!.trim();
        excludeClause = bareWithout[2]!.trim();
      } else {
        const bareNot = BARE_EXCLUDE_NOT.exec(text);
        if (bareNot) {
          includeClause = bareNot[1]!.trim();
          excludeClause = bareNot[2]!.trim();
        }
      }
    }
  }

  if (!includeClause || !excludeClause) return {};

  const include = parsePersonListFromClause(includeClause, people);
  if (include.ambiguous) return { ambiguous: include.ambiguous };
  if (!include.personIds?.length) return {};

  const exclude = resolveExcludeNames(excludeClause, people);
  if (exclude.ambiguous) return { ambiguous: exclude.ambiguous };
  if (exclude.ids.length === 0) return {};

  return {
    personIds: include.personIds,
    personMatch: include.personMatch,
    excludePersonIds: exclude.ids,
  };
}
