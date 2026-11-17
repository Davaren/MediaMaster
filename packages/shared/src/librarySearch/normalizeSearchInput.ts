const STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'my',
  'me',
  'all',
  'find',
  'search',
  'show',
  'give',
  'get',
  'pick',
  'return',
  'please',
  'some',
  'any',
]);

export interface NormalizedSearchInput {
  raw: string;
  text: string;
  tokens: string[];
  remainder: string;
}

export function normalizeSearchInput(raw: string): NormalizedSearchInput {
  const text = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  const tokens = text
    .split(/\s+/)
    .filter((t) => t.length > 0 && !STOPWORDS.has(t));
  return {
    raw,
    text,
    tokens,
    remainder: text,
  };
}
