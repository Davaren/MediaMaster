import type { ItemSummary, QueryFilter, QueryResult, RestrictionLevel } from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";

export function queryCatalog(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  catalogId: string,
  filter: QueryFilter,
  _restriction: RestrictionLevel,
): QueryResult {
  // Phase 2: restriction NSFW enforcement deferred until shared NSFW flags exist (Phase 8).
  // Unscored items stay visible (Assumption Q17).
  const where: string[] = ["missing = 0"];
  const params: unknown[] = [];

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

  const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
  const offset = Math.max(filter.offset ?? 0, 0);

  const total = (
    catalogDb.prepare(`SELECT COUNT(*) AS c FROM file ${whereSql}`).get(...params) as {
      c: number;
    }
  ).c;

  const rows = catalogDb
    .prepare(
      `SELECT id, relative_path, name, kind, size, mtime, width, height, duration, capture_time, missing, is_raw, has_thumb
       FROM file ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Array<{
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
  }>;

  const ratingStmt = overlayDb
    ? overlayDb.prepare(`SELECT rating FROM overlay WHERE file_id = ?`)
    : null;

  const items: ItemSummary[] = rows.map((r) => {
    const rating = ratingStmt
      ? ((ratingStmt.get(r.id) as { rating: number | null } | undefined)?.rating ?? null)
      : null;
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
      rating,
      missing: !!r.missing,
      raw: !!r.is_raw,
      hasThumb: !!r.has_thumb,
    };
  });

  if (filter.sort === "rating-desc") {
    items.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
  }

  const revision = (
    catalogDb.prepare(`SELECT COALESCE(MAX(revision), 0) AS r FROM change_log`).get() as {
      r: number;
    }
  ).r;

  return { items, total, revision };
}

export function getItem(
  catalogDb: CatalogDb,
  overlayDb: CatalogDb | null,
  catalogId: string,
  fileId: string,
): ItemSummary | null {
  const r = catalogDb
    .prepare(
      `SELECT id, relative_path, name, kind, size, mtime, width, height, duration, capture_time, missing, is_raw, has_thumb
       FROM file WHERE id = ? AND missing = 0`,
    )
    .get(fileId) as
    | {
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
      }
    | undefined;
  if (!r) return null;
  const rating = overlayDb
    ? ((
        overlayDb.prepare(`SELECT rating FROM overlay WHERE file_id = ?`).get(fileId) as
          | { rating: number | null }
          | undefined
      )?.rating ?? null)
    : null;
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
    rating,
    missing: !!r.missing,
    raw: !!r.is_raw,
    hasThumb: !!r.has_thumb,
  };
}
