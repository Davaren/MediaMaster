import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { extensionOf, kindFromExtension } from "@mediamaster/shared";
import type { DiscoverEntry } from "../scan.js";
import { classifyIosMediaSource } from "./classify.js";

export type IosMediaHit = {
  relativePath: string;
  domain: string;
  fileId: string;
  source: "camera" | "messages" | "music";
  size: number;
  mtime: number;
  /** Path used to open bytes (hash shard under backup root). */
  diskRelativePath: string;
};

export type PhoneBrowserCategory =
  | "messages"
  | "contacts"
  | "calendar"
  | "notes"
  | "email"
  | "calls"
  | "voicemail"
  | "web"
  | "apps"
  | "music"
  | "camera";

/**
 * List library media from a modern iOS Manifest.db (camera / messages / music only).
 */
export function listIosManifestMedia(backupRoot: string): IosMediaHit[] {
  const dbPath = path.join(backupRoot, "Manifest.db");
  if (!fs.existsSync(dbPath)) return [];
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const rows = db
      .prepare(
        `SELECT fileID, domain, relativePath, flags FROM Files
         WHERE relativePath IS NOT NULL AND relativePath != ''`,
      )
      .all() as Array<{ fileID: string; domain: string; relativePath: string; flags: number }>;
    const out: IosMediaHit[] = [];
    for (const row of rows) {
      const source = classifyIosMediaSource(row.domain, row.relativePath);
      if (!source) continue;
      const diskRelativePath = path.join(row.fileID.slice(0, 2), row.fileID).split(path.sep).join("/");
      const disk = path.join(backupRoot, diskRelativePath);
      let size = 0;
      let mtime = Date.now();
      try {
        const st = fs.statSync(disk);
        size = st.size;
        mtime = Math.trunc(st.mtimeMs);
      } catch {
        /* blob missing */
      }
      out.push({
        relativePath: row.relativePath,
        domain: row.domain,
        fileId: row.fileID,
        source,
        size,
        mtime,
        diskRelativePath,
      });
    }
    return out;
  } finally {
    db.close();
  }
}

/** Convert manifest hits into discover entries for the shared scan pipeline. */
export function iosHitsToDiscoverEntries(hits: IosMediaHit[]): DiscoverEntry[] {
  return hits.map((hit) => ({
    relativePath: hit.diskRelativePath,
    name: path.basename(hit.relativePath) || hit.fileId,
    size: hit.size,
    mtime: hit.mtime,
    birthTime: hit.mtime,
    backupSource: hit.source,
    originPath: hit.relativePath,
    backupDomain: hit.domain,
    backupFileId: hit.fileId,
  }));
}

/** @deprecated Prefer listIosManifestMedia + discoverFolder({ entries }). */
export function ingestIosManifestIntoCatalog(
  // kept for callers during transition
  _db: unknown,
  backupRoot: string,
): { inserted: number; seen: number; entries: DiscoverEntry[] } {
  const hits = listIosManifestMedia(backupRoot);
  const entries = iosHitsToDiscoverEntries(hits);
  return { inserted: 0, seen: entries.length, entries };
}

export function iosCategoryAvailability(backupRoot: string): Record<PhoneBrowserCategory, boolean> {
  const media = listIosManifestMedia(backupRoot);
  return {
    messages: media.some((m) => m.source === "messages"),
    contacts: iosDbExists(backupRoot, /AddressBook|Contacts/i),
    calendar: iosDbExists(backupRoot, /Calendar/i),
    notes: iosDbExists(backupRoot, /Notes/i),
    email: iosDbExists(backupRoot, /Mail|EnvelopeIndex/i),
    calls: iosDbExists(backupRoot, /CallHistory|call_history/i),
    voicemail: iosDbExists(backupRoot, /voicemail/i),
    web: iosDbExists(backupRoot, /History|Safari/i),
    apps: iosDbExists(backupRoot, /AppDomain/i) || hasAppDomainFiles(backupRoot),
    music: media.some((m) => m.source === "music"),
    camera: media.some((m) => m.source === "camera"),
  };
}

function iosDbExists(backupRoot: string, re: RegExp): boolean {
  const dbPath = path.join(backupRoot, "Manifest.db");
  if (!fs.existsSync(dbPath)) return false;
  try {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      const row = db
        .prepare(
          `SELECT 1 AS ok FROM Files WHERE domain LIKE ? OR relativePath LIKE ? LIMIT 1`,
        )
        .get(`%${re.source.replace(/\|/g, "%")}%`, `%${re.source.replace(/\|/g, "%")}%`) as
        | { ok: number }
        | undefined;
      // Fallback: scan a capped set of domains
      if (row) return true;
      const domains = db
        .prepare(`SELECT DISTINCT domain FROM Files LIMIT 500`)
        .all() as Array<{ domain: string }>;
      return domains.some((d) => re.test(d.domain));
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

function hasAppDomainFiles(backupRoot: string): boolean {
  const dbPath = path.join(backupRoot, "Manifest.db");
  if (!fs.existsSync(dbPath)) return false;
  try {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      const row = db
        .prepare(`SELECT 1 AS ok FROM Files WHERE domain LIKE 'AppDomain%' LIMIT 1`)
        .get() as { ok: number } | undefined;
      return !!row;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

export function extensionOfPhonePath(relativePath: string): string {
  return extensionOf(path.basename(relativePath));
}

export function isIosLibraryMediaPath(domain: string, relativePath: string): boolean {
  return classifyIosMediaSource(domain, relativePath) !== null;
}

void kindFromExtension;
