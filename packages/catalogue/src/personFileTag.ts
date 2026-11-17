import type { CatalogDb } from "./db/catalog.js";

export type PersonFileTag = {
  personId: string;
  personName: string;
  createdAt: number;
};

export function listPersonFileTags(overlay: CatalogDb, fileId: string): PersonFileTag[] {
  try {
    return (
      overlay
        .prepare(
          `SELECT t.person_id AS personId, p.name AS personName, t.created_at AS createdAt
           FROM person_file_tag t
           JOIN person p ON p.id = t.person_id
           WHERE t.file_id = ?
           ORDER BY p.name COLLATE NOCASE`,
        )
        .all(fileId) as PersonFileTag[]
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes("no such table")) return [];
    throw e;
  }
}

export function tagPersonOnFile(overlay: CatalogDb, fileId: string, personId: string): void {
  const person = overlay.prepare(`SELECT id FROM person WHERE id = ?`).get(personId);
  if (!person) {
    throw Object.assign(new Error("Person not found"), { code: "not_found" });
  }
  overlay
    .prepare(
      `INSERT OR IGNORE INTO person_file_tag(file_id, person_id, created_at) VALUES (?, ?, ?)`,
    )
    .run(fileId, personId, Date.now());
}

export function untagPersonOnFile(overlay: CatalogDb, fileId: string, personId: string): void {
  overlay
    .prepare(`DELETE FROM person_file_tag WHERE file_id = ? AND person_id = ?`)
    .run(fileId, personId);
}

export function deletePersonFileTagsForPerson(overlay: CatalogDb, personId: string): void {
  try {
    overlay.prepare(`DELETE FROM person_file_tag WHERE person_id = ?`).run(personId);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes("no such table")) return;
    throw e;
  }
}

export function reassignPersonFileTags(
  overlay: CatalogDb,
  sourcePersonId: string,
  targetPersonId: string,
): void {
  try {
    const rows = overlay
      .prepare(`SELECT file_id FROM person_file_tag WHERE person_id = ?`)
      .all(sourcePersonId) as Array<{ file_id: string }>;
    const insert = overlay.prepare(
      `INSERT OR IGNORE INTO person_file_tag(file_id, person_id, created_at) VALUES (?, ?, ?)`,
    );
    const now = Date.now();
    for (const row of rows) {
      insert.run(row.file_id, targetPersonId, now);
    }
    overlay.prepare(`DELETE FROM person_file_tag WHERE person_id = ?`).run(sourcePersonId);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes("no such table")) return;
    throw e;
  }
}

export function deletePersonFileTagsForFile(overlay: CatalogDb, fileId: string): void {
  try {
    overlay.prepare(`DELETE FROM person_file_tag WHERE file_id = ?`).run(fileId);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes("no such table")) return;
    throw e;
  }
}
