export interface RatingParseResult {
  minRating?: number;
  maxRating?: number;
  sort?: 'rating-desc';
  strippedText?: string;
}

function clampStar(n: number): number {
  return Math.min(5, Math.max(1, Math.floor(n)));
}

export function parseRatingIntent(message: string): RatingParseResult {
  let text = message;
  const result: RatingParseResult = {};

  if (/\b(?:best|top[- ]?ranked|highest rated)\b/i.test(text) && !/\brank\s+\d/i.test(text)) {
    result.minRating = 4;
    result.sort = 'rating-desc';
    text = text.replace(/\b(?:best|top[- ]?ranked|highest rated)\b/gi, ' ');
  }

  const rangeMatch = text.match(/\b(?:rank|rated?|rating|quality|stars?)\s*(\d)\s*[-–]\s*(\d)\b/i);
  if (rangeMatch) {
    result.minRating = clampStar(Number(rangeMatch[1]));
    result.maxRating = clampStar(Number(rangeMatch[2]));
    text = text.replace(rangeMatch[0], ' ');
    result.strippedText = text;
    return result;
  }

  const plusMatch = text.match(/\b(?:rank|rated?|rating|stars?)\s*(\d)\s*\+/i);
  if (plusMatch) {
    result.minRating = clampStar(Number(plusMatch[1]));
    text = text.replace(plusMatch[0], ' ');
    result.strippedText = text;
    return result;
  }

  const exactMatch = text.match(
    /\b(?:rank|rated?|rating|quality(?:\s+rank)?|stars?)\s*(?:of\s+)?(\d)\s*(?:only|stars?)?\b/i,
  );
  if (exactMatch) {
    const n = clampStar(Number(exactMatch[1]));
    result.minRating = n;
    result.maxRating = n;
    text = text.replace(exactMatch[0], ' ');
    result.strippedText = text;
    return result;
  }

  const orBetter = text.match(/\b(\d)\s+or\s+(?:higher|better)\b/i);
  if (orBetter) {
    result.minRating = clampStar(Number(orBetter[1]));
    text = text.replace(orBetter[0], ' ');
    result.strippedText = text;
    return result;
  }

  if (/\bhighly rated\b/i.test(text)) {
    result.minRating = 4;
    text = text.replace(/\bhighly rated\b/gi, ' ');
  }

  if (result.minRating !== undefined || result.maxRating !== undefined || result.sort) {
    result.strippedText = text.replace(/\s+/g, ' ').trim();
  }

  return result;
}

export function stripRatingPhrases(message: string): string {
  const parsed = parseRatingIntent(message);
  return parsed.strippedText ?? message;
}
