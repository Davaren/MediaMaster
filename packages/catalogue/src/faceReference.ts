import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { cacheDir, type CatalogDb } from "./db/catalog.js";

export type FileFace = {
  id: string;
  fileId: string;
  catalogId: string;
  personId: string | null;
  personName: string | null;
  status: string;
  x: number;
  y: number;
  w: number;
  h: number;
  score: number | null;
  isThumbnail: boolean;
  /** Detection source; "manual" faces can be deleted as annotations. */
  origin: string | null;
};

export type PersonReferencePhoto = {
  fileId: string;
  faceId: string;
  catalogId: string;
  name: string;
  isThumbnail: boolean;
};

export type PersonFaceOption = {
  faceId: string;
  fileId: string;
  catalogId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  score: number | null;
  isThumbnail: boolean;
};

export type PersonFacesSummary = {
  thumbnailFaceId: string | null;
  faceIds: string[];
  faces: PersonFaceOption[];
};

export function facesForFile(
  overlay: CatalogDb,
  catalogDbs: Array<{ catalogId: string; db: CatalogDb }>,
  fileId: string,
): FileFace[] {
  const personNames = new Map<string, string>();
  const thumbnailFaceIds = new Set<string>();
  for (const row of overlay.prepare(`SELECT id, name, thumbnail_face_id FROM person`).all() as Array<{
    id: string;
    name: string;
    thumbnail_face_id: string | null;
  }>) {
    personNames.set(row.id, row.name);
    if (row.thumbnail_face_id) thumbnailFaceIds.add(row.thumbnail_face_id);
  }

  const out: FileFace[] = [];
  for (const { catalogId, db } of catalogDbs) {
    const faces = db
      .prepare(
        `SELECT id, file_id, x, y, w, h, origin FROM face_detection WHERE file_id = ? ORDER BY (w * h) DESC`,
      )
      .all(fileId) as Array<{
      id: string;
      file_id: string;
      x: number;
      y: number;
      w: number;
      h: number;
      origin: string | null;
    }>;
    for (const f of faces) {
      const assignment = overlay
        .prepare(`SELECT person_id, status, score FROM face_assignment WHERE face_id = ?`)
        .get(f.id) as { person_id: string | null; status: string; score: number | null } | undefined;
      const personId = assignment?.person_id ?? null;
      out.push({
        id: f.id,
        fileId: f.file_id,
        catalogId,
        personId,
        personName: personId ? personNames.get(personId) ?? null : null,
        status: assignment?.status ?? "unassigned",
        x: f.x,
        y: f.y,
        w: f.w,
        h: f.h,
        score: assignment?.score ?? null,
        isThumbnail: thumbnailFaceIds.has(f.id),
        origin: f.origin ?? null,
      });
    }
  }
  return out;
}

/** Assigned faces for a person — used by Choose thumbnail / avatar picker. */
export function listPersonFaces(
  overlay: CatalogDb,
  catalogDbs: Array<{ catalogId: string; db: CatalogDb }>,
  personId: string,
  limit = 120,
): PersonFacesSummary {
  const person = overlay
    .prepare(`SELECT id, thumbnail_face_id FROM person WHERE id = ?`)
    .get(personId) as { id: string; thumbnail_face_id: string | null } | undefined;
  if (!person) {
    throw Object.assign(new Error("Person not found"), { code: "not_found" });
  }

  const assignments = overlay
    .prepare(
      `SELECT face_id, score FROM face_assignment
       WHERE person_id = ? AND status = 'assigned'
       ORDER BY CASE WHEN score IS NULL THEN 1 ELSE 0 END, score DESC`,
    )
    .all(personId) as Array<{ face_id: string; score: number | null }>;

  const scoreByFace = new Map(assignments.map((a) => [a.face_id, a.score]));
  const faceIds = assignments.map((a) => a.face_id);
  const faces: PersonFaceOption[] = [];
  const found = new Set<string>();
  const chunkSize = 900;

  for (const { catalogId, db } of catalogDbs) {
    for (let i = 0; i < faceIds.length; i += chunkSize) {
      const chunk = faceIds.slice(i, i + chunkSize).filter((id) => !found.has(id));
      if (!chunk.length) continue;
      const placeholders = chunk.map(() => "?").join(",");
      const rows = db
        .prepare(
          `SELECT id, file_id, x, y, w, h FROM face_detection WHERE id IN (${placeholders})`,
        )
        .all(...chunk) as Array<{
        id: string;
        file_id: string;
        x: number;
        y: number;
        w: number;
        h: number;
      }>;
      for (const row of rows) {
        found.add(row.id);
        faces.push({
          faceId: row.id,
          fileId: row.file_id,
          catalogId,
          x: row.x,
          y: row.y,
          w: row.w,
          h: row.h,
          score: scoreByFace.get(row.id) ?? null,
          isThumbnail: row.id === person.thumbnail_face_id,
        });
      }
    }
  }

  // Prefer current thumbnail first, then larger / higher-score faces.
  faces.sort((a, b) => {
    if (a.isThumbnail !== b.isThumbnail) return a.isThumbnail ? -1 : 1;
    const area = b.w * b.h - a.w * a.h;
    if (area !== 0) return area;
    return (b.score ?? 0) - (a.score ?? 0);
  });

  const capped = faces.slice(0, limit);
  return {
    thumbnailFaceId: person.thumbnail_face_id,
    faceIds: capped.map((f) => f.faceId),
    faces: capped,
  };
}

export function referencePhotosForPerson(
  overlay: CatalogDb,
  catalogDbs: Array<{ catalogId: string; db: CatalogDb }>,
  personId: string,
  excludeFileId?: string,
  limit = 24,
): PersonReferencePhoto[] {
  const person = overlay
    .prepare(`SELECT id, thumbnail_face_id FROM person WHERE id = ?`)
    .get(personId) as { id: string; thumbnail_face_id: string | null } | undefined;
  if (!person) return [];

  const assignments = overlay
    .prepare(
      `SELECT face_id, score FROM face_assignment
       WHERE person_id = ? AND status IN ('assigned', 'suggested')
       ORDER BY CASE WHEN status = 'assigned' THEN 0 ELSE 1 END, score DESC`,
    )
    .all(personId) as Array<{ face_id: string; score: number | null }>;

  const faceMeta = new Map<
    string,
    { fileId: string; catalogId: string; name: string }
  >();
  const pendingFaceIds = assignments.map((a) => a.face_id);
  const chunkSize = 900;
  for (const { catalogId, db } of catalogDbs) {
    for (let i = 0; i < pendingFaceIds.length; i += chunkSize) {
      const chunk = pendingFaceIds.slice(i, i + chunkSize).filter((id) => !faceMeta.has(id));
      if (!chunk.length) continue;
      const placeholders = chunk.map(() => "?").join(",");
      const rows = db
        .prepare(
          `SELECT d.id AS id, d.file_id AS file_id, f.relative_path AS relative_path, f.name AS name
           FROM face_detection d
           JOIN file f ON f.id = d.file_id
           WHERE d.id IN (${placeholders})`,
        )
        .all(...chunk) as Array<{
        id: string;
        file_id: string;
        relative_path: string;
        name: string;
      }>;
      for (const det of rows) {
        if (excludeFileId && det.file_id === excludeFileId) continue;
        if (faceMeta.has(det.id)) continue;
        faceMeta.set(det.id, {
          fileId: det.file_id,
          catalogId,
          name: det.name || path.basename(det.relative_path),
        });
      }
    }
  }

  const out: PersonReferencePhoto[] = [];
  const seenFiles = new Set<string>();

  const pushFace = (faceId: string, isThumbnail: boolean) => {
    const meta = faceMeta.get(faceId);
    if (!meta || seenFiles.has(meta.fileId)) return;
    seenFiles.add(meta.fileId);
    out.push({
      fileId: meta.fileId,
      faceId,
      catalogId: meta.catalogId,
      name: meta.name,
      isThumbnail,
    });
  };

  if (person.thumbnail_face_id) pushFace(person.thumbnail_face_id, true);
  for (const a of assignments) {
    if (out.length >= limit) break;
    pushFace(a.face_id, a.face_id === person.thumbnail_face_id);
  }
  return out.slice(0, limit);
}

/** Head-and-shoulders style crop around a normalized face box. */
export async function cropFaceBuffer(opts: {
  absPath: string;
  x: number;
  y: number;
  w: number;
  h: number;
  size?: number;
}): Promise<Buffer> {
  const size = opts.size ?? 1024;
  const meta = await sharp(opts.absPath, { failOn: "none" }).metadata();
  const fw = meta.width ?? 0;
  const fh = meta.height ?? 0;
  if (fw <= 0 || fh <= 0) throw new Error("Could not read image dimensions");

  const padX = opts.w * 0.35;
  const padY = opts.h * 0.55;
  const left = Math.max(0, Math.floor((opts.x - padX) * fw));
  const top = Math.max(0, Math.floor((opts.y - padY) * fh));
  const width = Math.min(fw - left, Math.max(1, Math.floor((opts.w + padX * 2) * fw)));
  const height = Math.min(fh - top, Math.max(1, Math.floor((opts.h + padY * 2) * fh)));

  return sharp(opts.absPath, { failOn: "none" })
    .extract({ left, top, width, height })
    .resize(size, size, { fit: "cover" })
    .jpeg({ quality: 92 })
    .toBuffer();
}

export function faceCropCachePath(dataDir: string, catalogId: string, faceId: string): string {
  return path.join(cacheDir(dataDir, catalogId), `face-${faceId}.jpg`);
}

/** Durable person avatar crop (survives face detection clears). */
export function personAvatarPath(dataDir: string, profileId: string, personId: string): string {
  return path.join(dataDir, "profiles", profileId, "avatars", `${personId}.jpg`);
}

export function ensurePersonAvatarDir(dataDir: string, profileId: string): string {
  const dir = path.join(dataDir, "profiles", profileId, "avatars");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function deletePersonAvatarFile(dataDir: string, profileId: string, personId: string): void {
  const p = personAvatarPath(dataDir, profileId, personId);
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {
    /* best-effort */
  }
}

export function copyPersonAvatarFile(
  dataDir: string,
  profileId: string,
  sourcePersonId: string,
  targetPersonId: string,
): void {
  const src = personAvatarPath(dataDir, profileId, sourcePersonId);
  if (!fs.existsSync(src)) return;
  ensurePersonAvatarDir(dataDir, profileId);
  const dest = personAvatarPath(dataDir, profileId, targetPersonId);
  try {
    fs.copyFileSync(src, dest);
  } catch {
    /* best-effort */
  }
}

export async function loadFaceCropForId(opts: {
  dataDir: string;
  overlay: CatalogDb;
  catalogDbs: Array<{ catalogId: string; db: CatalogDb; rootPath: string }>;
  faceId: string;
}): Promise<{ buffer: Buffer; fileId: string; catalogId: string } | null> {
  void opts.overlay;
  for (const { catalogId, db, rootPath } of opts.catalogDbs) {
    const det = db
      .prepare(`SELECT file_id, x, y, w, h FROM face_detection WHERE id = ?`)
      .get(opts.faceId) as
      | { file_id: string; x: number; y: number; w: number; h: number }
      | undefined;
    if (!det) continue;
    const cropPath = faceCropCachePath(opts.dataDir, catalogId, opts.faceId);
    if (fs.existsSync(cropPath)) {
      try {
        return {
          buffer: fs.readFileSync(cropPath),
          fileId: det.file_id,
          catalogId,
        };
      } catch {
        /* fall through to regenerate */
      }
    }
    const file = db
      .prepare(`SELECT relative_path FROM file WHERE id = ?`)
      .get(det.file_id) as { relative_path: string } | undefined;
    if (!file) continue;
    const abs = path.join(rootPath, file.relative_path);
    if (!fs.existsSync(abs)) continue;
    const buffer = await cropFaceBuffer({
      absPath: abs,
      x: det.x,
      y: det.y,
      w: det.w,
      h: det.h,
    });
    try {
      fs.writeFileSync(cropPath, buffer);
    } catch {
      /* cache write is best-effort */
    }
    return { buffer, fileId: det.file_id, catalogId };
  }
  return null;
}

export function findFileCatalog(
  catalogDbs: Array<{ catalogId: string; db: CatalogDb; rootPath: string }>,
  fileId: string,
): { catalogId: string; db: CatalogDb; rootPath: string; relativePath: string; name: string; kind: string } | null {
  for (const entry of catalogDbs) {
    const file = entry.db
      .prepare(`SELECT relative_path, name, kind FROM file WHERE id = ?`)
      .get(fileId) as { relative_path: string; name: string; kind: string } | undefined;
    if (!file) continue;
    return {
      catalogId: entry.catalogId,
      db: entry.db,
      rootPath: entry.rootPath,
      relativePath: file.relative_path,
      name: file.name,
      kind: file.kind,
    };
  }
  return null;
}
