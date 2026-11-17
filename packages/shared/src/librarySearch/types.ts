/** Minimal person record for NL person resolution (id + display name). */
export type SearchPerson = {
  id: string;
  name: string;
  photoCount?: number;
};

export type PersonMatchMode = "any" | "all";

export type KindFilter = "all" | "photo" | "video" | "audio";
export type BackupSourceFilter = "all" | "camera" | "messages" | "music";
export type SortMode = "date-desc" | "date-asc" | "name" | "rating-desc";
export type GroupBy = "none" | "year" | "month" | "day" | "type" | "country" | "city";

/** Optional prior-search hints so refinements can keep date ranges. */
export type SearchSessionHints = {
  lastSearchFilters?: import("./librarySearchState.js").LibrarySearchState;
};
