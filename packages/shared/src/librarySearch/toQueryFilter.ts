import type { MediaKind } from "../mediaKinds.js";
import type { QueryFilter } from "../types.js";
import type { LibrarySearchState } from "./librarySearchState.js";
import type { SearchPerson } from "./types.js";

/** Map MediaManager-style LibrarySearchState onto MediaMaster QueryFilter. */
export function librarySearchStateToQueryFilter(
  state: LibrarySearchState,
  people: SearchPerson[] = [],
): QueryFilter {
  const filter: QueryFilter = {};
  const nameById = new Map(people.map((p) => [p.id, p.name]));

  if (state.search?.trim()) filter.text = state.search.trim();
  if (state.captionSearch?.trim()) filter.caption = state.captionSearch.trim();

  if (state.personIds?.length) {
    filter.personIds = [...state.personIds];
    const match = state.personMatch ?? (state.personIds.length > 1 ? "all" : "any");
    filter.personMatch = match;
    const names = state.personIds
      .map((id) => nameById.get(id))
      .filter((n): n is string => Boolean(n));
    if (names.length) {
      if (match === "all") filter.peopleAll = names;
      else filter.peopleAny = names;
    }
  }

  if (state.excludePersonIds?.length) {
    filter.excludePersonIds = [...state.excludePersonIds];
    const names = state.excludePersonIds
      .map((id) => nameById.get(id))
      .filter((n): n is string => Boolean(n));
    if (names.length) filter.peopleExclude = names;
  }

  if (state.mappedPeopleCount !== undefined) {
    filter.mappedPeopleCount = state.mappedPeopleCount;
    if (state.mappedPeopleCount === 1) filter.alone = true;
  }

  if (state.minRating !== undefined) filter.ratingMin = state.minRating;
  if (state.maxRating !== undefined) filter.ratingMax = state.maxRating;

  if (state.tags?.length) {
    if (state.tagMatch === "all") filter.tagsAll = [...state.tags];
    else filter.tagsAny = [...state.tags];
  }

  if (state.hasFaces) filter.hasFaces = true;
  if (state.nsfwOnly) filter.nsfwMode = "only";

  if (state.kind && state.kind !== "all") filter.kind = state.kind as MediaKind;

  if (state.backupSource && state.backupSource !== "all") {
    filter.backupSource = state.backupSource;
  }

  if (state.placeSearch?.trim()) {
    filter.placeQuery = state.placeSearch.trim();
    filter.placeCity = state.placeSearch.trim();
  }
  if (state.hasGeo !== undefined) filter.hasGeo = state.hasGeo;
  if (state.geoBounds) filter.mapBounds = { ...state.geoBounds };

  if (state.dateFromMs !== undefined) filter.dateFrom = state.dateFromMs;
  if (state.dateToMs !== undefined) filter.dateTo = state.dateToMs;

  if (state.sort === "date-asc") filter.sort = "oldest";
  else if (state.sort === "name") filter.sort = "name";
  else if (state.sort === "rating-desc") filter.sort = "rating-desc";
  else if (state.sort === "date-desc" && state.recencyIntent) filter.sort = "newest";

  if (state.groupBy) filter.group = state.groupBy;

  if (state.resultLimit !== undefined) {
    if (state.recencyIntent) filter.mostRecentN = state.resultLimit;
    else filter.limit = state.resultLimit;
  }
  if (state.offset !== undefined) filter.offset = state.offset;

  if (state.personDisambiguation) {
    filter.personDisambiguation = {
      query: state.personDisambiguation.query,
      optionIds: [...state.personDisambiguation.optionIds],
    };
  }

  return filter;
}
