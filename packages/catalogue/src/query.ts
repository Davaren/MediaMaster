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

  let limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
  if (filter.mostRecentN) limit = Math.min(filter.mostRecentN, 500);
  const offset = filter.mostRecentN ? 0 : Math.max(filter.offset ?? 0, 0);

  const rows = catalogDb
    .prepare(
      `SELECT id, relative_path, name, kind, size, mtime, width, height, duration, capture_time,
              missing, is_raw, has_thumb, file_gps_lat, file_gps_lon, camera
       FROM file ${whereSql} ORDER BY ${order}`,
    )
    .all(...params) as FileRow[];

  let items = rows.map((r) => toSummary(catalogDb, overlayDb, catalogId, r));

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
  items = items.filter((item) => passesRestriction(item, filter, restriction, overlayDb));

  if (filter.dateFrom || filter.dateTo) {
    items = items.filter((item) => {
      const t = item.captureTime ?? item.mtime;
      if (filter.dateFrom && t < filter.dateFrom) return false;
      if (filter.dateTo && t > filter.dateTo) return false;
      return true;
    });
  }

  if (filter.hasGeo) {
    items = items.filter((i) => i.gpsLat != null && i.gpsLon != null);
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
  overlayDb: CatalogDb | null,
): boolean {
  const dismissed =
    !!overlayDb &&
    !!(
      overlayDb.prepare(`SELECT 1 AS x FROM nsfw_dismissal WHERE file_id = ?`).get(item.id) as
        | { x: number }
        | undefined
    );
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
              missing, is_raw, has_thumb, file_gps_lat, file_gps_lon, camera
       FROM file WHERE id = ? AND missing = 0`,
    )
    .get(fileId) as FileRow | undefined;
  if (!r) return null;
  const item = toSummary(catalogDb, overlayDb, catalogId, r);
  if (!passesRestriction(item, {}, restriction, overlayDb)) return null;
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

function toSummary(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  catalogId: string,
  r: FileRow,
): ItemSummary {
  const overlay = overlayDb
    ? (overlayDb.prepare(`SELECT * FROM overlay WHERE file_id = ?`).get(r.id) as
        | OverlayRow
        | undefined)
    : undefined;
  const tags = overlayDb
    ? (
        overlayDb
          .prepare(`SELECT tag FROM overlay_tag WHERE file_id = ?`)
          .all(r.id) as { tag: string }[]
      ).map((t) => t.tag)
    : [];
  const nsfwFlag = catalogDb
    .prepare(`SELECT flagged FROM nsfw_cache WHERE file_id = ?`)
    .get(r.id) as { flagged: number } | undefined;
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
    nsfw: !!(nsfwFlag?.flagged || manualNsfw),
  };
}

function currentRevision(catalogDb: CatalogDb): number {
  return (
    catalogDb.prepare(`SELECT COALESCE(MAX(revision), 0) AS r FROM change_log`).get() as {
      r: number;
    }
  ).r;
}
