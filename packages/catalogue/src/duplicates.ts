import { newId } from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";
import { hammingHex } from "./dhash.js";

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

/**
 * Near-duplicate photos by perceptual dHash. Default threshold keeps only
 * near-duplicates (Hamming distance ≤ 8 of 64 bits).
 */
export function findSimilarDuplicates(
  catalogDb: CatalogDb,
  threshold = 8,
  keepMode: "largest" | "oldest" | "newest" = "largest",
): DuplicateGroup[] {
  const rows = catalogDb
    .prepare(
      `SELECT f.id, h.phash, h.sha256
       FROM file f
       JOIN file_hash h ON h.file_id = f.id
       WHERE f.missing = 0 AND f.kind = 'photo' AND h.phash IS NOT NULL`,
    )
    .all() as Array<{ id: string; phash: string; sha256: string | null }>;
  const used = new Set<string>();
  const groups: DuplicateGroup[] = [];
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i]!;
    if (used.has(a.id)) continue;
    const members = [a.id];
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j]!;
      if (used.has(b.id)) continue;
      if (a.sha256 && b.sha256 && a.sha256 === b.sha256) continue; // exact handled separately
      if (hammingHex(a.phash, b.phash) <= threshold) {
        members.push(b.id);
        used.add(b.id);
      }
    }
    if (members.length > 1) {
      used.add(a.id);
      groups.push({
        id: newId(),
        kind: "similar",
        fileIds: members,
        keeperId: pickKeeper(catalogDb, members, keepMode),
      });
    }
  }
  return groups;
}

/** Find similar photos to one id, excluding exact sha256 copies. */
export function findSimilarTo(
  catalogDb: CatalogDb,
  fileId: string,
  threshold = 8,
  limit = 50,
): string[] {
  const self = catalogDb
    .prepare(
      `SELECT h.phash, h.sha256 FROM file_hash h
       JOIN file f ON f.id = h.file_id
       WHERE f.id = ? AND f.kind = 'photo'`,
    )
    .get(fileId) as { phash: string | null; sha256: string | null } | undefined;
  if (!self?.phash) return [];
  const rows = catalogDb
    .prepare(
      `SELECT f.id, h.phash, h.sha256
       FROM file f JOIN file_hash h ON h.file_id = f.id
       WHERE f.missing = 0 AND f.kind = 'photo' AND f.id != ? AND h.phash IS NOT NULL`,
    )
    .all(fileId) as Array<{ id: string; phash: string; sha256: string | null }>;
  return rows
    .filter((r) => !(self.sha256 && r.sha256 === self.sha256))
    .filter((r) => hammingHex(self.phash!, r.phash) <= threshold)
    .slice(0, limit)
    .map((r) => r.id);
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
