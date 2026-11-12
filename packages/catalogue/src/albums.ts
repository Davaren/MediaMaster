import {
  newId,
  type AlbumSummary,
  type CollectionSummary,
  type QueryFilter,
  type SmartAlbumSummary,
} from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";

export function listAlbums(overlay: CatalogDb): AlbumSummary[] {
  const rows = overlay
    .prepare(`SELECT id, name, cover_file_id, sort_order FROM album ORDER BY sort_order, name`)
    .all() as Array<{ id: string; name: string; cover_file_id: string | null; sort_order: number }>;
  const countStmt = overlay.prepare(`SELECT COUNT(*) AS c FROM album_item WHERE album_id = ?`);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    coverFileId: r.cover_file_id,
    sortOrder: r.sort_order,
    itemCount: (countStmt.get(r.id) as { c: number }).c,
  }));
}

export function createAlbum(overlay: CatalogDb, name: string): AlbumSummary {
  const id = newId();
  const max = (
    overlay.prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM album`).get() as { m: number }
  ).m;
  overlay
    .prepare(
      `INSERT INTO album(id, name, cover_file_id, sort_order, created_at) VALUES (?, ?, NULL, ?, ?)`,
    )
    .run(id, name || "New album", max + 1, Date.now());
  return { id, name: name || "New album", coverFileId: null, itemCount: 0, sortOrder: max + 1 };
}

export function renameAlbum(overlay: CatalogDb, id: string, name: string): void {
  overlay.prepare(`UPDATE album SET name = ? WHERE id = ?`).run(name, id);
}

export function deleteAlbum(overlay: CatalogDb, id: string): void {
  overlay.prepare(`DELETE FROM album_item WHERE album_id = ?`).run(id);
  overlay.prepare(`DELETE FROM collection_album WHERE album_id = ?`).run(id);
  overlay.prepare(`DELETE FROM album WHERE id = ?`).run(id);
}

export function setAlbumCover(overlay: CatalogDb, id: string, coverFileId: string | null): void {
  overlay.prepare(`UPDATE album SET cover_file_id = ? WHERE id = ?`).run(coverFileId, id);
}

export function reorderAlbums(overlay: CatalogDb, orderedIds: string[]): void {
  const stmt = overlay.prepare(`UPDATE album SET sort_order = ? WHERE id = ?`);
  orderedIds.forEach((id, i) => stmt.run(i, id));
}

export function addAlbumItems(
  overlay: CatalogDb,
  albumId: string,
  items: Array<{ fileId: string; catalogId: string }>,
): void {
  const max = (
    overlay
      .prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM album_item WHERE album_id = ?`)
      .get(albumId) as { m: number }
  ).m;
  const stmt = overlay.prepare(
    `INSERT OR IGNORE INTO album_item(album_id, file_id, catalog_id, sort_order) VALUES (?, ?, ?, ?)`,
  );
  items.forEach((it, i) => stmt.run(albumId, it.fileId, it.catalogId, max + 1 + i));
}

export function removeAlbumItems(overlay: CatalogDb, albumId: string, fileIds: string[]): void {
  const stmt = overlay.prepare(`DELETE FROM album_item WHERE album_id = ? AND file_id = ?`);
  for (const id of fileIds) stmt.run(albumId, id);
}

export function listCollections(overlay: CatalogDb): CollectionSummary[] {
  const rows = overlay
    .prepare(`SELECT id, name, sort_order FROM collection ORDER BY sort_order, name`)
    .all() as Array<{ id: string; name: string; sort_order: number }>;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    sortOrder: r.sort_order,
    albumIds: (
      overlay
        .prepare(
          `SELECT album_id FROM collection_album WHERE collection_id = ? ORDER BY sort_order`,
        )
        .all(r.id) as { album_id: string }[]
    ).map((a) => a.album_id),
  }));
}

export function createCollection(overlay: CatalogDb, name: string): CollectionSummary {
  const id = newId();
  const max = (
    overlay.prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM collection`).get() as {
      m: number;
    }
  ).m;
  overlay
    .prepare(`INSERT INTO collection(id, name, sort_order, created_at) VALUES (?, ?, ?, ?)`)
    .run(id, name || "New collection", max + 1, Date.now());
  return { id, name: name || "New collection", albumIds: [], sortOrder: max + 1 };
}

export function deleteCollection(overlay: CatalogDb, id: string): void {
  overlay.prepare(`DELETE FROM collection_album WHERE collection_id = ?`).run(id);
  overlay.prepare(`DELETE FROM collection WHERE id = ?`).run(id);
}

export function setCollectionAlbums(
  overlay: CatalogDb,
  collectionId: string,
  albumIds: string[],
): void {
  overlay.prepare(`DELETE FROM collection_album WHERE collection_id = ?`).run(collectionId);
  const stmt = overlay.prepare(
    `INSERT INTO collection_album(collection_id, album_id, sort_order) VALUES (?, ?, ?)`,
  );
  albumIds.forEach((id, i) => stmt.run(collectionId, id, i));
}

export function listSmartAlbums(overlay: CatalogDb): SmartAlbumSummary[] {
  const rows = overlay
    .prepare(
      `SELECT id, name, filter_json, cover_file_id, sort_order FROM smart_album ORDER BY sort_order, name`,
    )
    .all() as Array<{
    id: string;
    name: string;
    filter_json: string;
    cover_file_id: string | null;
    sort_order: number;
  }>;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    filter: JSON.parse(r.filter_json) as QueryFilter,
    coverFileId: r.cover_file_id,
    sortOrder: r.sort_order,
  }));
}

export function createSmartAlbum(
  overlay: CatalogDb,
  name: string,
  filter: QueryFilter,
): SmartAlbumSummary {
  const id = newId();
  const max = (
    overlay.prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM smart_album`).get() as {
      m: number;
    }
  ).m;
  overlay
    .prepare(
      `INSERT INTO smart_album(id, name, filter_json, cover_file_id, sort_order, created_at)
       VALUES (?, ?, ?, NULL, ?, ?)`,
    )
    .run(id, name || "Smart album", JSON.stringify(filter), max + 1, Date.now());
  return {
    id,
    name: name || "Smart album",
    filter,
    coverFileId: null,
    sortOrder: max + 1,
  };
}

export function updateSmartAlbum(
  overlay: CatalogDb,
  id: string,
  patch: { name?: string; filter?: QueryFilter },
): void {
  if (patch.name) overlay.prepare(`UPDATE smart_album SET name = ? WHERE id = ?`).run(patch.name, id);
  if (patch.filter) {
    overlay
      .prepare(`UPDATE smart_album SET filter_json = ? WHERE id = ?`)
      .run(JSON.stringify(patch.filter), id);
  }
}

export function deleteSmartAlbum(overlay: CatalogDb, id: string): void {
  overlay.prepare(`DELETE FROM smart_album WHERE id = ?`).run(id);
}

export function getSmartAlbumFilter(overlay: CatalogDb, id: string): QueryFilter | null {
  const row = overlay.prepare(`SELECT filter_json FROM smart_album WHERE id = ?`).get(id) as
    | { filter_json: string }
    | undefined;
  return row ? (JSON.parse(row.filter_json) as QueryFilter) : null;
}
