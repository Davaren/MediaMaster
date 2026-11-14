import path from "node:path";
import type { CatalogDb } from "./db/catalog.js";

const STILL = new Set([".heic", ".heif", ".jpg", ".jpeg", ".png"]);
const MOTION = new Set([".mov", ".mp4", ".m4v"]);

/**
 * Pair Apple Live Photo stills with same-basename motion companions.
 */
export function linkLivePhotos(db: CatalogDb): number {
  const rows = db
    .prepare(`SELECT id, relative_path, name, extension FROM file WHERE missing = 0`)
    .all() as Array<{ id: string; relative_path: string; name: string; extension: string }>;
  const byStem = new Map<string, { still?: (typeof rows)[0]; motion?: (typeof rows)[0] }>();
  for (const row of rows) {
    const ext = `.${row.extension.toLowerCase().replace(/^\./, "")}`;
    const dir = path.posix.dirname(row.relative_path.replace(/\\/g, "/"));
    const stem = path.posix.basename(row.relative_path.replace(/\\/g, "/")).replace(/\.[^.]+$/, "");
    const key = `${dir}/${stem}`.toLowerCase();
    const slot = byStem.get(key) || {};
    if (STILL.has(ext)) slot.still = row;
    if (MOTION.has(ext)) slot.motion = row;
    byStem.set(key, slot);
  }
  const update = db.prepare(
    `UPDATE file SET live_companion_id = ?, live_primary_id = NULL WHERE id = ?`,
  );
  const updateCompanion = db.prepare(
    `UPDATE file SET live_primary_id = ?, live_companion_id = NULL WHERE id = ?`,
  );
  let linked = 0;
  const tx = db.transaction(() => {
    for (const slot of byStem.values()) {
      if (!slot.still || !slot.motion) continue;
      update.run(slot.motion.id, slot.still.id);
      updateCompanion.run(slot.still.id, slot.motion.id);
      linked += 1;
    }
  });
  tx();
  return linked;
}
