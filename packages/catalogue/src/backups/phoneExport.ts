/**
 * Forensic phone-backup export: Markdown conversation dump + provenance paths.
 */
import fs from "node:fs";
import path from "node:path";
import type { CatalogDb } from "../db/catalog.js";
import type { IosDecryptContext } from "./iosDecrypt.js";
import {
  detectRegisteredApps,
  listRegisteredAppChats,
  listRegisteredAppMessages,
} from "./appMessaging.js";
import { listChatMessages, listPhoneCategory, mediaRootFor } from "./phoneData.js";

export type PhoneExportResult = {
  outDir: string;
  chatsWritten: number;
  filesCopied: number;
};

export function exportPhoneBackupForensic(opts: {
  catalogDb: CatalogDb;
  backupRoot: string;
  dataDir: string;
  catalogId: string;
  outDir: string;
  decrypt?: IosDecryptContext | null;
}): PhoneExportResult {
  fs.mkdirSync(opts.outDir, { recursive: true });
  const mediaRoot = mediaRootFor(opts.catalogDb, opts.dataDir, opts.catalogId, opts.backupRoot);
  const ctx = {
    backupRoot: opts.backupRoot,
    mediaRoot,
    decrypt: opts.decrypt,
    catalogDb: opts.catalogDb,
    dataDir: opts.dataDir,
    catalogId: opts.catalogId,
  };

  let chatsWritten = 0;
  let filesCopied = 0;
  const indexLines: string[] = [
    `# Phone backup export`,
    ``,
    `Root: \`${opts.backupRoot}\``,
    `Generated: ${new Date().toISOString()}`,
    ``,
    `## Conversations`,
    ``,
  ];

  // Native SMS / iMessage
  const smsChats = listPhoneCategory("messages", {
    backupRoot: opts.backupRoot,
    mediaRoot,
    decrypt: opts.decrypt,
    catalogDb: opts.catalogDb,
  });
  for (const chat of smsChats.slice(0, 500)) {
    const result = listChatMessages(chat.id, {
      ...ctx,
      limit: 10000,
    });
    const slug = safeSlug(`sms-${chat.id}-${chat.title}`);
    const mdPath = path.join(opts.outDir, "messages", `${slug}.md`);
    fs.mkdirSync(path.dirname(mdPath), { recursive: true });
    const body = formatChatMarkdown(chat.title, "SMS/iMessage", result.messages, (att) => {
      const copied = copyAttachment(opts, att.fileId, path.join(opts.outDir, "media", slug));
      if (copied) filesCopied += 1;
      return copied;
    });
    fs.writeFileSync(mdPath, body, "utf8");
    indexLines.push(`- [SMS] [${chat.title}](messages/${slug}.md)`);
    chatsWritten += 1;
  }

  // Registered apps
  const apps = detectRegisteredApps(ctx);
  for (const app of apps) {
    if (app.subtitle !== "chats" && app.subtitle !== "locked") continue;
    const chats = listRegisteredAppChats(app.id, ctx);
    for (const chat of chats.slice(0, 300)) {
      const result = listRegisteredAppMessages(chat.id, { ...ctx, limit: 10000 });
      const slug = safeSlug(`${app.id}-${chat.id}-${chat.title}`);
      const mdPath = path.join(opts.outDir, "apps", app.id, `${slug}.md`);
      fs.mkdirSync(path.dirname(mdPath), { recursive: true });
      const body = formatChatMarkdown(chat.title, app.title, result.messages, (att) => {
        const copied = copyAttachment(
          opts,
          att.fileId,
          path.join(opts.outDir, "media", app.id, slug),
        );
        if (copied) filesCopied += 1;
        return copied;
      });
      fs.writeFileSync(mdPath, body, "utf8");
      indexLines.push(`- [${app.title}] [${chat.title}](apps/${app.id}/${slug}.md)`);
      chatsWritten += 1;
    }
  }

  // Provenance CSV of message media in catalogue
  const rows = opts.catalogDb
    .prepare(
      `SELECT id, name, origin_path, relative_path, message_chat_id, message_id
       FROM file WHERE missing = 0 AND backup_source = 'messages' LIMIT 100000`,
    )
    .all() as Array<{
    id: string;
    name: string | null;
    origin_path: string | null;
    relative_path: string | null;
    message_chat_id: string | null;
    message_id: string | null;
  }>;
  const csv = [
    "id,name,origin_path,relative_path,message_chat_id,message_id",
    ...rows.map((r) =>
      [r.id, r.name, r.origin_path, r.relative_path, r.message_chat_id, r.message_id]
        .map(csvEscape)
        .join(","),
    ),
  ].join("\n");
  fs.writeFileSync(path.join(opts.outDir, "message-media-provenance.csv"), csv, "utf8");
  fs.writeFileSync(path.join(opts.outDir, "README.md"), indexLines.join("\n") + "\n", "utf8");
  fs.writeFileSync(
    path.join(opts.outDir, "index.html"),
    `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Phone export</title></head>
<body><h1>Phone backup export</h1><p>Open <a href="README.md">README.md</a> for conversation index.
Provenance: <a href="message-media-provenance.csv">message-media-provenance.csv</a></p></body></html>`,
    "utf8",
  );

  return { outDir: opts.outDir, chatsWritten, filesCopied };
}

function formatChatMarkdown(
  title: string,
  service: string,
  messages: Array<{
    id: string;
    text?: string | null;
    dateMs?: number | null;
    isFromMe: boolean;
    handle?: string | null;
    attachments: Array<{ id: string; fileName?: string; fileId?: string | null }>;
  }>,
  onAtt: (att: { fileId?: string | null; fileName?: string }) => string | null,
): string {
  const lines = [`# ${title}`, ``, `Service: ${service}`, ``];
  for (const m of messages) {
    const when = m.dateMs ? new Date(m.dateMs).toISOString() : "";
    const who = m.isFromMe ? "Me" : m.handle || "Them";
    lines.push(`## ${when} — ${who}`);
    lines.push(``);
    lines.push(m.text || "_(no text)_");
    lines.push(``);
    for (const a of m.attachments) {
      const rel = onAtt(a);
      if (rel) lines.push(`- Attachment: [${a.fileName || a.id}](${rel})`);
      else if (a.fileName) lines.push(`- Attachment: ${a.fileName}`);
    }
    lines.push(``);
  }
  return lines.join("\n");
}

function copyAttachment(
  opts: { catalogDb: CatalogDb; dataDir: string; catalogId: string; backupRoot: string },
  fileId: string | null | undefined,
  destDir: string,
): string | null {
  if (!fileId) return null;
  const row = opts.catalogDb
    .prepare(`SELECT relative_path, origin_path, name FROM file WHERE id = ?`)
    .get(fileId) as
    | { relative_path: string | null; origin_path: string | null; name: string | null }
    | undefined;
  if (!row) return null;
  const mediaRoot = mediaRootFor(opts.catalogDb, opts.dataDir, opts.catalogId, opts.backupRoot);
  const candidates = [row.relative_path, row.origin_path]
    .filter(Boolean)
    .map((p) => path.join(mediaRoot, p!));
  const src = candidates.find((p) => fs.existsSync(p));
  if (!src) return null;
  fs.mkdirSync(destDir, { recursive: true });
  const destName = row.name || path.basename(src);
  const dest = path.join(destDir, destName);
  try {
    fs.copyFileSync(src, dest);
    return path.relative(path.join(opts.dataDir), dest).replace(/\\/g, "/");
  } catch {
    return null;
  }
}

function safeSlug(value: string): string {
  return value
    .replace(/[^\w.-]+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 80);
}

function csvEscape(value: string | null | undefined): string {
  const s = value ?? "";
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}
