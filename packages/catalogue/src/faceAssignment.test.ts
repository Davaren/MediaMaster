import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openOverlayDb } from "./db/catalog.js";
import {
  assignFacePersonInOverlay,
  includeFaceBackInOverlay,
  markFaceReviewedInOverlay,
  parseExcludedPersonIds,
  rejectFacePersonInOverlay,
  serializeExcludedPersonIds,
  tryAutoAssignFaceInOverlay,
} from "./faceAssignment.js";

test("rejectFacePerson appends excluded_person_ids and clears assignment", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-face-"));
  const overlay = openOverlayDb(dir, "profile-a");
  try {
    const faceId = "face-1";
    const personA = "person-a";
    const personB = "person-b";
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run(faceId, personA);

    rejectFacePersonInOverlay(overlay, faceId, personA);
    let row = overlay
      .prepare(`SELECT person_id, status, excluded_person_ids FROM face_assignment WHERE face_id = ?`)
      .get(faceId) as { person_id: string | null; status: string; excluded_person_ids: string };
    assert.equal(row.person_id, null);
    assert.equal(row.status, "unassigned");
    assert.deepEqual(parseExcludedPersonIds(row.excluded_person_ids), [personA]);

    rejectFacePersonInOverlay(overlay, faceId, personB);
    const excludedRow = overlay
      .prepare(`SELECT excluded_person_ids FROM face_assignment WHERE face_id = ?`)
      .get(faceId) as { excluded_person_ids: string };
    assert.deepEqual(parseExcludedPersonIds(excludedRow.excluded_person_ids), [personA, personB]);
    assert.equal(
      serializeExcludedPersonIds(parseExcludedPersonIds(excludedRow.excluded_person_ids)),
      excludedRow.excluded_person_ids,
    );
  } finally {
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("mark reviewed is immovable until include-back", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-face-"));
  const overlay = openOverlayDb(dir, "profile-reviewed");
  try {
    const faceId = "face-r";
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, NULL, 'unassigned', NULL, '[]')`,
      )
      .run(faceId);
    markFaceReviewedInOverlay(overlay, faceId);
    let row = overlay
      .prepare(`SELECT status, person_id FROM face_assignment WHERE face_id = ?`)
      .get(faceId) as { status: string; person_id: string | null };
    assert.equal(row.status, "reviewed");
    assert.equal(row.person_id, null);
    includeFaceBackInOverlay(overlay, faceId);
    const back = overlay
      .prepare(`SELECT status FROM face_assignment WHERE face_id = ?`)
      .get(faceId) as { status: string };
    assert.equal(back.status, "unassigned");
  } finally {
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("mark reviewed keeps an already assigned person", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-face-"));
  const overlay = openOverlayDb(dir, "profile-reviewed-keep");
  try {
    const faceId = "face-keep";
    const personId = "person-keep";
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.8, '[]')`,
      )
      .run(faceId, personId);
    markFaceReviewedInOverlay(overlay, faceId);
    const row = overlay
      .prepare(`SELECT status, person_id FROM face_assignment WHERE face_id = ?`)
      .get(faceId) as { status: string; person_id: string | null };
    assert.equal(row.person_id, personId);
    assert.equal(row.status, "assigned");
  } finally {
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("auto-assign skips excluded person ids", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-face-"));
  const overlay = openOverlayDb(dir, "profile-b");
  try {
    const faceId = "face-2";
    const excluded = "person-x";
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, NULL, 'unassigned', NULL, ?)`,
      )
      .run(faceId, serializeExcludedPersonIds([excluded]));

    assert.equal(tryAutoAssignFaceInOverlay(overlay, faceId, excluded), false);
    const row = overlay
      .prepare(`SELECT person_id FROM face_assignment WHERE face_id = ?`)
      .get(faceId) as { person_id: string | null };
    assert.equal(row.person_id, null);

    assert.equal(tryAutoAssignFaceInOverlay(overlay, faceId, "person-y"), true);
    const assigned = overlay
      .prepare(`SELECT person_id, status FROM face_assignment WHERE face_id = ?`)
      .get(faceId) as { person_id: string; status: string };
    assert.equal(assigned.person_id, "person-y");
    assert.equal(assigned.status, "assigned");
  } finally {
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("manual assign refuses excluded person", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-face-"));
  const overlay = openOverlayDb(dir, "profile-c");
  try {
    const faceId = "face-3";
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, NULL, 'unassigned', NULL, '["person-z"]')`,
      )
      .run(faceId);
    assert.throws(() => assignFacePersonInOverlay(overlay, faceId, "person-z"), /excluded/);
  } finally {
    overlay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
