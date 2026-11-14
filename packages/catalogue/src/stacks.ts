import { newId } from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";

export type StackSummary = {
  id: string;
  coverFileId: string | null;
  fileIds: string[];
  createdAt: number;
};

export function listStackMembers(overlay: CatalogDb, stackId: string): string[] {
  return (
    overlay
      .prepare(`SELECT file_id FROM stack_item WHERE stack_id = ? ORDER BY sort_order, file_id`)
      .all(stackId) as { file_id: string }[]
  ).map((r) => r.file_id);
}

export function getStack(overlay: CatalogDb, stackId: string): StackSummary | null {
  const row = overlay
    .prepare(`SELECT id, cover_file_id, created_at FROM stack WHERE id = ?`)
    .get(stackId) as { id: string; cover_file_id: string | null; created_at: number } | undefined;
  if (!row) return null;
  return {
    id: row.id,
    coverFileId: row.cover_file_id,
    fileIds: listStackMembers(overlay, stackId),
    createdAt: row.created_at,
  };
}

export function stackCoverMap(overlay: CatalogDb): Map<string, string> {
  const covers = new Map<string, string>();
  const stacks = overlay
    .prepare(`SELECT id, cover_file_id FROM stack`)
    .all() as { id: string; cover_file_id: string | null }[];
  for (const s of stacks) {
    if (s.cover_file_id) {
      covers.set(s.id, s.cover_file_id);
      continue;
    }
    const first = overlay
      .prepare(`SELECT file_id FROM stack_item WHERE stack_id = ? ORDER BY sort_order, file_id LIMIT 1`)
      .get(s.id) as { file_id: string } | undefined;
    if (first) covers.set(s.id, first.file_id);
  }
  return covers;
}

/** Create a stack from file ids. Items already in other stacks are moved. */
export function createStack(overlay: CatalogDb, fileIds: string[]): StackSummary {
  const unique = [...new Set(fileIds.filter(Boolean))];
  if (unique.length < 2) {
    throw Object.assign(new Error("stack needs at least two items"), { code: "invalid" });
  }
  for (const fileId of unique) {
    const existing = overlay
      .prepare(`SELECT stack_id FROM stack_item WHERE file_id = ?`)
      .get(fileId) as { stack_id: string } | undefined;
    if (existing) removeFromStack(overlay, existing.stack_id, [fileId]);
  }
  const id = newId();
  const cover = unique[0]!;
  const now = Date.now();
  overlay.prepare(`INSERT INTO stack(id, cover_file_id, created_at) VALUES (?, ?, ?)`).run(id, cover, now);
  const insert = overlay.prepare(
    `INSERT INTO stack_item(stack_id, file_id, sort_order) VALUES (?, ?, ?)`,
  );
  unique.forEach((fileId, i) => insert.run(id, fileId, i));
  return getStack(overlay, id)!;
}

export function setStackCover(overlay: CatalogDb, stackId: string, coverFileId: string): void {
  const member = overlay
    .prepare(`SELECT 1 AS x FROM stack_item WHERE stack_id = ? AND file_id = ?`)
    .get(stackId, coverFileId);
  if (!member) {
    throw Object.assign(new Error("cover must be a stack member"), { code: "invalid" });
  }
  overlay.prepare(`UPDATE stack SET cover_file_id = ? WHERE id = ?`).run(coverFileId, stackId);
}

export function addToStack(overlay: CatalogDb, stackId: string, fileIds: string[]): void {
  const stack = overlay.prepare(`SELECT id FROM stack WHERE id = ?`).get(stackId);
  if (!stack) throw Object.assign(new Error("not_found"), { code: "not_found" });
  const max = (
    overlay
      .prepare(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM stack_item WHERE stack_id = ?`)
      .get(stackId) as { m: number }
  ).m;
  const insert = overlay.prepare(
    `INSERT OR IGNORE INTO stack_item(stack_id, file_id, sort_order) VALUES (?, ?, ?)`,
  );
  let i = 0;
  for (const fileId of fileIds) {
    const existing = overlay
      .prepare(`SELECT stack_id FROM stack_item WHERE file_id = ?`)
      .get(fileId) as { stack_id: string } | undefined;
    if (existing?.stack_id === stackId) continue;
    if (existing) removeFromStack(overlay, existing.stack_id, [fileId]);
    insert.run(stackId, fileId, max + 1 + i);
    i += 1;
  }
}

export function removeFromStack(overlay: CatalogDb, stackId: string, fileIds: string[]): void {
  const del = overlay.prepare(`DELETE FROM stack_item WHERE stack_id = ? AND file_id = ?`);
  for (const fileId of fileIds) del.run(stackId, fileId);
  const cover = overlay
    .prepare(`SELECT cover_file_id FROM stack WHERE id = ?`)
    .get(stackId) as { cover_file_id: string | null } | undefined;
  if (cover && cover.cover_file_id && fileIds.includes(cover.cover_file_id)) {
    const next = overlay
      .prepare(`SELECT file_id FROM stack_item WHERE stack_id = ? ORDER BY sort_order LIMIT 1`)
      .get(stackId) as { file_id: string } | undefined;
    overlay
      .prepare(`UPDATE stack SET cover_file_id = ? WHERE id = ?`)
      .run(next?.file_id ?? null, stackId);
  }
  const remaining = (
    overlay.prepare(`SELECT COUNT(*) AS c FROM stack_item WHERE stack_id = ?`).get(stackId) as {
      c: number;
    }
  ).c;
  if (remaining < 2) dissolveStack(overlay, stackId);
}

export function dissolveStack(overlay: CatalogDb, stackId: string): void {
  overlay.prepare(`DELETE FROM stack_item WHERE stack_id = ?`).run(stackId);
  overlay.prepare(`DELETE FROM stack WHERE id = ?`).run(stackId);
}
