export interface MappedPeopleCountParseResult {
  mappedPeopleCount?: number;
}

const ALONE =
  /\b(?:alone|by (?:him|her|them)self|solo|on (?:his|her|their) own)\b/i;
const N_PEOPLE_TAGGED = /\b(\d+)\s+people\s+tagged\b/i;
const ONLY_NAMED =
  /\b(?:only|just)\s+(?:the\s+)?(?:people\s+)?(?:named\s+)?(.+?)(?:\s+(?:from|in|during|rank|rated)\b|$)/i;

export function parseMappedPeopleCountIntent(
  message: string,
  personIdCount = 0,
): MappedPeopleCountParseResult {
  if (ALONE.test(message)) {
    return { mappedPeopleCount: 1 };
  }

  const nTagged = message.match(N_PEOPLE_TAGGED);
  if (nTagged) {
    const n = Number(nTagged[1]);
    if (n >= 1 && n <= 20) return { mappedPeopleCount: n };
  }

  if (personIdCount > 0 && /\b(?:just them|only them|only these people)\b/i.test(message)) {
    return { mappedPeopleCount: personIdCount };
  }

  const onlyMatch = ONLY_NAMED.exec(message);
  if (onlyMatch && personIdCount > 1) {
    return { mappedPeopleCount: personIdCount };
  }

  if (/\b(?:together|same frame)\b/i.test(message) && personIdCount > 1) {
    return { mappedPeopleCount: personIdCount };
  }

  return {};
}
