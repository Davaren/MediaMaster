import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { newId, normalizeLibraryPath } from "@mediamaster/shared";
import { REGISTRY_SCHEMA } from "./db/sql.js";

export type RegistryDb = Database.Database;

export function openRegistry(dataDir: string): RegistryDb {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, "catalogue-registry.sqlite"));
  db.exec(REGISTRY_SCHEMA);
  return db;
}

export function findOrCreateCatalog(
  db: RegistryDb,
  rootPath: string,
): { catalogId: string; reused: boolean; rootPath: string; normalizedPath: string } {
  const normalizedPath = normalizeLibraryPath(rootPath);
  const existing = db
    .prepare(`SELECT id, root_path FROM catalog_registry WHERE normalized_path = ?`)
    .get(normalizedPath) as { id: string; root_path: string } | undefined;
  if (existing) {
    return {
      catalogId: existing.id,
      reused: true,
      rootPath: existing.root_path,
      normalizedPath,
    };
  }
  const catalogId = newId();
  db.prepare(
    `INSERT INTO catalog_registry(id, normalized_path, root_path, created_at) VALUES (?, ?, ?, ?)`,
  ).run(catalogId, normalizedPath, path.resolve(rootPath), Date.now());
  db.prepare(`INSERT INTO mount_refcount(catalog_id, mount_count) VALUES (?, 0)`).run(catalogId);
  return { catalogId, reused: false, rootPath: path.resolve(rootPath), normalizedPath };
}

export function getCatalog(db: RegistryDb, catalogId: string) {
  return db
    .prepare(`SELECT id, normalized_path, root_path, created_at FROM catalog_registry WHERE id = ?`)
    .get(catalogId) as
    | { id: string; normalized_path: string; root_path: string; created_at: number }
    | undefined;
}

export function setMountCount(db: RegistryDb, catalogId: string, count: number): void {
  db.prepare(
    `INSERT INTO mount_refcount(catalog_id, mount_count) VALUES (?, ?)
     ON CONFLICT(catalog_id) DO UPDATE SET mount_count = excluded.mount_count`,
  ).run(catalogId, count);
}

export function getMountCount(db: RegistryDb, catalogId: string): number {
  const row = db
    .prepare(`SELECT mount_count FROM mount_refcount WHERE catalog_id = ?`)
    .get(catalogId) as { mount_count: number } | undefined;
  return row?.mount_count ?? 0;
}

/**
 * Force mount_refcount to match the deployment DB's profile_mount rows.
 * Counts not listed are zeroed so stale inflated refcounts cannot block purge
 * or falsely mark a catalog as shared.
 */
export function reconcileMountCounts(
  db: RegistryDb,
  counts: Array<{ catalogId: string; mountCount: number }>,
): { updated: number } {
  const seen = new Set<string>();
  const upsert = db.prepare(
    `INSERT INTO mount_refcount(catalog_id, mount_count) VALUES (?, ?)
     ON CONFLICT(catalog_id) DO UPDATE SET mount_count = excluded.mount_count`,
  );
  let updated = 0;
  const tx = db.transaction(() => {
    for (const row of counts) {
      if (!row.catalogId) continue;
      const next = Math.max(0, Math.floor(row.mountCount));
      const prev = getMountCount(db, row.catalogId);
      upsert.run(row.catalogId, next);
      seen.add(row.catalogId);
      if (prev !== next) updated += 1;
    }
    const all = db.prepare(`SELECT catalog_id, mount_count FROM mount_refcount`).all() as Array<{
      catalog_id: string;
      mount_count: number;
    }>;
    for (const row of all) {
      if (seen.has(row.catalog_id)) continue;
      if (row.mount_count !== 0) {
        upsert.run(row.catalog_id, 0);
        updated += 1;
      }
    }
  });
  tx();
  return { updated };
}

export function updateCatalogRoot(db: RegistryDb, catalogId: string, newPath: string): void {
  const normalizedPath = normalizeLibraryPath(newPath);
  db.prepare(
    `UPDATE catalog_registry SET root_path = ?, normalized_path = ? WHERE id = ?`,
  ).run(path.resolve(newPath), normalizedPath, catalogId);
}

export function purgeCatalog(db: RegistryDb, dataDir: string, catalogId: string): void {
  const count = getMountCount(db, catalogId);
  if (count > 0) {
    const err = new Error("catalog_in_use");
    (err as Error & { code: string }).code = "catalog_in_use";
    throw err;
  }
  db.prepare(`DELETE FROM catalog_registry WHERE id = ?`).run(catalogId);
  db.prepare(`DELETE FROM mount_refcount WHERE catalog_id = ?`).run(catalogId);
  db.prepare(`DELETE FROM scan_state WHERE catalog_id = ?`).run(catalogId);
  for (const sub of ["catalogs", "caches"]) {
    const p = path.join(dataDir, sub, catalogId);
    fs.rmSync(p, { recursive: true, force: true });
  }
}
