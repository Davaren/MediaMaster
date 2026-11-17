import path from "node:path";
import type { CatalogDb } from "./db/catalog.js";

const STILL = new Set([".heic", ".heif", ".jpg", ".jpeg"]);
const MOTION = new Set([".mov", ".mp4", ".m4v"]);
/** Ordinary videos that share a basename are not Live Photo companions. */
const MAX_LIVE_MOTION_SECONDS = 8;

type FileRow = {
  id: string;
  relative_path: string;
  origin_path: string | null;
  name: string;
  extension: string;
  kind: string;
  content_identifier: string | null;
  duration: number | null;
};

export type LivePhotoIdPair = { photoId: string; videoId: string };

function normalizeExt(extension: string): string {
  return `.${extension.toLowerCase().replace(/^\./, "")}`;
}

/**
 * Directory + basename stem used for Live Photo pairing.
 * Phone backups store bytes under hashed relative_path; prefer origin_path
 * (e.g. Media/DCIM/100APPLE/IMG_1.HEIC) so still/motion siblings match.
 */
export function stemKey(relativePath: string, originPath?: string | null): string {
  const source = (originPath && originPath.trim()) || relativePath;
  const normalized = source.replace(/\\/g, "/");
  const dir = path.posix.dirname(normalized);
  const stem = path.posix.basename(normalized).replace(/\.[^.]+$/, "");
  return `${dir}/${stem}`.toLowerCase();
}

function linkPair(
  updateStill: { run: (...args: unknown[]) => unknown },
  updateMotion: { run: (...args: unknown[]) => unknown },
  stillId: string,
  motionId: string,
): void {
  updateStill.run(motionId, stillId);
  updateMotion.run(stillId, motionId);
}

/**
 * Pair Apple Live Photo stills with motion companions.
 * Order: content identifier, optional Photos.sqlite pairs, short same-basename leftovers.
 */
export function linkLivePhotos(
  db: CatalogDb,
  opts?: { photosPairs?: LivePhotoIdPair[] },
): number {
  const rows = db
    .prepare(
      `SELECT id, relative_path, origin_path, name, extension, kind, content_identifier, duration
       FROM file WHERE missing = 0`,
    )
    .all() as FileRow[];

  const updateStill = db.prepare(
    `UPDATE file SET live_companion_id = ?, live_primary_id = NULL WHERE id = ?`,
  );
  const updateMotion = db.prepare(
    `UPDATE file SET live_primary_id = ?, live_companion_id = NULL WHERE id = ?`,
  );
  const clear = db.prepare(
    `UPDATE file SET live_primary_id = NULL, live_companion_id = NULL WHERE missing = 0`,
  );

  let linked = 0;
  const tx = db.transaction(() => {
    clear.run();

    const stillsById = new Map<string, FileRow>();
    const motionsById = new Map<string, FileRow>();
    const stillsByContent = new Map<string, FileRow[]>();
    const motionsByContent = new Map<string, FileRow[]>();

    for (const row of rows) {
      const ext = normalizeExt(row.extension);
      const id = (row.content_identifier || "").trim();
      if (STILL.has(ext)) {
        stillsById.set(row.id, row);
        if (id) {
          const list = stillsByContent.get(id) || [];
          list.push(row);
          stillsByContent.set(id, list);
        }
      }
      if (MOTION.has(ext)) {
        motionsById.set(row.id, row);
        if (id) {
          const list = motionsByContent.get(id) || [];
          list.push(row);
          motionsByContent.set(id, list);
        }
      }
    }

    const pairedStill = new Set<string>();
    const pairedMotion = new Set<string>();

    for (const [contentId, stillList] of stillsByContent) {
      const motionList = motionsByContent.get(contentId);
      if (!motionList || stillList.length !== 1 || motionList.length !== 1) continue;
      const still = stillList[0]!;
      const motion = motionList[0]!;
      linkPair(updateStill, updateMotion, still.id, motion.id);
      pairedStill.add(still.id);
      pairedMotion.add(motion.id);
      linked += 1;
    }

    for (const pair of opts?.photosPairs || []) {
      if (pairedStill.has(pair.photoId) || pairedMotion.has(pair.videoId)) continue;
      if (!stillsById.has(pair.photoId) || !motionsById.has(pair.videoId)) continue;
      linkPair(updateStill, updateMotion, pair.photoId, pair.videoId);
      pairedStill.add(pair.photoId);
      pairedMotion.add(pair.videoId);
      linked += 1;
    }

    const byStem = new Map<string, { stills: FileRow[]; motions: FileRow[] }>();
    for (const row of stillsById.values()) {
      if (pairedStill.has(row.id)) continue;
      const key = stemKey(row.relative_path, row.origin_path);
      const slot = byStem.get(key) || { stills: [], motions: [] };
      slot.stills.push(row);
      byStem.set(key, slot);
    }
    for (const row of motionsById.values()) {
      if (pairedMotion.has(row.id)) continue;
      const key = stemKey(row.relative_path, row.origin_path);
      const slot = byStem.get(key) || { stills: [], motions: [] };
      slot.motions.push(row);
      byStem.set(key, slot);
    }

    for (const slot of byStem.values()) {
      if (slot.stills.length !== 1 || slot.motions.length !== 1) continue;
      const still = slot.stills[0]!;
      const motion = slot.motions[0]!;
      const stillId = (still.content_identifier || "").trim();
      const motionId = (motion.content_identifier || "").trim();
      if (stillId && motionId && stillId !== motionId) continue;
      if (motion.duration != null && motion.duration > MAX_LIVE_MOTION_SECONDS) continue;
      linkPair(updateStill, updateMotion, still.id, motion.id);
      linked += 1;
    }
  });
  tx();
  return linked;
}

/**
 * Apply Live Photo pairs for rows that are not already paired.
 * Still gets companion only; motion gets primary only.
 */
export function applyLivePhotoPairs(db: CatalogDb, pairs: LivePhotoIdPair[]): number {
  const updateStill = db.prepare(
    `UPDATE file SET live_companion_id = ?, live_primary_id = NULL WHERE id = ?`,
  );
  const updateMotion = db.prepare(
    `UPDATE file SET live_primary_id = ?, live_companion_id = NULL WHERE id = ?`,
  );
  const stillRow = db.prepare(
    `SELECT live_companion_id FROM file WHERE id = ? AND missing = 0`,
  );
  const motionRow = db.prepare(
    `SELECT live_primary_id FROM file WHERE id = ? AND missing = 0`,
  );
  let linked = 0;
  const tx = db.transaction(() => {
    for (const pair of pairs) {
      const still = stillRow.get(pair.photoId) as { live_companion_id: string | null } | undefined;
      const motion = motionRow.get(pair.videoId) as { live_primary_id: string | null } | undefined;
      if (!still || !motion) continue;
      if (still.live_companion_id || motion.live_primary_id) continue;
      linkPair(updateStill, updateMotion, pair.photoId, pair.videoId);
      linked += 1;
    }
  });
  tx();
  return linked;
}

/** Resolve Photos.sqlite path pairs to catalog file ids via origin_path. */
export function resolvePhotosLivePairs(
  db: CatalogDb,
  pathPairs: Array<{ photoPath: string; videoPath: string }>,
): LivePhotoIdPair[] {
  const rows = db
    .prepare(
      `SELECT id, origin_path FROM file WHERE missing = 0 AND origin_path IS NOT NULL`,
    )
    .all() as Array<{ id: string; origin_path: string }>;
  const byOrigin = new Map<string, string>();
  for (const row of rows) {
    byOrigin.set(row.origin_path.replace(/\\/g, "/").toLowerCase(), row.id);
  }
  const out: LivePhotoIdPair[] = [];
  for (const pair of pathPairs) {
    const photoId = byOrigin.get(pair.photoPath);
    const videoId = byOrigin.get(pair.videoPath);
    if (!photoId || !videoId) continue;
    out.push({ photoId, videoId });
  }
  return out;
}
