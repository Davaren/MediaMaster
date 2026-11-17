import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openCatalogDb, openOverlayDb } from "./db/catalog.js";
import {
  LIKENESS_PRESETS,
  TEMPORAL_LINK_MS,
  cosineSimilarity,
  personCentroid,
  isUnnamedPersonName,
  planFaceClusters,
  planUnnamedNames,
  rankFaceMatches,
  base64ToEmbedding,
  bufferToEmbedding,
} from "./faceCluster.js";
import { findOrCreateCatalog } from "./registry.js";
import { CatalogService } from "./service.js";

function vec(...vals: number[]): Float32Array {
  return new Float32Array(vals);
}

const YEAR_MS = TEMPORAL_LINK_MS / 2;

test("cosineSimilarity is 1 for identical vectors", () => {
  const a = vec(1, 0, 0);
  assert.ok(Math.abs(cosineSimilarity(a, a) - 1) < 1e-6);
});

test("personCentroid uses avatar seed alone or with assigned faces", () => {
  const seed = vec(1, 0, 0);
  const alone = personCentroid([], seed);
  assert.ok(alone);
  assert.ok(Math.abs(cosineSimilarity(alone!, seed) - 1) < 1e-5);
  const mixed = personCentroid([vec(0, 1, 0)], seed);
  assert.ok(mixed);
  assert.ok(mixed![0]! > 0 && mixed![1]! > 0);
  assert.equal(personCentroid([]), null);
});

test("planFaceClusters matches using seedEmbeddings without assigned faces", () => {
  const thresholds = LIKENESS_PRESETS.balanced;
  const seeds = new Map([["alice", vec(1, 0, 0)]]);
  const plan = planFaceClusters(
    [
      {
        id: "f-new",
        embedding: vec(0.99, 0.05, 0),
        status: "unassigned",
        personId: null,
        excludedPersonIds: [],
      },
    ],
    thresholds,
    [{ id: "alice", name: "Alice" }],
    { seedEmbeddings: seeds },
  );
  assert.equal(plan.suggestions.length, 1);
  assert.equal(plan.suggestions[0]?.personId, "alice");
});

test("rankFaceMatches orders by score and marks certainty", () => {
  const query = vec(1, 0, 0);
  const matches = rankFaceMatches(
    query,
    [
      { id: "p-far", name: "Far", exemplars: [vec(0, 1, 0)] },
      { id: "p-near", name: "Near", exemplars: [vec(0.99, 0.1, 0)] },
      { id: "p-mid", name: "Mid", exemplars: [vec(0.7, 0.7, 0)] },
    ],
    LIKENESS_PRESETS.balanced,
  );
  assert.ok(matches.length >= 1);
  assert.equal(matches[0]?.personId, "p-near");
  assert.ok(matches[0]!.score > (matches[1]?.score ?? 0));
  assert.equal(
    rankFaceMatches(vec(), [{ id: "p", name: "P", exemplars: [vec(1, 0, 0)] }]).length,
    0,
  );
});

test("rankFaceMatches skips excluded people", () => {
  const matches = rankFaceMatches(
    vec(1, 0, 0),
    [
      { id: "p-a", name: "A", exemplars: [vec(1, 0, 0)] },
      { id: "p-b", name: "B", exemplars: [vec(0.9, 0.1, 0)] },
    ],
    LIKENESS_PRESETS.lenient,
    { excludedPersonIds: ["p-a"] },
  );
  assert.ok(matches.every((m) => m.personId !== "p-a"));
  assert.equal(matches[0]?.personId, "p-b");
});

test("exemplar matching suggests adult probe when mean would miss", () => {
  const thresholds = LIKENESS_PRESETS.balanced;
  // Three young + one adult: mean is pulled toward young (~0.32 adult axis).
  const plan = planFaceClusters(
    [
      {
        id: "young-1",
        embedding: vec(1, 0, 0),
        status: "assigned",
        personId: "p1",
        excludedPersonIds: [],
        sortMs: 0,
      },
      {
        id: "young-2",
        embedding: vec(1, 0, 0),
        status: "assigned",
        personId: "p1",
        excludedPersonIds: [],
        sortMs: YEAR_MS,
      },
      {
        id: "young-3",
        embedding: vec(1, 0, 0),
        status: "assigned",
        personId: "p1",
        excludedPersonIds: [],
        sortMs: 2 * YEAR_MS,
      },
      {
        id: "adult-a",
        embedding: vec(0, 1, 0),
        status: "assigned",
        personId: "p1",
        excludedPersonIds: [],
        sortMs: 20 * YEAR_MS,
      },
      {
        id: "probe",
        embedding: vec(0, 1, 0),
        status: "unassigned",
        personId: null,
        excludedPersonIds: [],
        sortMs: 21 * YEAR_MS,
      },
    ],
    thresholds,
    [{ id: "p1", name: "Pat" }],
  );
  const meanScore = cosineSimilarity(
    vec(0, 1, 0),
    personCentroid([vec(1, 0, 0), vec(1, 0, 0), vec(1, 0, 0), vec(0, 1, 0)])!,
  );
  assert.ok(meanScore < thresholds.match, `mean score ${meanScore} should miss match`);
  assert.equal(plan.suggestions.length, 1);
  assert.equal(plan.suggestions[0]?.faceId, "probe");
  assert.equal(plan.suggestions[0]?.personId, "p1");
  assert.equal(plan.suggestions[0]?.status, "suggested");
  assert.ok((plan.suggestions[0]?.score ?? 0) >= thresholds.match);
});

test("temporal chain merges faces within 2y steps; large gaps stay separate", () => {
  const thresholds = LIKENESS_PRESETS.balanced;
  const a = vec(1, 0, 0);
  const b = vec(0.9, 0.4, 0);
  const c = vec(0.7, 0.7, 0);
  const chained = planFaceClusters(
    [
      { id: "t0", embedding: a, status: "unassigned", personId: null, excludedPersonIds: [], sortMs: 0 },
      {
        id: "t1",
        embedding: b,
        status: "unassigned",
        personId: null,
        excludedPersonIds: [],
        sortMs: 1.5 * YEAR_MS,
      },
      {
        id: "t2",
        embedding: c,
        status: "unassigned",
        personId: null,
        excludedPersonIds: [],
        sortMs: 3 * YEAR_MS,
      },
    ],
    thresholds,
    [],
  );
  assert.equal(chained.newPeople.length, 1);
  assert.equal(chained.newPeople[0]!.faceIds.length, 3);

  const gapped = planFaceClusters(
    [
      { id: "g0", embedding: a, status: "unassigned", personId: null, excludedPersonIds: [], sortMs: 0 },
      {
        id: "g1",
        embedding: b,
        status: "unassigned",
        personId: null,
        excludedPersonIds: [],
        sortMs: 5 * YEAR_MS,
      },
      {
        id: "g2",
        embedding: c,
        status: "unassigned",
        personId: null,
        excludedPersonIds: [],
        sortMs: 10 * YEAR_MS,
      },
    ],
    thresholds,
    [],
  );
  assert.equal(gapped.newPeople.length, 3);
});

test("near embeddings join into one new person; far become two", () => {
  const thresholds = LIKENESS_PRESETS.balanced;
  const nearA = vec(1, 0, 0);
  const nearB = vec(0.98, 0.2, 0);
  const far = vec(0, 1, 0);
  const plan = planFaceClusters(
    [
      { id: "f1", embedding: nearA, status: "unassigned", personId: null, excludedPersonIds: [] },
      { id: "f2", embedding: nearB, status: "unassigned", personId: null, excludedPersonIds: [] },
      { id: "f3", embedding: far, status: "unassigned", personId: null, excludedPersonIds: [] },
    ],
    thresholds,
    [],
  );
  assert.equal(plan.newPeople.length, 2);
  const sizes = plan.newPeople.map((g) => g.faceIds.length).sort();
  assert.deepEqual(sizes, [1, 2]);
});

test("excluded person is skipped when matching", () => {
  const thresholds = LIKENESS_PRESETS.lenient;
  const plan = planFaceClusters(
    [
      {
        id: "a1",
        embedding: vec(1, 0, 0),
        status: "assigned",
        personId: "p1",
        excludedPersonIds: [],
      },
      {
        id: "probe",
        embedding: vec(0.99, 0.01, 0),
        status: "unassigned",
        personId: null,
        excludedPersonIds: ["p1"],
      },
    ],
    thresholds,
    [{ id: "p1", name: "Alice" }],
  );
  assert.equal(plan.suggestions.length, 0);
  assert.equal(plan.newPeople.length, 1);
  assert.deepEqual(plan.newPeople[0]!.faceIds, ["probe"]);
});

test("reviewed faces are not moved by clustering", () => {
  const plan = planFaceClusters(
    [
      {
        id: "a1",
        embedding: vec(1, 0, 0),
        status: "assigned",
        personId: "p1",
        excludedPersonIds: [],
      },
      {
        id: "r1",
        embedding: vec(0.99, 0.01, 0),
        status: "reviewed",
        personId: null,
        excludedPersonIds: [],
      },
    ],
    LIKENESS_PRESETS.balanced,
    [{ id: "p1", name: "Alice" }],
  );
  assert.equal(plan.suggestions.length, 0);
  assert.equal(plan.newPeople.length, 0);
});

test("assigned anchors are never rewritten in the plan", () => {
  const plan = planFaceClusters(
    [
      {
        id: "a1",
        embedding: vec(1, 0, 0),
        status: "assigned",
        personId: "p1",
        excludedPersonIds: [],
      },
    ],
    LIKENESS_PRESETS.strict,
    [{ id: "p1", name: "A" }],
  );
  assert.equal(plan.suggestions.length, 0);
  assert.equal(plan.newPeople.length, 0);
});

test("planUnnamedNames skips used indices", () => {
  assert.deepEqual(planUnnamedNames(2, ["Unnamed 1", "Bob"]), ["Unnamed 2", "Unnamed 3"]);
});

test("isUnnamedPersonName matches cluster placeholders only", () => {
  assert.equal(isUnnamedPersonName("Unnamed"), true);
  assert.equal(isUnnamedPersonName("Unnamed 12"), true);
  assert.equal(isUnnamedPersonName(" unnamed 3 "), true);
  assert.equal(isUnnamedPersonName("Unnamed Bob"), false);
  assert.equal(isUnnamedPersonName("Alice"), false);
});

test("deleteUnnamedPeople removes placeholders and keeps named people", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-purge-unnamed-"));
  const service = new CatalogService(dir);
  try {
    const profileId = "profile-a";
    const overlay = openOverlayDb(dir, profileId);
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("p1", "Unnamed 1");
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("p2", "Alice");
    overlay.prepare(`INSERT INTO person(id, name, created_at) VALUES (?, ?, 1)`).run("p3", "Unnamed 2");
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES (?, ?, 'assigned', 0.9, '[]')`,
      )
      .run("face-1", "p1");
    overlay.close();

    const result = service.deleteUnnamedPeople(profileId);
    assert.equal(result.deleted, 2);
    // Assert before listPeople — that path prunes assignments whose detections are gone.
    const after = openOverlayDb(dir, profileId);
    const face = after
      .prepare(`SELECT person_id, status FROM face_assignment WHERE face_id = ?`)
      .get("face-1") as { person_id: string | null; status: string };
    assert.equal(face.person_id, null);
    assert.equal(face.status, "unassigned");
    const remaining = after.prepare(`SELECT name FROM person ORDER BY name`).all() as Array<{
      name: string;
    }>;
    assert.deepEqual(
      remaining.map((r) => r.name),
      ["Alice"],
    );
    after.close();
  } finally {
    service.shutdown();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

test("base64 embedding round-trip", () => {
  const original = new Float32Array([0.1, -0.2, 0.5, 1]);
  const buf = Buffer.from(original.buffer, original.byteOffset, original.byteLength);
  const b64 = buf.toString("base64");
  const back = base64ToEmbedding(b64);
  assert.ok(back);
  assert.equal(back!.length, 4);
  assert.ok(Math.abs(back![0]! - 0.1) < 1e-6);
  const fromBuf = bufferToEmbedding(buf);
  assert.ok(fromBuf);
  assert.equal(fromBuf!.length, 4);
});

test("ingest stores base64 embedding; assigned faces are not overwritten", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ingest-"));
  try {
    const service = new CatalogService(dir);
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalogDb = openCatalogDb(dir, catalogId);
    catalogDb
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing)
         VALUES ('file-1', 'a.jpg', 'a.jpg', '.jpg', 'photo', 1, 0, 0)`,
      )
      .run();
    catalogDb.close();

    const profileId = "profile-ingest";
    openOverlayDb(dir, profileId).close();

    const emb = new Float32Array([0.25, 0.5, 0.75, 1]);
    const b64 = Buffer.from(emb.buffer, emb.byteOffset, emb.byteLength).toString("base64");
    const n = service.ingestFaceDetections(catalogId, profileId, [
      {
        id: "face-1",
        fileId: "file-1",
        x: 0.1,
        y: 0.1,
        w: 0.2,
        h: 0.2,
        embeddingBase64: b64,
        source: "onnx",
        tier: "essential",
      },
    ]);
    assert.equal(n, 1);

    const db = openCatalogDb(dir, catalogId);
    const row = db
      .prepare(`SELECT embedding FROM face_detection WHERE id = ?`)
      .get("face-1") as { embedding: Buffer };
    const back = bufferToEmbedding(row.embedding);
    assert.ok(back);
    assert.ok(Math.abs(back![0]! - 0.25) < 1e-6);
    db.close();

    service.assignFacePerson(profileId, "face-1", service.createPerson(profileId, "Pat").id);

    service.ingestFaceDetections(
      catalogId,
      profileId,
      [
        {
          id: "face-2",
          fileId: "file-1",
          x: 0.2,
          y: 0.2,
          w: 0.2,
          h: 0.2,
          embeddingBase64: b64,
          source: "onnx",
        },
      ],
      { force: true },
    );

    const overlay = openOverlayDb(dir, profileId);
    const assigned = overlay
      .prepare(`SELECT status, person_id FROM face_assignment WHERE face_id = ?`)
      .get("face-1") as { status: string; person_id: string };
    assert.equal(assigned.status, "assigned");
    assert.ok(assigned.person_id);
    overlay.close();

    const kept = service
      .listReviewFaces(profileId, "assigned")
      .some((f) => f.id === "face-1" && f.source === "onnx");
    assert.ok(kept);

    // Near-duplicate of the assigned box must not be inserted on re-analyze.
    const skipped = service.ingestFaceDetections(
      catalogId,
      profileId,
      [
        {
          id: "face-dup",
          fileId: "file-1",
          x: 0.11,
          y: 0.11,
          w: 0.2,
          h: 0.2,
          embeddingBase64: b64,
          source: "onnx",
        },
      ],
      { force: true },
    );
    assert.equal(skipped, 0);
    const dbAfter = openCatalogDb(dir, catalogId);
    const dup = dbAfter
      .prepare(`SELECT id FROM face_detection WHERE id = ?`)
      .get("face-dup") as { id: string } | undefined;
    assert.equal(dup, undefined);
    const assignedStill = dbAfter
      .prepare(`SELECT id FROM face_detection WHERE id = ?`)
      .get("face-1") as { id: string } | undefined;
    assert.ok(assignedStill);
    dbAfter.close();
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* WAL handles may remain open on Windows */
    }
  }
});

test("ingest skips detections overlapping manual faces", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-ingest-manual-"));
  try {
    const service = new CatalogService(dir);
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalogDb = openCatalogDb(dir, catalogId);
    catalogDb
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing)
         VALUES ('file-1', 'a.jpg', 'a.jpg', '.jpg', 'photo', 1, 0, 0)`,
      )
      .run();
    catalogDb.close();

    const profileId = "profile-manual-overlap";
    openOverlayDb(dir, profileId).close();

    service.createManualFace(catalogId, profileId, {
      fileId: "file-1",
      x: 0.3,
      y: 0.3,
      w: 0.25,
      h: 0.25,
    });

    const emb = new Float32Array([0.1, 0.2, 0.3, 0.4]);
    const b64 = Buffer.from(emb.buffer, emb.byteOffset, emb.byteLength).toString("base64");
    const n = service.ingestFaceDetections(
      catalogId,
      profileId,
      [
        {
          id: "face-auto",
          fileId: "file-1",
          x: 0.31,
          y: 0.3,
          w: 0.24,
          h: 0.25,
          embeddingBase64: b64,
          source: "onnx",
        },
        {
          id: "face-other",
          fileId: "file-1",
          x: 0.7,
          y: 0.7,
          w: 0.15,
          h: 0.15,
          embeddingBase64: b64,
          source: "onnx",
        },
      ],
      { force: true },
    );
    assert.equal(n, 1);

    const db = openCatalogDb(dir, catalogId);
    const ids = (
      db.prepare(`SELECT id, origin FROM face_detection WHERE file_id = ?`).all("file-1") as Array<{
        id: string;
        origin: string | null;
      }>
    ).map((r) => r.id);
    assert.ok(!ids.includes("face-auto"));
    assert.ok(ids.includes("face-other"));
    assert.equal(ids.length, 2);
    db.close();
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* WAL handles may remain open on Windows */
    }
  }
});

test("clusterFaces preview writes nothing; apply creates Unnamed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-cluster-"));
  try {
    const service = new CatalogService(dir);
    const root = path.join(dir, "media");
    fs.mkdirSync(root, { recursive: true });
    const { catalogId } = findOrCreateCatalog(service.registry, root);
    const catalogDb = openCatalogDb(dir, catalogId);
    catalogDb
      .prepare(
        `INSERT INTO file(id, relative_path, name, extension, kind, size, mtime, missing)
         VALUES ('file-1', 'a.jpg', 'a.jpg', '.jpg', 'photo', 1, 0, 0)`,
      )
      .run();
    const emb = new Float32Array(8);
    emb[0] = 1;
    const embBuf = Buffer.from(emb.buffer, emb.byteOffset, emb.byteLength);
    catalogDb
      .prepare(
        `INSERT INTO face_detection(id, file_id, x, y, w, h, embedding, tier, created_at)
         VALUES ('face-a', 'file-1', 0.1, 0.1, 0.2, 0.2, ?, 'essential', 0)`,
      )
      .run(embBuf);
    catalogDb
      .prepare(
        `INSERT INTO face_detection(id, file_id, x, y, w, h, embedding, tier, created_at)
         VALUES ('face-b', 'file-1', 0.4, 0.1, 0.2, 0.2, ?, 'essential', 0)`,
      )
      .run(embBuf);
    catalogDb.close();

    const profileId = "profile-cluster";
    const overlay = openOverlayDb(dir, profileId);
    overlay
      .prepare(
        `INSERT INTO face_assignment(face_id, person_id, status, score, excluded_person_ids)
         VALUES ('face-a', NULL, 'unassigned', NULL, '[]'),
                ('face-b', NULL, 'unassigned', NULL, '[]')`,
      )
      .run();
    overlay.close();

    const preview = service.clusterFaces(profileId, {
      catalogId,
      preset: "balanced",
      previewOnly: true,
    });
    assert.ok(preview.wouldCreate >= 1);
    assert.equal(service.listPeople(profileId).length, 0);

    const applied = service.clusterFaces(profileId, { catalogId, preset: "balanced" });
    assert.ok(applied.created >= 1);
    assert.ok(service.listPeople(profileId).some((p) => p.name.startsWith("Unnamed")));
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* WAL handles may remain open on Windows */
    }
  }
});
