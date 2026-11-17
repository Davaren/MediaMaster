import type { CatalogDb } from "./db/catalog.js";

export function parseExcludedPersonIds(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return [];
  }
}

export function serializeExcludedPersonIds(ids: string[]): string {
  return JSON.stringify([...new Set(ids)]);
}

export function isPersonExcludedForFace(excludedRaw: string | null | undefined, personId: string): boolean {
  return parseExcludedPersonIds(excludedRaw).includes(personId);
}

function ensureFaceAssignmentRow(overlay: CatalogDb, faceId: string): void {
  overlay
    .prepare(
      `INSERT OR IGNORE INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
       VALUES (?, NULL, 'unassigned', NULL, '[]')`,
    )
    .run(faceId);
}

export function assignFacePersonInOverlay(overlay: CatalogDb, faceId: string, personId: string): void {
  ensureFaceAssignmentRow(overlay, faceId);
  const row = overlay
    .prepare(`SELECT excluded_person_ids FROM face_assignment WHERE face_id = ?`)
    .get(faceId) as { excluded_person_ids: string | null } | undefined;
  if (isPersonExcludedForFace(row?.excluded_person_ids, personId)) {
    throw Object.assign(new Error("Person is excluded for this face"), { code: "invalid" });
  }
  overlay
    .prepare(`UPDATE face_assignment SET person_id = ?, status = 'assigned' WHERE face_id = ?`)
    .run(personId, faceId);
}

export function rejectFacePersonInOverlay(overlay: CatalogDb, faceId: string, personId: string): void {
  ensureFaceAssignmentRow(overlay, faceId);
  const row = overlay
    .prepare(`SELECT person_id, excluded_person_ids FROM face_assignment WHERE face_id = ?`)
    .get(faceId) as { person_id: string | null; excluded_person_ids: string | null } | undefined;
  const excluded = parseExcludedPersonIds(row?.excluded_person_ids);
  if (!excluded.includes(personId)) excluded.push(personId);
  const clearPerson = row?.person_id === personId;
  overlay
    .prepare(
      `UPDATE face_assignment
       SET excluded_person_ids = ?,
           person_id = CASE WHEN ? THEN NULL ELSE person_id END,
           status = CASE WHEN ? THEN 'unassigned' ELSE status END
       WHERE face_id = ?`,
    )
    .run(serializeExcludedPersonIds(excluded), clearPerson ? 1 : 0, clearPerson ? 1 : 0, faceId);
}

/**
 * Mark a face as reviewed so clustering will not move it.
 * If a person is already assigned, keep that assignment (do not clear the person).
 * With no person, leave the face unknown under status `reviewed`.
 */
export function markFaceReviewedInOverlay(overlay: CatalogDb, faceId: string): void {
  ensureFaceAssignmentRow(overlay, faceId);
  const row = overlay
    .prepare(`SELECT person_id FROM face_assignment WHERE face_id = ?`)
    .get(faceId) as { person_id: string | null } | undefined;
  if (row?.person_id) {
    overlay
      .prepare(`UPDATE face_assignment SET status = 'assigned', score = NULL WHERE face_id = ?`)
      .run(faceId);
    return;
  }
  overlay
    .prepare(
      `UPDATE face_assignment SET person_id = NULL, status = 'reviewed', score = NULL WHERE face_id = ?`,
    )
    .run(faceId);
}

/** Return a reviewed face to the unassigned pool so clustering can suggest again. */
export function includeFaceBackInOverlay(overlay: CatalogDb, faceId: string): void {
  ensureFaceAssignmentRow(overlay, faceId);
  overlay
    .prepare(
      `UPDATE face_assignment SET status = 'unassigned', person_id = NULL, score = NULL
       WHERE face_id = ? AND status = 'reviewed'`,
    )
    .run(faceId);
}

/** Clear person without adding exclusions (unlike reject). */
export function unassignFacePersonInOverlay(overlay: CatalogDb, faceId: string): void {
  ensureFaceAssignmentRow(overlay, faceId);
  overlay
    .prepare(
      `UPDATE face_assignment SET person_id = NULL, status = 'unassigned', score = NULL WHERE face_id = ?`,
    )
    .run(faceId);
}

/** Returns true when an auto-assign step may set this person on the face. */
export function tryAutoAssignFaceInOverlay(overlay: CatalogDb, faceId: string, personId: string): boolean {
  ensureFaceAssignmentRow(overlay, faceId);
  const row = overlay
    .prepare(`SELECT person_id, excluded_person_ids, status FROM face_assignment WHERE face_id = ?`)
    .get(faceId) as
    | { person_id: string | null; excluded_person_ids: string | null; status: string }
    | undefined;
  if (!row) return false;
  if (row.person_id) return false;
  if (isPersonExcludedForFace(row.excluded_person_ids, personId)) return false;
  overlay
    .prepare(`UPDATE face_assignment SET person_id = ?, status = 'assigned' WHERE face_id = ?`)
    .run(personId, faceId);
  return true;
}