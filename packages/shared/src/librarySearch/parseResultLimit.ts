import type { KindFilter } from './types.js';

export interface ParsedResultLimit {
  resultLimit?: number;
  recencyIntent?: boolean;
  kind?: KindFilter;
}

const MAX_RESULT_LIMIT = 200;

function clampLimit(n: number): number {
  return Math.min(MAX_RESULT_LIMIT, Math.max(1, Math.floor(n)));
}

function inferKindFromLimitMessage(lower: string): KindFilter | undefined {
  if (/\b(?:photos?|pictures?|images?)\b/.test(lower)) return 'photo';
  if (/\bvideos?\b/.test(lower)) return 'video';
  if (/\b(?:songs?|audio|music)\b/.test(lower)) return 'audio';
  return undefined;
}

/** Extract result limit and recency intent from natural language. */
export function parseResultLimit(message: string): ParsedResultLimit {
  const lower = message.toLowerCase();
  const result: ParsedResultLimit = {};

  const recencyPatterns = [
    /\b(?:most recent|latest|last|newest)\s+(\d+)\b/,
    /\b(\d+)\s+(?:most recent|latest|newest)\b/,
  ];
  for (const pattern of recencyPatterns) {
    const m = lower.match(pattern);
    if (m) {
      result.resultLimit = clampLimit(Number(m[1]));
      result.recencyIntent = true;
      const kind = inferKindFromLimitMessage(lower);
      if (kind) result.kind = kind;
      return result;
    }
  }

  const showMeMatch = lower.match(/\b(?:give me|show me|get|pick|return)\s+(\d+)\b/);
  if (showMeMatch) {
    result.resultLimit = clampLimit(Number(showMeMatch[1]));
    result.recencyIntent = /\b(?:most recent|latest|newest|last)\b/.test(lower);
    const kind = inferKindFromLimitMessage(lower);
    if (kind) result.kind = kind;
    return result;
  }

  const countKindPerson = lower.match(
    /\b(\d+)\s+(?:most recent\s+)?(?:photos?|pictures?|images?|videos?|songs?|audio)\s+of\s+/,
  );
  if (countKindPerson) {
    result.resultLimit = clampLimit(Number(countKindPerson[1]));
    result.recencyIntent = true;
    if (/\b(?:photos?|pictures?|images?)\s+of\b/.test(lower)) result.kind = 'photo';
    else if (/\bvideos?\s+of\b/.test(lower)) result.kind = 'video';
    else if (/\b(?:songs?|audio)\s+of\b/.test(lower)) result.kind = 'audio';
    return result;
  }

  const countKindMatch = lower.match(/\b(\d+)\s+(photos?|pictures?|images?|videos?|songs?|audio)\b/);
  if (countKindMatch) {
    result.resultLimit = clampLimit(Number(countKindMatch[1]));
    result.recencyIntent = true;
    const noun = countKindMatch[2];
    if (/photos?|pictures?|images?/.test(noun)) result.kind = 'photo';
    else if (/videos?/.test(noun)) result.kind = 'video';
    else result.kind = 'audio';
    return result;
  }

  return result;
}

export function sampleCountFromMessage(message: string): number | undefined {
  const parsed = parseResultLimit(message);
  return parsed.resultLimit;
}
