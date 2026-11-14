import type {
  ItemDetail,
  ItemSummary,
  QueryFilter,
  QueryResult,
  RestrictionLevel,
} from "@mediamaster/shared";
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
  if (filter.text) {
    where.push("(name LIKE ? OR relative_path LIKE ?)");
    const q = `%${filter.text}%`;
    params.push(q, q);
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
  if (filter.alone) {
    items = items.filter((i) => i.hasFaces);
  }
  if (filter.backupSource) {
    items = items.filter((i) => i.backupSource === filter.backupSource);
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
  if (filter.peopleAny?.length) {
    items = items.filter((i) =>
      filter.peopleAny!.some((name) => personNamed(lookups.peopleNamesByFile.get(i.id), name)),
    );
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

  return {
    ...base,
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
  for (const row of readAll<{ face_id: string; person_id: string | null; status: string }>(
    overlayDb,
    `SELECT face_id, person_id, status FROM face_assignment WHERE person_id IS NOT NULL`,
  )) {
    if (row.status !== "assigned" || !row.person_id) continue;
    const fileId = faceFile.get(row.face_id);
    const name = personName.get(row.person_id);
    if (!fileId || !name) continue;
    const list = lookups.peopleNamesByFile.get(fileId);
    if (list) {
      if (!list.includes(name)) list.push(name);
    } else {
      lookups.peopleNamesByFile.set(fileId, [name]);
    }
  }
  for (const row of readAll<OverlayRow & { file_id: string }>(overlayDb, `SELECT * FROM overlay`)) {
    lookups.overlayByFile.set(row.file_id, row);
  }
  for (const row of readAll<{ file_id: string; tag: string }>(
    overlayDb,
    `SELECT file_id, tag FROM overlay_tag`,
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
    overlayDb.prepare(`SELECT tag FROM overlay_tag WHERE file_id = ?`).all(fileId) as { tag: string }[]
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
  const manualNsfw = tags.some((t) => t.toLowerCase() === "nsfw");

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
    nsfw: lookups.nsfwFlagged.has(r.id) || manualNsfw,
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
