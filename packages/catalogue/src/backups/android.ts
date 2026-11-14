import fs from "node:fs";
import path from "node:path";
import type { PhoneBrowserCategory } from "./ios.js";

function walkExists(root: string, maxDepth: number, test: (rel: string) => boolean): boolean {
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > maxDepth) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const rel = path.relative(root, path.join(dir, ent.name)).replace(/\\/g, "/");
      if (test(rel) || test(ent.name)) return true;
      if (ent.isDirectory() && depth < maxDepth) {
        queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
      }
    }
  }
  return false;
}

export function androidTreeCategoryAvailability(rootPath: string): Record<PhoneBrowserCategory, boolean> {
  const match = (re: RegExp) => walkExists(rootPath, 5, (s) => re.test(s.toLowerCase()));
  return {
    messages: match(/sms|mms|whatsapp|messages/),
    contacts: match(/contacts2?\.db|contacts\//),
    calendar: match(/calendar|calendar\.db/),
    notes: match(/notes|snote|keep/),
    email: match(/email|mail\.db|gmail/),
    calls: match(/calllog|calls\.db|call_history/),
    voicemail: match(/voicemail/),
    web: match(/browser|history|chrome|webview/),
    apps: match(/apps\/|com\.android|package/),
    music: match(/music\/|\.mp3|\.m4a|media\/audio/),
    camera: match(/dcim|camera\/|\.jpg|\.jpeg|\.heic/),
  };
}

export function androidAbCategoryAvailability(rootPath: string, abPath: string | null): Record<PhoneBrowserCategory, boolean> {
  if (!abPath) return androidTreeCategoryAvailability(rootPath);
  const locked = (() => {
    try {
      const lines = fs.readFileSync(abPath).subarray(0, 64).toString("utf8").split("\n");
      return (lines[3] || "").trim().toLowerCase() !== "none";
    } catch {
      return true;
    }
  })();
  if (locked) {
    const empty = false as const;
    return {
      messages: empty,
      contacts: empty,
      calendar: empty,
      notes: empty,
      email: empty,
      calls: empty,
      voicemail: empty,
      web: empty,
      apps: empty,
      music: empty,
      camera: empty,
    };
  }
  return {
    messages: true,
    contacts: true,
    calendar: true,
    notes: true,
    email: true,
    calls: true,
    voicemail: false,
    web: true,
    apps: true,
    music: true,
    camera: true,
  };
}