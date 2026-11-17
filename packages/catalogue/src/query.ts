import type {
  ItemDetail,
  ItemSummary,
  QueryFilter,
  QueryResult,
  RestrictionLevel,
} from "@mediamaster/shared";
import { tagsIndicateNsfw } from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";

type FileRow = {
  id: string;
  relative_path: string;
  name: string;
  kind: ItemSummary["kind"];
  size: number;
  mtime: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  capture_time: number | null;
  missing: number;
  is_raw: number;
  has_thumb: number;
  file_gps_lat: number | null;
  file_gps_lon: number | null;
  camera: string | null;
  live_primary_id?: string | null;
  live_companion_id?: string | null;
  video_codec?: string | null;
  place_country?: string | null;
  place_city?: string | null;
  backup_source?: string | null;
  origin_path?: string | null;
  message_chat_id?: string | null;
  message_id?: string | null;
};

type OverlayRow = {
  caption: string | null;
  notes: string | null;
  rating: number | null;
  date_override: number | null;
  gps_lat: number | null;
  gps_lon: number | null;
  gps_cleared: number;
  archived: number;
};

export function queryCatalog(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  catalogId: string,
  filter: QueryFilter,
  restriction: RestrictionLevel,
): QueryResult {
  const where: string[] = [];
  const params: unknown[] = [];

  if (filter.recentlyDeleted) {
    // Recently deleted is served from overlay table via a separate path.
    return { items: [], total: 0, revision: currentRevision(catalogDb) };
  }

  where.push("missing = 0");

  if (filter.kind && filter.kind !== "any") {
    where.push("kind = ?");
    params.push(filter.kind);
  }

  const textQ = filter.text?.trim() || "";
  // Default union preserves prior personIds API; NL sets personMatch=all for "and" queries.
  const personMatch = filter.personMatch ?? "any";
  const personFileIds = filter.personIds?.length
    ? fileIdsForPersonFilter(catalogDb, overlayDb, filter.personIds, personMatch)
    : null;
  // Bare name search keeps text alongside personIds → person ∪ caption/tag/name.
  // People-only queries (no text) still short-circuit on empty person hits.
  if (personFileIds && personFileIds.size === 0 && !textQ) {
    return { items: [], total: 0, revision: currentRevision(catalogDb) };
  }

  const broadTextIds = textQ
    ? fileIdsMatchingBroadText(catalogDb, overlayDb, textQ)
    : null;
  let candidateIds: Set<string> | null = null;
  if (broadTextIds && personFileIds) {
    candidateIds = new Set(broadTextIds);
    for (const id of personFileIds) candidateIds.add(id);
  } else if (broadTextIds) {
    candidateIds = broadTextIds;
  } else if (personFileIds) {
    candidateIds = personFileIds;
  }
  if (candidateIds && candidateIds.size === 0) {
    return { items: [], total: 0, revision: currentRevision(catalogDb) };
  }

  // SQLite default variable limit is 999; leave room for other WHERE params.
  const candidateSqlOk =
    candidateIds != null && candidateIds.size > 0 && candidateIds.size <= 900;
  if (candidateSqlOk) {
    const ids = [...candidateIds!];
    where.push(`id IN (${ids.map(() => "?").join(",")})`);
    params.push(...ids);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const order =
    filter.sort === "oldest"
      ? "mtime ASC"
      : filter.sort === "name"
        ? "name COLLATE NOCASE ASC"
        : "mtime DESC";

  let limit = Math.min(Math.max(filter.limit ?? 100, 1), 100_000);
  if (filter.mostRecentN) limit = Math.min(filter.mostRecentN, 100_000);
  const offset = filter.mostRecentN ? 0 : Math.max(filter.offset ?? 0, 0);

  const rows = catalogDb
    .prepare(
      `SELECT id, relative_path, name, kind, size, mtime, width, height, duration, capture_time,
              missing, is_raw, has_thumb, file_gps_lat, file_gps_lon, camera,
              live_primary_id, live_companion_id, video_codec, place_country, place_city, backup_source,
              origin_path, message_chat_id, message_id
       FROM file ${whereSql} ORDER BY ${order}`,
    )
    .all(...params) as FileRow[];

  const lookups = loadQueryLookups(catalogDb, overlayDb);
  let items = rows.map((r) => toSummary(catalogId, r, lookups));
  if (candidateIds && !candidateSqlOk) {
    items = items.filter((i) => candidateIds!.has(i.id));
  }

  // Album membership filter
  if (filter.albumId && overlayDb) {
    const ids = new Set(
      (
        overlayDb
          .prepare(`SELECT file_id FROM album_item WHERE album_id = ?`)
          .all(filter.albumId) as { file_id: string }[]
      ).map((r) => r.file_id),
    );
    items = items.filter((i) => ids.has(i.id));
  }

  items = items.filter((item) => passesOverlayFilters(item, filter, overlayDb));
  items = items.filter((item) =>
    passesRestriction(item, filter, restriction, lookups.dismissed.has(item.id)),
  );

  if (filter.dateFrom || filter.dateTo) {
    items = items.filter((item) => {
      const t = item.captureTime ?? item.mtime;
      if (filter.dateFrom && t < filter.dateFrom) return false;
      if (filter.dateTo && t > filter.dateTo) return false;
      return true;
    });
  }

  if (filter.hasGeo === true) {
    items = items.filter((i) => i.gpsLat != null && i.gpsLon != null);
  }
  if (filter.hasGeo === false) {
    items = items.filter((i) => i.gpsLat == null || i.gpsLon == null);
  }
  // Default: hide motion companions so a Live Photo is one thumbnail.
  if (filter.hideLiveCompanions !== false) {
    items = items.filter((i) => !i.isLiveCompanion);
  }
  // Default: one thumbnail per stack (the cover).
  if (!filter.showStackMembers && overlayDb) {
    const covers = new Map<string, string>();
    for (const row of readAll<{ id: string; cover_file_id: string | null }>(
      overlayDb,
      `SELECT id, cover_file_id FROM stack`,
    )) {
      if (row.cover_file_id) {
        covers.set(row.id, row.cover_file_id);
        continue;
      }
      const first = overlayDb
        .prepare(
          `SELECT file_id FROM stack_item WHERE stack_id = ? ORDER BY sort_order, file_id LIMIT 1`,
        )
        .get(row.id) as { file_id: string } | undefined;
      if (first) covers.set(row.id, first.file_id);
    }
    if (covers.size) {
      items = items.filter((i) => {
        if (!i.stackId) return true;
        const cover = covers.get(i.stackId);
        return !cover || cover === i.id;
      });
    }
  }
  if (filter.editedOnly) {
    items = items.filter((i) => i.hasEdits);
  }
  if (filter.hasFaces) {
    items = items.filter((i) => i.hasFaces);
  }
  const mappedCount =
    filter.mappedPeopleCount ?? (filter.alone ? 1 : undefined);
  if (mappedCount !== undefined) {
    items = items.filter(
      (i) => (lookups.peopleIdsByFile.get(i.id)?.length ?? 0) === mappedCount,
    );
  }
  if (filter.backupSource) {
    items = items.filter((i) => i.backupSource === filter.backupSource);
  }
  if (filter.messageChatId) {
    const chatId = filter.messageChatId;
    items = items.filter((i) => i.messageChatId === chatId);
  }
  if (filter.placeCountry) {
    const c = filter.placeCountry.toLowerCase();
    items = items.filter((i) => (i.placeCountry || "").toLowerCase() === c);
  }
  if (filter.placeCity || filter.placeQuery) {
    const q = (filter.placeCity || filter.placeQuery || "").toLowerCase();
    items = items.filter(
      (i) =>
        (i.placeCity || "").toLowerCase().includes(q) ||
        (i.placeCountry || "").toLowerCase().includes(q),
    );
  }
  if (filter.peopleAny?.length && !filter.personIds?.length) {
    items = items.filter((i) =>
      filter.peopleAny!.some((name) => personNamed(lookups.peopleNamesByFile.get(i.id), name)),
    );
  }
  if (filter.peopleAll?.length && !filter.personIds?.length) {
    items = items.filter((i) =>
      filter.peopleAll!.every((name) => personNamed(lookups.peopleNamesByFile.get(i.id), name)),
    );
  }
  if (filter.excludePersonIds?.length) {
    const exclude = new Set(filter.excludePersonIds);
    items = items.filter((i) => {
      const ids = lookups.peopleIdsByFile.get(i.id);
      return !ids?.some((id) => exclude.has(id));
    });
  }
  if (filter.peopleExclude?.length) {
    items = items.filter(
      (i) =>
        !filter.peopleExclude!.some((name) =>
          personNamed(lookups.peopleNamesByFile.get(i.id), name),
        ),
    );
  }
  if (filter.mapBounds) {
    const b = filter.mapBounds;
    items = items.filter(
      (i) =>
        i.gpsLat != null &&
        i.gpsLon != null &&
        i.gpsLat <= b.north &&
        i.gpsLat >= b.south &&
        i.gpsLon <= b.east &&
        i.gpsLon >= b.west,
    );
  }

  if (filter.sort === "rating-desc") {
    items.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
  }

  // Broad free-text: rank person > exact tag > caption contains > name/path, then keep prior order.
  if (textQ) {
    const ranked = items.map((item, index) => ({
      item,
      index,
      rank: textRelevanceRank(item, textQ, personFileIds),
    }));
    ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
    items = ranked.map((r) => r.item);
  }

  const total = items.length;
  const page = items.slice(offset, offset + limit);

  const mapSource = items.filter((i) => i.gpsLat != null && i.gpsLon != null);
  const mapPoints =
    mapSource.length > 5000
      ? undefined
      : mapSource.slice(0, 5000).map((i) => ({
          id: i.id,
          lat: i.gpsLat!,
          lon: i.gpsLon!,
        }));

  return {
    items: page,
    total,
    revision: currentRevision(catalogDb),
    mapPoints: mapPoints && mapSource.length > 5000 ? undefined : mapPoints,
    ...(mapSource.length > 5000
      ? { reset: false }
      : {}),
  };
}

/** Name/path contains, caption contains, or exact tag (user / accepted / llm). */
function fileIdsMatchingBroadText(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  text: string,
): Set<string> {
  const ids = new Set<string>();
  const like = `%${text}%`;
  for (const row of catalogDb
    .prepare(
      `SELECT id FROM file WHERE missing = 0 AND (name LIKE ? OR relative_path LIKE ?)`,
    )
    .all(like, like) as { id: string }[]) {
    ids.add(row.id);
  }
  if (!overlayDb) return ids;
  try {
    for (const row of overlayDb
      .prepare(
        `SELECT file_id AS id FROM overlay WHERE caption IS NOT NULL AND caption LIKE ? COLLATE NOCASE`,
      )
      .all(like) as { id: string }[]) {
      ids.add(row.id);
    }
  } catch {
    /* overlay schema missing */
  }
  try {
    for (const row of overlayDb
      .prepare(
        `SELECT DISTINCT file_id AS id FROM overlay_tag
         WHERE lower(tag) = lower(?) AND kind IN ('user','accepted_scene','llm')`,
      )
      .all(text) as { id: string }[]) {
      ids.add(row.id);
    }
  } catch {
    /* overlay_tag missing */
  }
  return ids;
}

/**
 * Lower is better: 0 person, 1 exact tag, 2 caption contains, 3 name/path contains.
 */
export function textRelevanceRank(
  item: ItemSummary,
  text: string,
  personFileIds: Set<string> | null,
): number {
  const needle = text.trim().toLowerCase();
  if (!needle) return 4;
  if (personFileIds?.has(item.id)) return 0;
  if (item.tags.some((t) => t.toLowerCase() === needle)) return 1;
  if ((item.caption || "").toLowerCase().includes(needle)) return 2;
  if (
    item.name.toLowerCase().includes(needle) ||
    item.relativePath.toLowerCase().includes(needle)
  ) {
    return 3;
  }
  return 4;
}

function passesOverlayFilters(
  item: ItemSummary,
  filter: QueryFilter,
  overlayDb: CatalogDb | null,
): boolean {
  if (filter.archived === "only" && !item.archived) return false;
  if (filter.archived === false && item.archived) return false;
  if (filter.archived === undefined && item.archived) return false; // hide archived by default

  if (filter.ratingMin != null && (item.rating ?? 0) < filter.ratingMin) return false;
  if (filter.ratingMax != null && (item.rating ?? 0) > filter.ratingMax) return false;

  if (filter.caption && !(item.caption || "").toLowerCase().includes(filter.caption.toLowerCase())) {
    return false;
  }
  if (filter.notes && !(item.notes || "").toLowerCase().includes(filter.notes.toLowerCase())) {
    return false;
  }
  if (filter.tagsAny?.length) {
    const set = new Set(item.tags.map((t) => t.toLowerCase()));
    if (!filter.tagsAny.some((t) => set.has(t.toLowerCase()))) return false;
  }
  if (filter.tagsAll?.length) {
    const set = new Set(item.tags.map((t) => t.toLowerCase()));
    if (!filter.tagsAll.every((t) => set.has(t.toLowerCase()))) return false;
  }
  void overlayDb;
  return true;
}

function passesRestriction(
  item: ItemSummary,
  filter: QueryFilter,
  restriction: RestrictionLevel,
  dismissed: boolean,
): boolean {
  const isNsfw = item.nsfw && !(restriction !== "block_nsfw" && dismissed);

  if (restriction === "block_nsfw") {
    if (isNsfw) return false;
    if (filter.nsfwMode === "only") return false; // disabled under block
    return true;
  }
  if (restriction === "hide_nsfw") {
    if (filter.nsfwMode === "only") return isNsfw;
    if (filter.nsfwMode === "include") return true;
    return !isNsfw; // hidden by default
  }
  // allow_nsfw
  if (filter.nsfwMode === "only") return isNsfw;
  if (filter.nsfwMode === "exclude") return !isNsfw;
  return true;
}

export function getItem(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  catalogId: string,
  fileId: string,
  restriction: RestrictionLevel = "block_nsfw",
): ItemSummary | null {
  const r = catalogDb
    .prepare(
      `SELECT id, relative_path, name, kind, size, mtime, width, height, duration, capture_time,
              missing, is_raw, has_thumb, file_gps_lat, file_gps_lon, camera,
              live_primary_id, live_companion_id, video_codec, place_country, place_city, backup_source,
              origin_path, message_chat_id, message_id
       FROM file WHERE id = ? AND missing = 0`,
    )
    .get(fileId) as FileRow | undefined;
  if (!r) return null;
  const lookups = lookupForFile(catalogDb, overlayDb, fileId);
  const item = toSummary(catalogId, r, lookups);
  if (!passesRestriction(item, {}, restriction, lookups.dismissed.has(fileId))) return null;
  return item;
}

export function getItemDetail(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  catalogId: string,
  fileId: string,
  restriction: RestrictionLevel = "block_nsfw",
): ItemDetail | null {
  const base = getItem(catalogDb, overlayDb, catalogId, fileId, restriction);
  if (!base) return null;
  const overlay = overlayDb
    ? (overlayDb.prepare(`SELECT * FROM overlay WHERE file_id = ?`).get(fileId) as
        | OverlayRow
        | undefined)
    : undefined;
  const hash = catalogDb
    .prepare(`SELECT sha256 FROM file_hash WHERE file_id = ?`)
    .get(fileId) as { sha256: string | null } | undefined;
  const file = catalogDb
    .prepare(`SELECT file_gps_lat, file_gps_lon, camera FROM file WHERE id = ?`)
    .get(fileId) as {
    file_gps_lat: number | null;
    file_gps_lon: number | null;
    camera: string | null;
  };

  let suggestedTags: Array<{ tag: string; confidence: number | null }> = [];
  let displayTags = base.tags;
  let captionSource: "user" | "ai" | null = null;
  if (overlayDb) {
    const tagRows = overlayDb
      .prepare(`SELECT tag, kind, confidence FROM overlay_tag WHERE file_id = ?`)
      .all(fileId) as Array<{ tag: string; kind: string; confidence: number | null }>;
    displayTags = tagRows
      .filter((t) => t.kind === "user" || t.kind === "accepted_scene")
      .map((t) => t.tag);
    suggestedTags = tagRows
      .filter((t) => t.kind === "llm")
      .map((t) => ({ tag: t.tag, confidence: t.confidence }));
    const src = (overlay as { caption_source?: string | null } | undefined)?.caption_source;
    captionSource = src === "user" || src === "ai" ? src : null;
  }

  return {
    ...base,
    tags: displayTags,
    suggestedTags,
    captionSource,
    dateOverride: overlay?.date_override ?? null,
    gpsCleared: !!overlay?.gps_cleared,
    fileGpsLat: file.file_gps_lat,
    fileGpsLon: file.file_gps_lon,
    sha256: hash?.sha256 ?? null,
    camera: file.camera,
    technical: {
      width: base.width,
      height: base.height,
      size: base.size,
      mtime: base.mtime,
      captureTime: base.captureTime,
      camera: file.camera,
      sha256: hash?.sha256 ?? null,
      path: base.relativePath,
    },
  };
}

type QueryLookups = {
  overlayByFile: Map<string, OverlayRow>;
  tagsByFile: Map<string, string[]>;
  nsfwFlagged: Set<string>;
  faces: Set<string>;
  edits: Set<string>;
  stackByFile: Map<string, string>;
  dismissed: Set<string>;
  peopleNamesByFile: Map<string, string[]>;
  peopleIdsByFile: Map<string, string[]>;
};

function emptyLookups(): QueryLookups {
  return {
    overlayByFile: new Map(),
    tagsByFile: new Map(),
    nsfwFlagged: new Set(),
    faces: new Set(),
    edits: new Set(),
    stackByFile: new Map(),
    dismissed: new Set(),
    peopleNamesByFile: new Map(),
    peopleIdsByFile: new Map(),
  };
}

function personNamed(names: string[] | undefined, wanted: string): boolean {
  if (!names?.length) return false;
  const w = wanted.trim().toLowerCase();
  if (!w) return false;
  return names.some((n) => {
    const ln = n.toLowerCase();
    return ln === w || ln.startsWith(`${w} `);
  });
}

function readAll<T>(db: CatalogDb, sql: string): T[] {
  try {
    return db.prepare(sql).all() as T[];
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes("no such table")) return [];
    throw e;
  }
}

/** Assigned faces + person file tags → distinct file IDs for the given person IDs (union). */
export function fileIdsForPersonIds(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  personIds: string[],
): Set<string> {
  return fileIdsForPersonFilter(catalogDb, overlayDb, personIds, "any");
}

/** Union (`any`) or intersection (`all`) of files that include the given assigned people. */
export function fileIdsForPersonFilter(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  personIds: string[],
  match: "any" | "all" = "any",
): Set<string> {
  if (!overlayDb || !personIds.length) return new Set();
  if (match !== "all" || personIds.length === 1) {
    return fileIdsForSinglePersonUnion(catalogDb, overlayDb, personIds);
  }
  let intersection: Set<string> | null = null;
  for (const personId of personIds) {
    const files = fileIdsForSinglePersonUnion(catalogDb, overlayDb, [personId]);
    if (!intersection) intersection = files;
    else {
      for (const id of [...intersection]) {
        if (!files.has(id)) intersection.delete(id);
      }
    }
    if (intersection.size === 0) return intersection;
  }
  return intersection ?? new Set();
}

function fileIdsForSinglePersonUnion(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb,
  personIds: string[],
): Set<string> {
  const out = new Set<string>();
  if (!personIds.length) return out;
  const placeholders = personIds.map(() => "?").join(",");
  let faceIds: { face_id: string }[] = [];
  try {
    faceIds = overlayDb
      .prepare(
        `SELECT face_id FROM face_assignment
         WHERE status = 'assigned' AND person_id IN (${placeholders})`,
      )
      .all(...personIds) as { face_id: string }[];
  } catch {
    faceIds = [];
  }

  const chunkSize = 900;
  for (let i = 0; i < faceIds.length; i += chunkSize) {
    const chunk = faceIds.slice(i, i + chunkSize);
    const facePlaceholders = chunk.map(() => "?").join(",");
    try {
      const rows = catalogDb
        .prepare(
          `SELECT DISTINCT file_id FROM face_detection WHERE id IN (${facePlaceholders})`,
        )
        .all(...chunk.map((r) => r.face_id)) as { file_id: string }[];
      for (const row of rows) out.add(row.file_id);
    } catch {
      /* table missing */
    }
  }

  try {
    const tagged = overlayDb
      .prepare(
        `SELECT DISTINCT file_id FROM person_file_tag WHERE person_id IN (${placeholders})`,
      )
      .all(...personIds) as { file_id: string }[];
    for (const row of tagged) out.add(row.file_id);
  } catch {
    /* table missing */
  }
  return out;
}

type LiteFileRow = {
  id: string;
  relative_path: string;
  name: string;
  kind: ItemSummary["kind"];
  size: number;
  mtime: number;
  width: number | null;
  height: number | null;
  duration: number | null;
  capture_time: number | null;
  missing: number;
  is_raw: number;
  has_thumb: number;
};

function toLiteSummary(catalogId: string, r: LiteFileRow): ItemSummary {
  return {
    id: r.id,
    catalogId,
    relativePath: r.relative_path,
    name: r.name,
    kind: r.kind,
    size: r.size,
    mtime: r.mtime,
    width: r.width,
    height: r.height,
    duration: r.duration,
    captureTime: r.capture_time,
    rating: null,
    caption: null,
    notes: null,
    tags: [],
    archived: false,
    gpsLat: null,
    gpsLon: null,
    missing: !!r.missing,
    raw: !!r.is_raw,
    hasThumb: !!r.has_thumb,
    nsfw: false,
  };
}

/**
 * Lightweight person photo listing: assigned faces + file tags, SQL LIMIT, no full lookup tables.
 * Used by the People detail grid — not Browse.
 */
export function queryPersonPreview(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  catalogId: string,
  personId: string,
  opts: { limit?: number; offset?: number; sort?: "newest" | "oldest" } = {},
): { items: ItemSummary[]; total: number } {
  const fileIds = fileIdsForPersonIds(catalogDb, overlayDb, [personId]);
  if (!fileIds.size) return { items: [], total: 0 };

  const limit = Math.min(Math.max(opts.limit ?? 48, 1), 10_000);
  const offset = Math.max(opts.offset ?? 0, 0);
  const order = opts.sort === "oldest" ? "mtime ASC" : "mtime DESC";
  const ids = [...fileIds];
  const total = ids.length;

  const pageIds: string[] = [];
  if (ids.length <= 900) {
    const placeholders = ids.map(() => "?").join(",");
    const ranked = catalogDb
      .prepare(`SELECT id FROM file WHERE id IN (${placeholders}) ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...ids, limit, offset) as Array<{ id: string }>;
    pageIds.push(...ranked.map((r) => r.id));
  } else {
    const ranked: Array<{ id: string; mtime: number }> = [];
    const chunkSize = 900;
    for (let i = 0; i < ids.length; i += chunkSize) {
      const chunk = ids.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      const rows = catalogDb
        .prepare(`SELECT id, mtime FROM file WHERE id IN (${placeholders})`)
        .all(...chunk) as Array<{ id: string; mtime: number }>;
      ranked.push(...rows);
    }
    ranked.sort((a, b) => (opts.sort === "oldest" ? a.mtime - b.mtime : b.mtime - a.mtime));
    pageIds.push(...ranked.slice(offset, offset + limit).map((r) => r.id));
  }

  if (!pageIds.length) return { items: [], total };

  const byId = new Map<string, ItemSummary>();
  const chunkSize = 900;
  for (let i = 0; i < pageIds.length; i += chunkSize) {
    const chunk = pageIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = catalogDb
      .prepare(
        `SELECT id, relative_path, name, kind, size, mtime, width, height, duration, capture_time,
                missing, is_raw, has_thumb
         FROM file WHERE id IN (${placeholders})`,
      )
      .all(...chunk) as LiteFileRow[];
    for (const row of rows) byId.set(row.id, toLiteSummary(catalogId, row));
  }

  const items = pageIds.map((id) => byId.get(id)).filter((x): x is ItemSummary => !!x);
  return { items, total };
}

/** One pass over overlay/nsfw/face tables. Per-file queries stall the catalogue for seconds. */
function loadQueryLookups(catalogDb: CatalogDb, overlayDb: CatalogDb | null): QueryLookups {
  const lookups = emptyLookups();
  for (const row of readAll<{ file_id: string; flagged: number }>(
    catalogDb,
    `SELECT file_id, flagged FROM nsfw_cache`,
  )) {
    if (row.flagged) lookups.nsfwFlagged.add(row.file_id);
  }
  const faceFile = new Map<string, string>();
  for (const row of readAll<{ id: string; file_id: string }>(
    catalogDb,
    `SELECT id, file_id FROM face_detection`,
  )) {
    lookups.faces.add(row.file_id);
    faceFile.set(row.id, row.file_id);
  }
  if (!overlayDb) return lookups;
  const personName = new Map<string, string>();
  for (const row of readAll<{ id: string; name: string }>(overlayDb, `SELECT id, name FROM person`)) {
    personName.set(row.id, row.name);
  }
  const addPersonOnFile = (fileId: string, personId: string) => {
    const name = personName.get(personId);
    if (!name) return;
    const list = lookups.peopleNamesByFile.get(fileId);
    if (list) {
      if (!list.includes(name)) list.push(name);
    } else {
      lookups.peopleNamesByFile.set(fileId, [name]);
    }
    const ids = lookups.peopleIdsByFile.get(fileId);
    if (ids) {
      if (!ids.includes(personId)) ids.push(personId);
    } else {
      lookups.peopleIdsByFile.set(fileId, [personId]);
    }
  };

  for (const row of readAll<{ face_id: string; person_id: string | null; status: string }>(
    overlayDb,
    `SELECT face_id, person_id, status FROM face_assignment WHERE person_id IS NOT NULL`,
  )) {
    if (row.status !== "assigned" || !row.person_id) continue;
    const fileId = faceFile.get(row.face_id);
    if (!fileId) continue;
    addPersonOnFile(fileId, row.person_id);
  }
  for (const row of readAll<{ file_id: string; person_id: string }>(
    overlayDb,
    `SELECT file_id, person_id FROM person_file_tag`,
  )) {
    addPersonOnFile(row.file_id, row.person_id);
  }
  for (const row of readAll<OverlayRow & { file_id: string }>(overlayDb, `SELECT * FROM overlay`)) {
    lookups.overlayByFile.set(row.file_id, row);
  }
  for (const row of readAll<{ file_id: string; tag: string }>(
    overlayDb,
    `SELECT file_id, tag FROM overlay_tag WHERE kind IN ('user','accepted_scene','llm')`,
  )) {
    const tags = lookups.tagsByFile.get(row.file_id);
    if (tags) tags.push(row.tag);
    else lookups.tagsByFile.set(row.file_id, [row.tag]);
  }
  for (const row of readAll<{ file_id: string }>(
    overlayDb,
    `SELECT file_id FROM edit_project WHERE has_edits = 1`,
  )) {
    lookups.edits.add(row.file_id);
  }
  for (const row of readAll<{ file_id: string; stack_id: string }>(
    overlayDb,
    `SELECT file_id, stack_id FROM stack_item`,
  )) {
    if (!lookups.stackByFile.has(row.file_id)) lookups.stackByFile.set(row.file_id, row.stack_id);
  }
  for (const row of readAll<{ file_id: string }>(overlayDb, `SELECT file_id FROM nsfw_dismissal`)) {
    lookups.dismissed.add(row.file_id);
  }
  return lookups;
}

function lookupForFile(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  fileId: string,
): QueryLookups {
  const lookups = emptyLookups();
  const nsfwFlag = catalogDb
    .prepare(`SELECT flagged FROM nsfw_cache WHERE file_id = ?`)
    .get(fileId) as { flagged: number } | undefined;
  if (nsfwFlag?.flagged) lookups.nsfwFlagged.add(fileId);
  try {
    const face = catalogDb
      .prepare(`SELECT 1 AS x FROM face_detection WHERE file_id = ? LIMIT 1`)
      .get(fileId);
    if (face) lookups.faces.add(fileId);
  } catch {
    /* table missing */
  }
  if (!overlayDb) return lookups;
  const overlay = overlayDb.prepare(`SELECT * FROM overlay WHERE file_id = ?`).get(fileId) as
    | OverlayRow
    | undefined;
  if (overlay) lookups.overlayByFile.set(fileId, overlay);
  const tags = (
    overlayDb
      .prepare(
        `SELECT tag FROM overlay_tag WHERE file_id = ? AND kind IN ('user','accepted_scene','llm')`,
      )
      .all(fileId) as { tag: string }[]
  ).map((t) => t.tag);
  if (tags.length) lookups.tagsByFile.set(fileId, tags);
  try {
    const edit = overlayDb
      .prepare(`SELECT 1 AS x FROM edit_project WHERE file_id = ? AND has_edits = 1`)
      .get(fileId);
    if (edit) lookups.edits.add(fileId);
  } catch {
    /* table missing */
  }
  try {
    const stack = overlayDb.prepare(`SELECT stack_id FROM stack_item WHERE file_id = ?`).get(fileId) as
      | { stack_id: string }
      | undefined;
    if (stack) lookups.stackByFile.set(fileId, stack.stack_id);
  } catch {
    /* table missing */
  }
  const dismissed = overlayDb
    .prepare(`SELECT 1 AS x FROM nsfw_dismissal WHERE file_id = ?`)
    .get(fileId);
  if (dismissed) lookups.dismissed.add(fileId);
  return lookups;
}

function toSummary(catalogId: string, r: FileRow, lookups: QueryLookups): ItemSummary {
  const overlay = lookups.overlayByFile.get(r.id);
  const tags = lookups.tagsByFile.get(r.id) ?? [];
  const tagNsfw = tagsIndicateNsfw(tags);

  let gpsLat: number | null = r.file_gps_lat;
  let gpsLon: number | null = r.file_gps_lon;
  if (overlay?.gps_cleared) {
    gpsLat = null;
    gpsLon = null;
  } else if (overlay?.gps_lat != null && overlay?.gps_lon != null) {
    gpsLat = overlay.gps_lat;
    gpsLon = overlay.gps_lon;
  }

  return {
    id: r.id,
    catalogId,
    relativePath: r.relative_path,
    name: r.name,
    kind: r.kind,
    size: r.size,
    mtime: r.mtime,
    width: r.width,
    height: r.height,
    duration: r.duration,
    captureTime: overlay?.date_override ?? r.capture_time,
    rating: overlay?.rating ?? null,
    caption: overlay?.caption ?? null,
    notes: overlay?.notes ?? null,
    tags,
    archived: !!overlay?.archived,
    gpsLat,
    gpsLon,
    missing: !!r.missing,
    raw: !!r.is_raw,
    hasThumb: !!r.has_thumb,
    nsfw: lookups.nsfwFlagged.has(r.id) || tagNsfw,
    liveCompanionId: r.live_companion_id ?? null,
    isLivePrimary: !!r.live_companion_id,
    isLiveCompanion: !!r.live_primary_id,
    videoCodec: r.video_codec ?? null,
    placeCountry: r.place_country ?? null,
    placeCity: r.place_city ?? null,
    hasFaces: lookups.faces.has(r.id),
    hasEdits: lookups.edits.has(r.id),
    stackId: lookups.stackByFile.get(r.id) ?? null,
    backupSource: (r.backup_source as ItemSummary["backupSource"]) ?? null,
    messageChatId: r.message_chat_id ?? null,
    messageId: r.message_id ?? null,
    originPath: r.origin_path ?? null,
  };
}

function currentRevision(catalogDb: CatalogDb): number {
  return (
    catalogDb.prepare(`SELECT COALESCE(MAX(revision), 0) AS r FROM change_log`).get() as {
      r: number;
    }
  ).r;
}
