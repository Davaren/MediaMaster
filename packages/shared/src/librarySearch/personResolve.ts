import type { SearchPerson } from './types.js';

export interface PersonResolutionResult {
  ids: string[];
  unresolved: string[];
  ambiguous: { name: string; matches: SearchPerson[] }[];
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export function resolvePersonNames(
  names: string[],
  people: SearchPerson[],
): PersonResolutionResult {
  const ids: string[] = [];
  const unresolved: string[] = [];
  const ambiguous: { name: string; matches: SearchPerson[] }[] = [];

  for (const raw of names) {
    const q = raw.trim().toLowerCase();
    if (!q || q.length < 2) continue;

    const exact = people.filter((p) => p.name.toLowerCase() === q);
    if (exact.length === 1) {
      ids.push(exact[0].id);
      continue;
    }
    if (exact.length > 1) {
      ambiguous.push({ name: raw, matches: exact });
      continue;
    }

    const tokens = q.split(/\s+/).filter(Boolean);
    let prefixMatched = false;
    for (let len = tokens.length; len >= 1; len--) {
      const prefix = tokens.slice(0, len).join(' ');
      const prefixExact = people.filter((p) => p.name.toLowerCase() === prefix);
      if (prefixExact.length === 1) {
        ids.push(prefixExact[0].id);
        prefixMatched = true;
        break;
      }
      if (prefixExact.length > 1) {
        ambiguous.push({ name: raw, matches: prefixExact });
        prefixMatched = true;
        break;
      }
    }
    if (prefixMatched) continue;

    const partial = people.filter((p) => p.name.toLowerCase().includes(q));
    if (partial.length === 1) {
      ids.push(partial[0].id);
    } else if (partial.length > 1) {
      const scored = partial
        .map((p) => ({
          person: p,
          dist: levenshtein(q, p.name.toLowerCase()),
        }))
        .sort((a, b) => a.dist - b.dist || (b.person.photoCount ?? 0) - (a.person.photoCount ?? 0));
      if (scored.length >= 2 && scored[0].dist < scored[1].dist) {
        ids.push(scored[0].person.id);
      } else {
        ambiguous.push({ name: raw, matches: partial });
      }
    } else {
      unresolved.push(raw);
    }
  }

  return { ids: [...new Set(ids)], unresolved, ambiguous };
}

export function fuzzySuggestPersonNames(query: string, people: SearchPerson[]): string[] {
  const q = query.trim().toLowerCase();
  if (!q || q.length < 2) return [];

  const scored = people
    .map((p) => {
      const name = p.name.toLowerCase();
      let score = Infinity;
      if (name.includes(q)) score = Math.min(score, name.length - q.length);
      if (name.startsWith(q)) score = Math.min(score, 0);
      const dist = levenshtein(q, name);
      if (dist <= 2) score = Math.min(score, dist + 5);
      return { person: p, score };
    })
    .filter((x) => x.score < Infinity)
    .sort((a, b) => a.score - b.score || (b.person.photoCount ?? 0) - (a.person.photoCount ?? 0));

  return [...new Set(scored.slice(0, 3).map((x) => x.person.name))];
}

export function personNamesFromIds(ids: string[], people: SearchPerson[]): string[] {
  const map = new Map(people.map((p) => [p.id, p.name]));
  return ids.map((id) => map.get(id) ?? id);
}

const PERSON_ID_MESSAGE_SUFFIX = /\u200b#person:([a-zA-Z0-9_-]+)\s*$/;

export function stripPersonIdMessageSuffix(message: string): string {
  return message.replace(PERSON_ID_MESSAGE_SUFFIX, '').trimEnd();
}

export function personIdsFromMessageSuffix(message: string): string[] | undefined {
  const match = message.match(PERSON_ID_MESSAGE_SUFFIX);
  if (!match?.[1]) return undefined;
  return [match[1]];
}

export function extractPersonIdsFromMessage(
  message: string,
  people: SearchPerson[],
): string[] | undefined {
  const text = stripPersonIdMessageSuffix(message).trim();
  if (!text) return undefined;

  const fromSuffix = personIdsFromMessageSuffix(message);
  if (fromSuffix?.length && people.some((p) => p.id === fromSuffix[0])) {
    return fromSuffix;
  }

  const patterns = [
    /\b(?:photos?|pictures?|images?|videos?|audio|music|songs?|selfies?)\s+of\s+(.+?)(?:[?.!]|$)/i,
    /\b(?:show\s+me\s+)?(?:photos?|pictures?|images?|videos?|audio|music)\s+(?:with|featuring)\s+(.+?)(?:[?.!]|$)/i,
    /\b(?:music|songs?)\s+from\s+(.+?)(?:[?.!]|$)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    const name = match?.[1]?.trim();
    if (!name) continue;

    const exact = people.filter((p) => p.name.toLowerCase() === name.toLowerCase());
    if (exact.length === 1) return [exact[0].id];

    const resolution = resolvePersonNames([name], people);
    if (resolution.ids.length === 1 && resolution.ambiguous.length === 0 && resolution.unresolved.length === 0) {
      return resolution.ids;
    }
  }

  return undefined;
}
