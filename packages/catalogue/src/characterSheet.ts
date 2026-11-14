import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { newId } from "@mediamaster/shared";
import type { CatalogDb } from "./db/catalog.js";

export type CharacterSlot = {
  id: string;
  label: string;
  faceId?: string | null;
  fileId?: string | null;
};

export type CharacterSheetRow = {
  id: string;
  person_id: string;
  label: string;
  era: string | null;
  active: number;
  slots_json: string;
  created_at: number;
};

export type CharacterSheet = {
  id: string;
  personId: string;
  label: string;
  era: string | null;
  active: boolean;
  slots: CharacterSlot[];
  createdAt: number;
};

export const DEFAULT_SLOT_LABELS = [
  "Front",
  "Profile",
  "Three-quarter",
  "Full",
  "Detail",
  "Smile",
  "Young",
  "Older",
];

export function defaultSlots(): CharacterSlot[] {
  return DEFAULT_SLOT_LABELS.map((label) => ({
    id: newId(),
    label,
    faceId: null,
    fileId: null,
  }));
}

function rowToSheet(row: CharacterSheetRow): CharacterSheet {
  let slots: CharacterSlot[] = [];
  try {
    slots = JSON.parse(row.slots_json) as CharacterSlot[];
  } catch {
    slots = defaultSlots();
  }
  return {
    id: row.id,
    personId: row.person_id,
    label: row.label,
    era: row.era,
    active: !!row.active,
    slots,
    createdAt: row.created_at,
  };
}

export function listCharacterSheets(overlay: CatalogDb, personId: string): CharacterSheet[] {
  const rows = overlay
    .prepare(
      `SELECT id, person_id, label, era, active, slots_json, created_at
       FROM character_sheet WHERE person_id = ? ORDER BY created_at DESC`,
    )
    .all(personId) as CharacterSheetRow[];
  return rows.map(rowToSheet);
}

export function createCharacterSheet(
  overlay: CatalogDb,
  personId: string,
  label: string,
  era?: string | null,
): CharacterSheet {
  const id = newId();
  const slots = defaultSlots();
  const now = Date.now();
  overlay
    .prepare(
      `INSERT INTO character_sheet(id, person_id, label, era, active, slots_json, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
    )
    .run(id, personId, label.trim() || "Reference sheet", era ?? null, JSON.stringify(slots), now);
  return { id, personId, label: label.trim() || "Reference sheet", era: era ?? null, active: false, slots, createdAt: now };
}

export function updateCharacterSheet(
  overlay: CatalogDb,
  sheetId: string,
  patch: Partial<Pick<CharacterSheet, "label" | "era" | "active" | "slots">>,
): CharacterSheet | null {
  const row = overlay
    .prepare(`SELECT id, person_id, label, era, active, slots_json, created_at FROM character_sheet WHERE id = ?`)
    .get(sheetId) as CharacterSheetRow | undefined;
  if (!row) return null;
  if (patch.active) {
    overlay
      .prepare(`UPDATE character_sheet SET active = 0 WHERE person_id = ?`)
      .run(row.person_id);
  }
  const label = patch.label ?? row.label;
  const era = patch.era !== undefined ? patch.era : row.era;
  const active = patch.active !== undefined ? (patch.active ? 1 : 0) : row.active;
  const slots = patch.slots ?? (JSON.parse(row.slots_json) as CharacterSlot[]);
  overlay
    .prepare(`UPDATE character_sheet SET label = ?, era = ?, active = ?, slots_json = ? WHERE id = ?`)
    .run(label, era, active, JSON.stringify(slots), sheetId);
  return rowToSheet({
    ...row,
    label,
    era,
    active,
    slots_json: JSON.stringify(slots),
  });
}

export function autoFillSlots(
  overlay: CatalogDb,
  catalogDb: CatalogDb,
  personId: string,
  slots: CharacterSlot[],
): CharacterSlot[] {
  const faces = overlay
    .prepare(
      `SELECT face_id, person_id FROM face_assignment
       WHERE person_id = ? AND status = 'assigned'
       ORDER BY score DESC LIMIT ?`,
    )
    .all(personId, slots.length) as Array<{ face_id: string }>;
  const next = slots.map((s) => ({ ...s }));
  let i = 0;
  for (const face of faces) {
    if (i >= next.length) break;
    const det = catalogDb
      .prepare(`SELECT file_id FROM face_detection WHERE id = ?`)
      .get(face.face_id) as { file_id: string } | undefined;
    next[i].faceId = face.face_id;
    next[i].fileId = det?.file_id ?? null;
    i += 1;
  }
  return next;
}

export async function exportCharacterSheetPng(opts: {
  overlay: CatalogDb;
  catalogDb: CatalogDb;
  rootPath: string;
  dataDir: string;
  profileId: string;
  sheet: CharacterSheet;
}): Promise<string> {
  const cols = 4;
  const cell = 256;
  const pad = 8;
  const rows = Math.ceil(opts.sheet.slots.length / cols);
  const width = cols * cell + (cols + 1) * pad;
  const height = rows * cell + (rows + 1) * pad + 48;
  const composites: sharp.OverlayOptions[] = [];

  for (let i = 0; i < opts.sheet.slots.length; i++) {
    const slot = opts.sheet.slots[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const left = pad + col * (cell + pad);
    const top = 48 + pad + row * (cell + pad);
    if (slot.fileId && slot.faceId) {
      const det = opts.catalogDb
        .prepare(`SELECT x, y, w, h FROM face_detection WHERE id = ?`)
        .get(slot.faceId) as { x: number; y: number; w: number; h: number } | undefined;
      const file = opts.catalogDb
        .prepare(`SELECT relative_path FROM file WHERE id = ?`)
        .get(slot.fileId) as { relative_path: string } | undefined;
      if (det && file) {
        const abs = path.join(opts.rootPath, file.relative_path);
        if (fs.existsSync(abs)) {
          const meta = await sharp(abs, { failOn: "none" }).metadata();
          const fw = meta.width ?? 0;
          const fh = meta.height ?? 0;
          if (fw > 0 && fh > 0) {
            const buf = await sharp(abs, { failOn: "none" })
              .extract({
                left: Math.max(0, Math.floor(det.x * fw)),
                top: Math.max(0, Math.floor(det.y * fh)),
                width: Math.max(1, Math.floor(det.w * fw)),
                height: Math.max(1, Math.floor(det.h * fh)),
              })
              .resize(cell, cell, { fit: "cover" })
              .png()
              .toBuffer();
            composites.push({ input: buf, left, top });
          }
        }
      }
    }
  }

  const title = Buffer.from(
    `<svg width="${width}" height="40"><text x="8" y="28" font-family="sans-serif" font-size="18" fill="white">${escapeXml(opts.sheet.label)}${opts.sheet.era ? ` · ${escapeXml(opts.sheet.era)}` : ""}</text></svg>`,
  );
  const outDir = path.join(opts.dataDir, "profiles", opts.profileId, "character-sheets");
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, `${opts.sheet.id}.png`);
  await sharp({
    create: { width, height, channels: 4, background: { r: 24, g: 24, b: 28, alpha: 1 } },
  })
    .composite([{ input: title, top: 4, left: 0 }, ...composites])
    .png()
    .toFile(out);
  return out;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}