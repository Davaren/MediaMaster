import type { SearchSessionHints } from './types.js';
import { stripPersonIdMessageSuffix } from './personResolve.js';

const MEDIA_KIND_PHOTO =
  /\b(?:photos?|pictures?|images?|selfies?)\s+(?:of|with|featuring)\b/i;
const MEDIA_KIND_VIDEO = /\b(?:videos?)\s+(?:of|with|featuring)\b/i;
const MEDIA_KIND_AUDIO =
  /\b(?:audio|music|songs?)\s+(?:of|from|by|with|featuring)\b/i;

const CLEAR_DATE_PHRASES =
  /\b(all dates|any time|any date|no date|remove date|without date|any year)\b/i;

const BARE_DATE_PHRASE =
  /\b(?:from|in|during)\s+(?:\d{4}|last year|this year|last month|this month|last summer|this summer|today|yesterday|past \d+ days?|past \d+ months?|between\s+\d{4}\s+and\s+\d{4})\b/i;

/** Unified refinement detection for fast-path and LLM mergeSearchFilters. */
export function isSearchRefinement(message: string, session?: SearchSessionHints): boolean {
  const text = stripPersonIdMessageSuffix(message).trim();
  if (!text) return false;

  const hasPrior =
    Boolean(session?.lastSearchFilters) &&
    Object.keys(session!.lastSearchFilters!).length > 0;

  if (CLEAR_DATE_PHRASES.test(text)) return true;

  if (hasPrior && BARE_DATE_PHRASE.test(text) && text.length < 60) return true;

  if (text.length > 80) return false;
  if (MEDIA_KIND_PHOTO.test(text) || MEDIA_KIND_VIDEO.test(text) || MEDIA_KIND_AUDIO.test(text)) {
    return false;
  }

  return (
    /\b(only|just|also|add|remove|narrow|widen|(?:photos?|videos?|pictures?|images?)\s+only|only\s+(?:photos?|videos?|pictures?|images?)|from last|this year|last year|most recent|recent|latest|camera roll|hide nsfw|nsfw only|has faces|group by)\b/i.test(
      text,
    )
  );
}

export { CLEAR_DATE_PHRASES };
