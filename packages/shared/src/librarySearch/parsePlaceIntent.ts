export interface PlaceIntentResult {
  placeSearch?: string;
  hasGeo?: boolean;
  strippedText: string;
}

const IN_PLACE =
  /\b(?:in|at|from|near)\s+([a-z][a-z\s'-]{1,40}?)(?=\s+(?:in|at|from|near|with|without|tagged|rated|photos?|videos?|pictures?|between|during|from)\b|$)/gi;
const WITH_LOCATION = /\b(?:with\s+location|geotagged|has\s+gps|with\s+gps)\b/i;
const NO_LOCATION = /\b(?:no\s+location|without\s+location|not\s+geotagged|no\s+gps)\b/i;

export function parsePlaceIntent(text: string): PlaceIntentResult {
  let working = text;
  const result: PlaceIntentResult = { strippedText: text };

  if (NO_LOCATION.test(working)) {
    result.hasGeo = false;
    working = working.replace(NO_LOCATION, ' ');
  } else if (WITH_LOCATION.test(working)) {
    result.hasGeo = true;
    working = working.replace(WITH_LOCATION, ' ');
  }

  const matches = [...working.matchAll(IN_PLACE)];
  if (matches.length > 0) {
    const last = matches[matches.length - 1];
    const place = last[1]?.trim();
    if (place && place.length >= 2) {
      result.placeSearch = place;
      working = working.replace(last[0], ' ');
    }
  }

  result.strippedText = working.replace(/\s+/g, ' ').trim();
  return result;
}
