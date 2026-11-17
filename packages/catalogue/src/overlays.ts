import type { CatalogDb } from "./db/catalog.js";

export type OverlayPatch = {
  caption?: string | null;
  notes?: string | null;
  rating?: number | null;
  dateOverride?: number | null;
  /** Shift effective capture date by this many milliseconds (batch). */
  dateShiftMs?: number;
  gpsLat?: number | null;
  gpsLon?: number | null;
  gpsCleared?: boolean;
  archived?: boolean;
  tags?: string[];
};

export function patchOverlay(overlay: CatalogDb, fileId: string, patch: OverlayPatch): void {
  const existing = overlay.prepare(`SELECT file_id FROM overlay WHERE file_id = ?`).get(fileId);
  if (!existing) {
    overlay
      .prepare(
        `INSERT INTO overlay(file_id, caption, notes, rating, date_override, gps_lat, gps_lon, gps_cleared, archived)
         VALUES (?, NULL, NULL, NULL, NULL, NULL, NULL, 0, 0)`,
      )
      .run(fileId);
  }

  if (patch.caption !== undefined) {
    overlay.prepare(`UPDATE overlay SET caption = ?, caption_source = 'user' WHERE file_id = ?`).run(
      patch.caption,
      fileId,
    );
  }
  if (patch.notes !== undefined) {
    overlay.prepare(`UPDATE overlay SET notes = ? WHERE file_id = ?`).run(patch.notes, fileId);
  }
  if (patch.rating !== undefined) {
    overlay.prepare(`UPDATE overlay SET rating = ? WHERE file_id = ?`).run(patch.rating, fileId);
  }
  if (patch.dateOverride !== undefined) {
    overlay
      .prepare(`UPDATE overlay SET date_override = ? WHERE file_id = ?`)
      .run(patch.dateOverride, fileId);
  }
  if (patch.gpsCleared === true) {
    overlay
      .prepare(`UPDATE overlay SET gps_cleared = 1, gps_lat = NULL, gps_lon = NULL WHERE file_id = ?`)
      .run(fileId);
  } else if (patch.gpsLat !== undefined || patch.gpsLon !== undefined) {
    overlay
      .prepare(`UPDATE overlay SET gps_cleared = 0, gps_lat = ?, gps_lon = ? WHERE file_id = ?`)
      .run(patch.gpsLat ?? null, patch.gpsLon ?? null, fileId);
  }
  if (patch.archived !== undefined) {
    overlay
      .prepare(`UPDATE overlay SET archived = ? WHERE file_id = ?`)
      .run(patch.archived ? 1 : 0, fileId);
  }
  if (patch.tags) {
    overlay.prepare(`DELETE FROM overlay_tag WHERE file_id = ? AND kind = 'user'`).run(fileId);
    const stmt = overlay.prepare(
      `INSERT OR IGNORE INTO overlay_tag(file_id, tag, kind) VALUES (?, ?, 'user')`,
    );
    for (const tag of patch.tags) {
      const t = tag.trim();
      if (t) stmt.run(fileId, t);
    }
  }
}

export function listTagSuggestions(overlay: CatalogDb, prefix = "", limit = 30): string[] {
  const rows = overlay
    .prepare(
      `SELECT tag, COUNT(*) AS c FROM overlay_tag
       WHERE kind IN ('user','accepted_scene','llm') AND tag LIKE ?
       GROUP BY tag ORDER BY c DESC LIMIT ?`,
    )
    .all(`${prefix}%`, limit) as { tag: string }[];
  return rows.map((r) => r.tag);
}

export function batchOverlay(
  overlay: CatalogDb,
  fileIds: string[],
  patch: OverlayPatch,
  resolveBaseDate?: (fileId: string) => number | null,
): void {
  const { dateShiftMs, ...rest } = patch;
  if (dateShiftMs != null && resolveBaseDate) {
    for (const id of fileIds) {
      const base = resolveBaseDate(id) ?? Date.now();
      patchOverlay(overlay, id, { ...rest, dateOverride: base + dateShiftMs });
    }
    return;
  }
  for (const id of fileIds) patchOverlay(overlay, id, patch);
}
