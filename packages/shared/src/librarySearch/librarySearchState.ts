import type {
  BackupSourceFilter,
  GroupBy,
  KindFilter,
  PersonMatchMode,
  SortMode,
} from './types.js';

/** Canonical library search state — UI, omnibox, and agent share this model. */
export interface LibrarySearchState {
  rawInput?: string;
  parsedFromNl?: boolean;

  search?: string;
  personIds?: string[];
  personMatch?: PersonMatchMode;
  excludePersonIds?: string[];
  mappedPeopleCount?: number;
  minRating?: number;
  maxRating?: number;
  tags?: string[];
  tagMatch?: 'any' | 'all';
  captionSearch?: string;
  captionTagOr?: boolean;
  hasFaces?: boolean;
  nsfwOnly?: boolean;
  kind?: KindFilter;
  backupSource?: BackupSourceFilter;
  locationIds?: string[];
  placeIds?: string[];
  placeSearch?: string;
  hasGeo?: boolean;
  geoBounds?: { north: number; south: number; east: number; west: number };
  dateFromMs?: number;
  dateToMs?: number;
  sort?: SortMode;
  groupBy?: GroupBy;
  resultLimit?: number;
  recencyIntent?: boolean;
  offset?: number;

  /** Set when a person name in the query matches multiple people. */
  personDisambiguation?: {
    query: string;
    optionIds: string[];
  };
}

export const defaultLibrarySearchState = (): LibrarySearchState => ({
  sort: 'date-desc',
  kind: 'all',
});

/** Replace-mode merge: fields omitted from a new query reset to library defaults. */
export function normalizeLibrarySearchState(state: LibrarySearchState): LibrarySearchState {
  const next: LibrarySearchState = { ...defaultLibrarySearchState() };
  for (const key of Object.keys(state) as (keyof LibrarySearchState)[]) {
    const value = state[key];
    if (value !== undefined) {
      (next as Record<string, unknown>)[key as string] = value;
    }
  }
  return next;
}

export function hasActiveLibraryFilters(state: LibrarySearchState): boolean {
  return (
    Boolean(state.search?.trim()) ||
    Boolean(state.captionSearch?.trim()) ||
    (state.personIds?.length ?? 0) > 0 ||
    (state.excludePersonIds?.length ?? 0) > 0 ||
    state.mappedPeopleCount !== undefined ||
    state.minRating !== undefined ||
    state.maxRating !== undefined ||
    (state.tags?.length ?? 0) > 0 ||
    state.hasFaces === true ||
    state.nsfwOnly === true ||
    (state.kind !== undefined && state.kind !== 'all') ||
    (state.backupSource !== undefined && state.backupSource !== 'all') ||
    state.dateFromMs !== undefined ||
    state.dateToMs !== undefined ||
    (state.placeIds?.length ?? 0) > 0 ||
    Boolean(state.placeSearch?.trim()) ||
    state.hasGeo !== undefined ||
    state.geoBounds !== undefined ||
    state.resultLimit !== undefined
  );
}
