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
    apps: any(/fit|youtube|maps|drive|play/i),
    music: any(/play music|youtube music|music/i),
    camera: any(/photos|google photos|photo/i),
  };
}