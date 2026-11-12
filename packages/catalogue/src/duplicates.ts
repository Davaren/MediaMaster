import { newId } from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";

export type DuplicateGroup = {
  id: string;
  kind: "exact" | "similar";
  fileIds: string[];
  keeperId: string | null;
};

/** Exact duplicates: same size + same sha256. */
export function findExactDuplicates(catalogDb: CatalogDb): DuplicateGroup[] {
  const rows = catalogDb
    .prepare(
      `SELECT h.sha256, f.size, GROUP_CONCAT(f.id) AS ids
       FROM file_hash h
       JOIN file f ON f.id = h.file_id
       WHERE f.missing = 0 AND h.sha256 IS NOT NULL
       GROUP BY h.sha256, f.size
       HAVING COUNT(*) > 1`,
    )
    .all() as Array<{ sha256: string; size: number; ids: string }>;

  return rows.map((r) => {
    const fileIds = r.ids.split(",");
    return {
      id: newId(),
      kind: "exact" as const,
      fileIds,
      keeperId: pickKeeper(catalogDb, fileIds, "largest"),
    };
  });
}

export function pickKeeper(
  catalogDb: CatalogDb,
  fileIds: string[],
  policy: "largest" | "oldest" | "newest",
): string {
  const placeholders = fileIds.map(() => "?").join(",");
  const order =
    policy === "oldest"
      ? "mtime ASC"
      : policy === "newest"
        ? "mtime DESC"
        : "size DESC, mtime DESC";
  const row = catalogDb
    .prepare(
      `SELECT id FROM file WHERE id IN (${placeholders}) AND missing = 0 ORDER BY ${order} LIMIT 1`,
    )
    .get(...fileIds) as { id: string } | undefined;
  return row?.id ?? fileIds[0];
}
