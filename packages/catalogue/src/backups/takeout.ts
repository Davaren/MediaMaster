import fs from "node:fs";
import path from "node:path";
import type { PhoneBrowserCategory } from "./ios.js";

export function takeoutCategoryAvailability(rootPath: string): Record<PhoneBrowserCategory, boolean> {
  const has = (...parts: string[]) => fs.existsSync(path.join(rootPath, ...parts));
  const names = new Set(
    fs.existsSync(rootPath)
      ? fs.readdirSync(rootPath).map((n) => n.toLowerCase())
      : [],
  );
  const takeoutDir = has("Takeout")
    ? path.join(rootPath, "Takeout")
  : rootPath;
  const takeoutNames = new Set(
    fs.existsSync(takeoutDir)
      ? fs.readdirSync(takeoutDir).map((n) => n.toLowerCase())
      : [],
  );
  const any = (re: RegExp) =>
    [...names, ...takeoutNames].some((n) => re.test(n)) ||
    fs.existsSync(rootPath) &&
      fs
        .readdirSync(rootPath, { withFileTypes: true })
        .some((e) => e.isDirectory() && re.test(e.name));

  return {
    messages: any(/message|hangouts|voice|sms/i) || has("Mail"),
    contacts: any(/contact/i) || has("Contacts"),
    calendar: any(/calendar/i) || has("Calendar"),
    notes: any(/keep|note/i),
    email: any(/mail|gmail/i) || has("Mail"),
    calls: any(/call|voice/i),
    voicemail: any(/voicemail/i),
    web: any(/chrome|history|activity/i),
    apps:
      any(/fit|youtube|maps|drive|play|hangouts|chat/i) ||
      has("Takeout", "Hangouts") ||
      has("Hangouts"),
    music: any(/play music|youtube music|music/i),
    camera: any(/photos|google photos|photo/i),
  };
}

/** List Takeout Contacts/*.vcf as phone list items when no device contacts DB. */
export function takeoutVcardContacts(rootPath: string, search?: string): Array<{
  id: string;
  title: string;
  subtitle?: string;
}> {
  const dirs = [
    path.join(rootPath, "Contacts"),
    path.join(rootPath, "Takeout", "Contacts"),
  ];
  const items: Array<{ id: string; title: string; subtitle?: string }> = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const name of fs.readdirSync(dir).slice(0, 500)) {
        if (!/\.vcf$/i.test(name)) continue;
        const raw = fs.readFileSync(path.join(dir, name), "utf8");
        const fn = /^FN:(.+)$/m.exec(raw)?.[1]?.trim() || name;
        items.push({ id: `vcf:${name}`, title: fn, subtitle: name });
      }
    } catch {
      /* ignore */
    }
  }
  if (!search?.trim()) return items;
  const q = search.trim().toLowerCase();
  return items.filter(
    (i) => i.title.toLowerCase().includes(q) || (i.subtitle && i.subtitle.toLowerCase().includes(q)),
  );
}