/**
 * Forensic app-messaging registry: detect messengers/vaults/file-share caches,
 * list chats, read messages/media, resolve origins. Chat ids are namespaced (wa:, tg:, …).
 */
import fs from "node:fs";
import path from "node:path";
import type { CatalogDb } from "../db/catalog.js";
import {
  resolveIosDbDecrypted,
  type IosDecryptContext,
} from "./iosDecrypt.js";
import { resolveLegacyMbdbFile } from "./iosLegacy.js";
import {
  columnExists,
  findPackageDir,
  findUnder,
  findUnderMatching,
  listDirItems,
  openReadonly,
  pathLooksLikeMedia,
  tableExists,
} from "./appFs.js";
import { resolveWhatsAppMsgstore } from "./whatsappCrypt.js";

export type PhoneListItem = {
  id: string;
  title: string;
  subtitle?: string;
  dateMs?: number | null;
  extra?: Record<string, string | number | null>;
};

export type PhoneMessageAttachment = {
  id: string;
  fileName?: string;
  mimeType?: string | null;
  fileId?: string | null;
  kind?: "image" | "video" | "audio" | "other";
};

export type PhoneMessage = {
  id: string;
  text?: string | null;
  dateMs?: number | null;
  isFromMe: boolean;
  handle?: string | null;
  partyName?: string | null;
  service?: string | null;
  attachments: PhoneMessageAttachment[];
};

export type PhoneChatMessagesResult = {
  messages: PhoneMessage[];
  hasMore: boolean;
  hasMoreAfter: boolean;
  items: PhoneListItem[];
};

export type PhoneChatMediaItem = PhoneMessageAttachment & {
  messageId: string;
  dateMs?: number | null;
};

export type PhoneChatMediaResult = {
  items: PhoneChatMediaItem[];
};

export type MessageOrigin = {
  chatId: string;
  messageId: string;
};

function resolveIosDb(
  backupRoot: string,
  likePatterns: string[],
  decrypt?: IosDecryptContext | null,
): string | null {
  if (decrypt) {
    return resolveIosDbDecrypted(backupRoot, likePatterns, decrypt);
  }
  const manifest = path.join(backupRoot, "Manifest.db");
  if (fs.existsSync(manifest)) {
    const mdb = openReadonly(manifest);
    if (mdb) {
      try {
        for (const like of likePatterns) {
          const row = mdb
            .prepare(`SELECT fileID FROM Files WHERE relativePath LIKE ? LIMIT 1`)
            .get(like) as { fileID: string } | undefined;
          if (!row) continue;
          const sharded = path.join(backupRoot, row.fileID.slice(0, 2), row.fileID);
          if (fs.existsSync(sharded)) return sharded;
          const flat = path.join(backupRoot, row.fileID);
          if (fs.existsSync(flat)) return flat;
        }
      } finally {
        mdb.close();
      }
    }
  }
  return resolveLegacyMbdbFile(backupRoot, likePatterns);
}

export type AppKind = "messenger" | "vault" | "fileshare" | "takeout";

export type AppMessengerId =
  | "whatsapp"
  | "telegram"
  | "skype"
  | "signal"
  | "messenger"
  | "instagram"
  | "viber"
  | "discord"
  | "line"
  | "snapchat"
  | "wickr"
  | "threema"
  | "session"
  | "element"
  | "wire"
  | "briar"
  | "dust"
  | "confide"
  | "kakaotalk"
  | "wechat"
  | "hangouts"
  | "shareit"
  | "xender"
  | "sendanywhere"
  | "dropbox"
  | "onedrive"
  | "googledrive"
  | "mega"
  | "vault"
  | "keepsafe"
  | "vaulty"
  | "privatephotovault"
  | "calculatorvault";

export type AppContext = {
  backupRoot: string;
  mediaRoot: string;
  decrypt?: IosDecryptContext | null;
  catalogDb?: CatalogDb;
  dataDir?: string;
  catalogId?: string;
  /** WhatsApp / vault / Signal key material */
  appKey?: string | null;
  beforeId?: string;
  afterId?: string;
  aroundId?: string;
  limit?: number;
};

export type AppDefinition = {
  id: AppMessengerId;
  title: string;
  kind: AppKind;
  ns: string;
  packages: string[];
  iosPatterns?: string[];
  mediaPathHints: string[];
  dbNames?: string[];
};

const PAGE = 80;

export const APP_REGISTRY: AppDefinition[] = [
  {
    id: "whatsapp",
    title: "WhatsApp",
    kind: "messenger",
    ns: "wa",
    packages: ["com.whatsapp", "com.whatsapp.w4b"],
    iosPatterns: ["%/ChatStorage.sqlite"],
    mediaPathHints: ["whatsapp", "com.whatsapp", "whatsapp/media"],
    dbNames: ["msgstore.db", "ChatStorage.sqlite"],
  },
  {
    id: "telegram",
    title: "Telegram",
    kind: "messenger",
    ns: "tg",
    packages: ["org.telegram.messenger", "org.telegram.messenger.web"],
    iosPatterns: ["%/telegram-data%", "%/tgdata/%"],
    mediaPathHints: ["telegram", "org.telegram"],
    dbNames: ["cache4.db", "db_sqlite"],
  },
  {
    id: "skype",
    title: "Skype",
    kind: "messenger",
    ns: "skype",
    packages: ["com.skype.raider", "com.skype.rover", "com.skype.android.access"],
    iosPatterns: ["%/skype%", "%/s4l-%"],
    mediaPathHints: ["skype", "com.skype"],
    dbNames: ["main.db", "skype.db", "livingo.db"],
  },
  {
    id: "signal",
    title: "Signal",
    kind: "messenger",
    ns: "signal",
    packages: ["org.thoughtcrime.securesms"],
    iosPatterns: ["%/signal%", "%/GrdbDatabase%"],
    mediaPathHints: ["signal", "org.thoughtcrime.securesms"],
    dbNames: ["signal.db", "database.sqlite", "signal.sqlite"],
  },
  {
    id: "messenger",
    title: "Facebook Messenger",
    kind: "messenger",
    ns: "fb",
    packages: ["com.facebook.orca", "com.facebook.mlite"],
    iosPatterns: ["%/Messenger%", "%/com.facebook.Messenger%"],
    mediaPathHints: ["messenger", "facebook.orca", "com.facebook.orca"],
    dbNames: ["threads_db2", "threads_db", "msys_database"],
  },
  {
    id: "instagram",
    title: "Instagram",
    kind: "messenger",
    ns: "ig",
    packages: ["com.instagram.android"],
    iosPatterns: ["%/Instagram%", "%/com.burbn.instagram%"],
    mediaPathHints: ["instagram", "com.instagram"],
    dbNames: ["direct.db", "instagram.db", "threads_db2"],
  },
  {
    id: "viber",
    title: "Viber",
    kind: "messenger",
    ns: "viber",
    packages: ["com.viber.voip"],
    iosPatterns: ["%/Viber%", "%/com.viber%"],
    mediaPathHints: ["viber", "com.viber"],
    dbNames: ["viber_data", "viber.db"],
  },
  {
    id: "discord",
    title: "Discord",
    kind: "messenger",
    ns: "discord",
    packages: ["com.discord"],
    iosPatterns: ["%/discord%", "%/com.hammerandchisel.discord%"],
    mediaPathHints: ["discord", "com.discord"],
    dbNames: ["databases", "KVStore"],
  },
  {
    id: "line",
    title: "LINE",
    kind: "messenger",
    ns: "line",
    packages: ["jp.naver.line.android"],
    iosPatterns: ["%/LINE%", "%/jp.naver.line%"],
    mediaPathHints: ["line", "jp.naver.line"],
    dbNames: ["naver_line", "line.db"],
  },
  {
    id: "snapchat",
    title: "Snapchat",
    kind: "messenger",
    ns: "snap",
    packages: ["com.snapchat.android"],
    iosPatterns: ["%/snapchat%", "%/com.toyopagroup.picaboo%"],
    mediaPathHints: ["snapchat", "com.snapchat"],
    dbNames: ["main.db", "tcspahn.db"],
  },
  {
    id: "wickr",
    title: "Wickr",
    kind: "messenger",
    ns: "wickr",
    packages: ["com.mywickr.wickr", "com.wickr.pro.alpha"],
    mediaPathHints: ["wickr"],
    dbNames: ["wickr_db", "wickr.db"],
  },
  {
    id: "threema",
    title: "Threema",
    kind: "messenger",
    ns: "threema",
    packages: ["ch.threema.app"],
    mediaPathHints: ["threema"],
    dbNames: ["threema.db", "message.db"],
  },
  {
    id: "session",
    title: "Session",
    kind: "messenger",
    ns: "session",
    packages: ["network.loki.messenger"],
    mediaPathHints: ["session", "loki.messenger"],
    dbNames: ["session.db", "loki.db"],
  },
  {
    id: "element",
    title: "Element",
    kind: "messenger",
    ns: "element",
    packages: ["im.vector.app", "io.element.android.x"],
    mediaPathHints: ["element", "vector.app", "matrix"],
    dbNames: ["disk_store", "matrix-sdk-account.db"],
  },
  {
    id: "wire",
    title: "Wire",
    kind: "messenger",
    ns: "wire",
    packages: ["com.wire"],
    mediaPathHints: ["wire", "com.wire"],
    dbNames: ["wire.db"],
  },
  {
    id: "briar",
    title: "Briar",
    kind: "messenger",
    ns: "briar",
    packages: ["org.briarproject.briar.android"],
    mediaPathHints: ["briar"],
    dbNames: ["db", "briar.db"],
  },
  {
    id: "dust",
    title: "Dust",
    kind: "messenger",
    ns: "dust",
    packages: ["com.radicalapps.cyberdust"],
    mediaPathHints: ["dust", "cyberdust"],
    dbNames: ["dust.db"],
  },
  {
    id: "confide",
    title: "Confide",
    kind: "messenger",
    ns: "confide",
    packages: ["com.confide.confide"],
    mediaPathHints: ["confide"],
    dbNames: ["confide.db"],
  },
  {
    id: "kakaotalk",
    title: "KakaoTalk",
    kind: "messenger",
    ns: "kakao",
    packages: ["com.kakao.talk"],
    mediaPathHints: ["kakao", "kakaotalk"],
    dbNames: ["KakaoTalk.db", "kakaotalk.db"],
  },
  {
    id: "wechat",
    title: "WeChat",
    kind: "messenger",
    ns: "wechat",
    packages: ["com.tencent.mm"],
    mediaPathHints: ["tencent", "wechat", "micromsg"],
    dbNames: ["EnMicroMsg.db", "MicroMsg.db"],
  },
  {
    id: "hangouts",
    title: "Hangouts / Google Chat",
    kind: "takeout",
    ns: "hangouts",
    packages: [],
    mediaPathHints: ["hangouts", "google chat", "takeout"],
    dbNames: [],
  },
  {
    id: "shareit",
    title: "SHAREit",
    kind: "fileshare",
    ns: "shareit",
    packages: ["com.lenovo.anyshare.gps", "shareit.lite"],
    mediaPathHints: ["shareit", "SHAREit"],
  },
  {
    id: "xender",
    title: "Xender",
    kind: "fileshare",
    ns: "xender",
    packages: ["cn.xender"],
    mediaPathHints: ["xender", "Xender"],
  },
  {
    id: "sendanywhere",
    title: "Send Anywhere",
    kind: "fileshare",
    ns: "sendany",
    packages: ["com.estmob.android.sendanywhere"],
    mediaPathHints: ["sendanywhere", "SendAnywhere"],
  },
  {
    id: "dropbox",
    title: "Dropbox (cache)",
    kind: "fileshare",
    ns: "dropbox",
    packages: ["com.dropbox.android"],
    mediaPathHints: ["dropbox"],
  },
  {
    id: "onedrive",
    title: "OneDrive (cache)",
    kind: "fileshare",
    ns: "onedrive",
    packages: ["com.microsoft.skydrive"],
    mediaPathHints: ["onedrive", "skydrive"],
  },
  {
    id: "googledrive",
    title: "Google Drive (cache)",
    kind: "fileshare",
    ns: "gdrive",
    packages: ["com.google.android.apps.docs"],
    mediaPathHints: ["drive", "docs"],
  },
  {
    id: "mega",
    title: "MEGA (cache)",
    kind: "fileshare",
    ns: "mega",
    packages: ["mega.privacy.android.app"],
    mediaPathHints: ["mega"],
  },
  {
    id: "keepsafe",
    title: "Vault: KeepSafe",
    kind: "vault",
    ns: "keepsafe",
    packages: ["com.kii.safe"],
    mediaPathHints: ["keepsafe", "kii.safe"],
  },
  {
    id: "vaulty",
    title: "Vault: Vaulty",
    kind: "vault",
    ns: "vaulty",
    packages: ["com.thermatk.android.xf.viewer"],
    mediaPathHints: ["vaulty"],
  },
  {
    id: "privatephotovault",
    title: "Vault: Private Photo Vault",
    kind: "vault",
    ns: "ppv",
    packages: ["com.enchantedcloud.photovault", "com.enchantedcloud.PhotoVault"],
    mediaPathHints: ["photovault", "privatephotovault"],
  },
  {
    id: "calculatorvault",
    title: "Vault: Calculator",
    kind: "vault",
    ns: "calcvault",
    packages: ["com.calculator.vault", "com.calculator.hidepictures", "com.hide.calculator"],
    mediaPathHints: ["calculator", "hidepictures", "hide.calculator"],
  },
  {
    id: "vault",
    title: "Vault (generic)",
    kind: "vault",
    ns: "vault",
    packages: [],
    mediaPathHints: ["vault", "hidephoto", "privatephoto", "lockmypic"],
  },
];

export function getAppDef(id: string): AppDefinition | undefined {
  return APP_REGISTRY.find((a) => a.id === id);
}

export function parseNamespacedId(
  raw: string,
): { ns: string; id: string } | null {
  const m = /^([a-z0-9]+):(.+)$/i.exec(raw.trim());
  if (!m) return null;
  return { ns: m[1]!.toLowerCase(), id: m[2]! };
}

export function appIdFromNamespace(ns: string): AppMessengerId | null {
  const hit = APP_REGISTRY.find((a) => a.ns === ns.toLowerCase());
  return hit?.id ?? null;
}

export function isAppNamespacedChatId(chatId: string): boolean {
  if (chatId.startsWith("vault:")) return false;
  const parsed = parseNamespacedId(chatId);
  if (!parsed) return false;
  const appId = appIdFromNamespace(parsed.ns);
  if (!appId) return false;
  const def = getAppDef(appId);
  return !!def && (def.kind === "messenger" || def.kind === "takeout");
}

/** Detect which registry apps are present in the backup. */
export function detectRegisteredApps(ctx: AppContext): PhoneListItem[] {
  const items: PhoneListItem[] = [];
  const seen = new Set<string>();

  for (const app of APP_REGISTRY) {
    if (app.id === "vault") continue; // filled by heuristic below
    const status = detectApp(app, ctx);
    if (!status.present) continue;
    seen.add(app.id);
    items.push({
      id: app.id,
      title: app.title,
      subtitle: status.locked
        ? status.reason || "locked"
        : app.kind === "messenger" || app.kind === "takeout"
          ? "chats"
          : "files",
      extra: status.locked ? { locked: 1, reason: status.reason || "" } : undefined,
    });
  }

  // Generic vault package heuristic
  const vaultHits = detectGenericVaults(ctx.mediaRoot);
  for (const v of vaultHits) {
    if (seen.has(v.id)) continue;
    items.push(v);
  }

  // Android apps/ tree leftover packages not in registry
  const appsDir = path.join(ctx.mediaRoot, "apps");
  if (fs.existsSync(appsDir)) {
    try {
      for (const name of fs.readdirSync(appsDir).slice(0, 300)) {
        if (seen.has(name)) continue;
        if (APP_REGISTRY.some((a) => a.packages.includes(name))) continue;
        items.push({ id: name, title: name, subtitle: "Android app data" });
      }
    } catch {
      /* ignore */
    }
  }

  return items;
}

function detectApp(
  app: AppDefinition,
  ctx: AppContext,
): { present: boolean; locked?: boolean; reason?: string } {
  if (app.kind === "takeout" && app.id === "hangouts") {
    return { present: findHangoutsJson(ctx.backupRoot) != null || findHangoutsJson(ctx.mediaRoot) != null };
  }

  if (app.iosPatterns?.length) {
    for (const pat of app.iosPatterns) {
      if (resolveIosDb(ctx.backupRoot, [pat], ctx.decrypt)) return { present: true };
    }
  }

  if (app.packages.length && findPackageDir(ctx.mediaRoot, app.packages)) {
    if (app.id === "whatsapp") {
      const r = resolveWhatsAppMsgstore({
        mediaRoot: ctx.mediaRoot,
        dataDir: ctx.dataDir,
        catalogId: ctx.catalogId,
        keyInput: ctx.appKey,
      });
      if (r.dbPath) return { present: true };
      if (r.locked) return { present: true, locked: true, reason: r.reason };
      // package present with media only
      return { present: true };
    }
    if (app.id === "wechat" || app.id === "signal") {
      const db = resolveAppDb(app, ctx);
      if (!db) {
        // SQLCipher / missing key — still show as present if package exists
        return {
          present: true,
          locked: true,
          reason: `${app.title} database needs unlock key`,
        };
      }
    }
    return { present: true };
  }

  if (app.dbNames?.length) {
    for (const name of app.dbNames) {
      if (findUnder(ctx.mediaRoot, [name])) return { present: true };
    }
  }

  for (const hint of app.mediaPathHints) {
    if (pathHintExists(ctx.mediaRoot, hint) || pathHintExists(ctx.backupRoot, hint)) {
      return { present: true };
    }
  }

  return { present: false };
}

function pathHintExists(root: string, hint: string): boolean {
  const lower = hint.toLowerCase();
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > 5) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name.toLowerCase().includes(lower)) return true;
      if (ent.isDirectory() && depth < 5) {
        queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
      }
    }
  }
  return false;
}

function detectGenericVaults(mediaRoot: string): PhoneListItem[] {
  const items: PhoneListItem[] = [];
  const re = /vault|hidephoto|privatephoto|lockmypic|hidesomething|secret.?calc|calculator.?vault/i;
  for (const root of [mediaRoot, path.join(mediaRoot, "data", "data"), path.join(mediaRoot, "apps")]) {
    if (!fs.existsSync(root)) continue;
    try {
      for (const name of fs.readdirSync(root).slice(0, 400)) {
        if (!re.test(name)) continue;
        if (APP_REGISTRY.some((a) => a.packages.includes(name) || a.id === name)) continue;
        items.push({
          id: `vault:${name}`,
          title: `Vault: ${name}`,
          subtitle: "files",
        });
      }
    } catch {
      /* ignore */
    }
  }
  return items;
}

function resolveAppDb(app: AppDefinition, ctx: AppContext): string | null {
  if (app.id === "whatsapp") {
    const r = resolveWhatsAppMsgstore({
      mediaRoot: ctx.mediaRoot,
      dataDir: ctx.dataDir,
      catalogId: ctx.catalogId,
      keyInput: ctx.appKey,
    });
    if (r.dbPath) return r.dbPath;
  }
  if (app.iosPatterns?.length) {
    const ios = resolveIosDb(ctx.backupRoot, app.iosPatterns, ctx.decrypt);
    if (ios) return ios;
  }
  if (app.dbNames?.length) {
    const hit = findUnder(ctx.mediaRoot, app.dbNames);
    if (hit) return hit;
    const pkg = findPackageDir(ctx.mediaRoot, app.packages);
    if (pkg) {
      const underPkg = findUnder(pkg, app.dbNames, 6);
      if (underPkg) return underPkg;
    }
  }
  return null;
}

export function listRegisteredAppChats(appId: string, ctx: AppContext): PhoneListItem[] {
  if (appId.startsWith("vault:")) {
    return [];
  }
  const app = getAppDef(appId);
  if (!app) return [];

  if (app.kind === "fileshare" || app.kind === "vault") {
    return [];
  }

  if (app.id === "hangouts") {
    return listHangoutsChats(ctx);
  }

  if (app.id === "whatsapp") return listWhatsAppChats(app, ctx);
  if (app.id === "telegram") return listTelegramChats(app, ctx);
  if (app.id === "skype") return listSkypeChats(app, ctx);
  if (app.id === "signal") return listSignalChats(app, ctx);

  // Generic SQLite chat/message table probe for remaining messengers
  return listGenericSqliteChats(app, ctx);
}

export function listRegisteredAppMessages(
  chatId: string,
  ctx: AppContext,
): PhoneChatMessagesResult {
  const empty: PhoneChatMessagesResult = {
    messages: [],
    hasMore: false,
    hasMoreAfter: false,
    items: [],
  };
  const parsed = parseNamespacedId(chatId);
  if (!parsed) return empty;
  const appId = appIdFromNamespace(parsed.ns);
  if (!appId) return empty;
  const app = getAppDef(appId);
  if (!app) return empty;

  if (appId === "whatsapp") return listWhatsAppMessages(app, parsed.id, ctx);
  if (appId === "telegram") return listTelegramMessages(app, parsed.id, ctx);
  if (appId === "skype") return listSkypeMessages(app, parsed.id, ctx);
  if (appId === "signal") return listSignalMessages(app, parsed.id, ctx);
  if (appId === "hangouts") return listHangoutsMessages(parsed.id, ctx);
  return listGenericSqliteMessages(app, parsed.id, ctx);
}

export function listRegisteredAppMedia(
  chatId: string,
  ctx: AppContext,
): PhoneChatMediaResult {
  const msgs = listRegisteredAppMessages(chatId, { ...ctx, limit: 5000 });
  const items: PhoneChatMediaItem[] = [];
  for (const m of msgs.messages) {
    for (const a of m.attachments) {
      items.push({
        ...a,
        messageId: m.id,
        dateMs: m.dateMs,
      });
    }
  }
  return { items };
}

export function resolveRegisteredAppOrigin(
  file: { id: string; name: string | null; origin_path: string | null; relative_path: string | null; message_chat_id: string | null; message_id: string | null },
  _ctx: AppContext,
): MessageOrigin | null {
  void _ctx;
  if (file.message_chat_id && file.message_id && isAppNamespacedChatId(file.message_chat_id)) {
    return { chatId: file.message_chat_id, messageId: file.message_id };
  }
  const p = (file.origin_path || file.relative_path || file.name || "").replace(/\\/g, "/").toLowerCase();
  for (const app of APP_REGISTRY) {
    if (!app.mediaPathHints.some((h) => p.includes(h))) continue;
    // Best-effort: cannot map without DB row — leave null so caller keeps stored fallback
    void app;
  }
  return null;
}

export function listRegisteredAppFiles(
  appId: string,
  ctx: AppContext,
  subpath?: string,
): PhoneListItem[] {
  const realId = appId.startsWith("vault:") ? appId.slice(6) : appId;
  const app = getAppDef(realId);

  // Prefer package dir / media hint folders
  let base: string | null = null;
  if (app?.packages.length) {
    base = findPackageDir(ctx.mediaRoot, app.packages);
  }
  if (!base && app) {
    base = findMediaHintDir(ctx.mediaRoot, app.mediaPathHints);
  }
  if (!base) {
    const underApps = path.join(ctx.mediaRoot, "apps", realId);
    if (fs.existsSync(underApps)) base = underApps;
  }
  if (!base && appId.startsWith("vault:")) {
    base = findPackageDir(ctx.mediaRoot, [realId]) || findUnder(ctx.mediaRoot, []) || null;
    // search for directory named realId
    base = findNamedDir(ctx.mediaRoot, realId);
  }
  if (!base) {
    // Fallback legacy apps/<id>
    base = path.join(ctx.mediaRoot, "apps", realId);
  }
  if (!fs.existsSync(base)) return [];
  const dir = subpath ? path.join(base, subpath) : base;
  return listDirItems(dir, subpath || "").map((e) => ({
    id: e.id,
    title: e.title,
    subtitle: e.subtitle,
  }));
}

function findNamedDir(root: string, name: string): string | null {
  const lower = name.toLowerCase();
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    if (depth > 6) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name.toLowerCase() === lower) return path.join(dir, ent.name);
      if (depth < 6) queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
    }
  }
  return null;
}

function findMediaHintDir(root: string, hints: string[]): string | null {
  for (const hint of hints) {
    const hit = findNamedDir(root, hint);
    if (hit) return hit;
  }
  return null;
}

// ——— WhatsApp ———

function listWhatsAppChats(app: AppDefinition, ctx: AppContext): PhoneListItem[] {
  const dbPath = resolveAppDb(app, ctx);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    if (tableExists(db, "ZWACHATSESSION")) {
      const rows = db
        .prepare(
          `SELECT Z_PK AS id, ZPARTNERNAME AS name, ZLASTMESSAGEDATE AS date
           FROM ZWACHATSESSION ORDER BY ZLASTMESSAGEDATE DESC LIMIT 500`,
        )
        .all() as Array<{ id: number; name: string | null; date: number | null }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.id}`,
        title: r.name || `Chat ${r.id}`,
        dateMs: r.date != null ? iosCocoaToMs(r.date) : null,
      }));
    }
    // Modern Android: chat + jid
    if (tableExists(db, "chat") && tableExists(db, "jid")) {
      const hasSubject = columnExists(db, "chat", "subject");
      const hasTs = columnExists(db, "chat", "sort_timestamp");
      const sql = `
        SELECT c._id AS id,
               ${hasSubject ? "c.subject" : "NULL"} AS subject,
               j.raw_string AS jid,
               ${hasTs ? "c.sort_timestamp" : "NULL"} AS ts
        FROM chat c
        LEFT JOIN jid j ON j._id = c.jid_row_id
        ORDER BY ${hasTs ? "c.sort_timestamp DESC" : "c._id DESC"}
        LIMIT 500`;
      const rows = db.prepare(sql).all() as Array<{
        id: number;
        subject: string | null;
        jid: string | null;
        ts: number | null;
      }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.id}`,
        title: r.subject || r.jid || `Chat ${r.id}`,
        dateMs: r.ts != null ? Number(r.ts) : null,
      }));
    }
    // Legacy messages.key_remote_jid
    if (tableExists(db, "messages") && columnExists(db, "messages", "key_remote_jid")) {
      const rows = db
        .prepare(
          `SELECT key_remote_jid AS jid, MAX(timestamp) AS ts
           FROM messages GROUP BY key_remote_jid ORDER BY ts DESC LIMIT 500`,
        )
        .all() as Array<{ jid: string; ts: number | null }>;
      return rows.map((r) => ({
        id: `${app.ns}:${encodeURIComponent(r.jid)}`,
        title: r.jid,
        dateMs: r.ts != null ? Number(r.ts) : null,
      }));
    }
    if (tableExists(db, "chat")) {
      const rows = db
        .prepare(`SELECT _id AS id, subject AS subject FROM chat LIMIT 500`)
        .all() as Array<{ id: number; subject: string | null }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.id}`,
        title: r.subject || `Chat ${r.id}`,
      }));
    }
  } catch (err) {
    console.warn("[appMessaging] WhatsApp chats:", err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return [];
}

function listWhatsAppMessages(
  app: AppDefinition,
  rawChatId: string,
  ctx: AppContext,
): PhoneChatMessagesResult {
  const empty: PhoneChatMessagesResult = {
    messages: [],
    hasMore: false,
    hasMoreAfter: false,
    items: [],
  };
  const dbPath = resolveAppDb(app, ctx);
  if (!dbPath) return empty;
  const db = openReadonly(dbPath);
  if (!db) return empty;
  const limit = ctx.limit ?? PAGE;
  try {
    // iOS
    if (tableExists(db, "ZWAMESSAGE")) {
      const chatPk = Number(rawChatId);
      const rows = db
        .prepare(
          `SELECT Z_PK AS id, ZTEXT AS text, ZMESSAGEDATE AS date, ZISFROMME AS from_me,
                  ZMESSAGETYPE AS mtype
           FROM ZWAMESSAGE
           WHERE ZCHATSESSION = ?
           ORDER BY ZMESSAGEDATE ASC`,
        )
        .all(chatPk) as Array<{
        id: number;
        text: string | null;
        date: number | null;
        from_me: number | null;
        mtype: number | null;
      }>;
      let mediaByMsg = new Map<number, PhoneMessageAttachment[]>();
      if (tableExists(db, "ZWAMEDIAITEM")) {
        mediaByMsg = loadIosWaMedia(db, ctx);
      }
      const all = rows.map((r) => ({
        id: `${app.ns}:msg:${r.id}`,
        text: r.text,
        dateMs: r.date != null ? iosCocoaToMs(r.date) : null,
        isFromMe: !!r.from_me,
        service: "WhatsApp",
        attachments: mediaByMsg.get(r.id) || [],
      }));
      return pageMessages(all, ctx, limit);
    }

    // Modern Android message table
    if (tableExists(db, "message") && columnExists(db, "message", "chat_row_id")) {
      const chatRowId = Number(rawChatId);
      if (!Number.isFinite(chatRowId)) return empty;
      const hasText = columnExists(db, "message", "text_data");
      const rows = db
        .prepare(
          `SELECT _id AS id,
                  ${hasText ? "text_data" : "NULL"} AS text,
                  timestamp AS ts,
                  from_me AS from_me,
                  message_type AS mtype
           FROM message
           WHERE chat_row_id = ?
           ORDER BY timestamp ASC, _id ASC`,
        )
        .all(chatRowId) as Array<{
        id: number;
        text: string | null;
        ts: number | null;
        from_me: number | null;
        mtype: number | null;
      }>;
      const media = loadAndroidWaMedia(db, rows.map((r) => r.id), ctx);
      const all: PhoneMessage[] = rows.map((r) => ({
        id: `${app.ns}:msg:${r.id}`,
        text: r.text,
        dateMs: r.ts != null ? Number(r.ts) : null,
        isFromMe: !!r.from_me,
        service: "WhatsApp",
        attachments: media.get(r.id) || [],
      }));
      return pageMessages(all, ctx, limit);
    }

    // Legacy messages by jid
    if (tableExists(db, "messages") && columnExists(db, "messages", "key_remote_jid")) {
      const jid = decodeURIComponent(rawChatId);
      const rows = db
        .prepare(
          `SELECT _id AS id, data AS text, timestamp AS ts, key_from_me AS from_me,
                  media_mime_type AS mime, media_name AS media_name, media_wa_type AS wa_type
           FROM messages WHERE key_remote_jid = ?
           ORDER BY timestamp ASC, _id ASC`,
        )
        .all(jid) as Array<{
        id: number;
        text: string | null;
        ts: number | null;
        from_me: number | null;
        mime: string | null;
        media_name: string | null;
        wa_type: string | null;
      }>;
      const all: PhoneMessage[] = rows.map((r) => {
        const attachments: PhoneMessageAttachment[] = [];
        if (r.media_name || (r.wa_type && r.wa_type !== "0")) {
          attachments.push({
            id: `${app.ns}:att:${r.id}`,
            fileName: r.media_name || undefined,
            mimeType: r.mime,
            kind: mimeKind(r.mime),
            fileId: matchCatalogFile(ctx.catalogDb, r.media_name),
          });
        }
        return {
          id: `${app.ns}:msg:${r.id}`,
          text: r.text,
          dateMs: r.ts != null ? Number(r.ts) : null,
          isFromMe: !!r.from_me,
          service: "WhatsApp",
          attachments,
        };
      });
      return pageMessages(all, ctx, limit);
    }
  } catch (err) {
    console.warn("[appMessaging] WhatsApp messages:", err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return empty;
}

function loadIosWaMedia(
  db: ReturnType<typeof openReadonly> & object,
  ctx: AppContext,
): Map<number, PhoneMessageAttachment[]> {
  const map = new Map<number, PhoneMessageAttachment[]>();
  if (!db) return map;
  try {
    const hasMsg = columnExists(db, "ZWAMEDIAITEM", "ZMESSAGE");
    if (!hasMsg) return map;
    const rows = db
      .prepare(
        `SELECT Z_PK AS id, ZMESSAGE AS mid, ZMEDIALOCALPATH AS local_path,
                ZTITLE AS title, ZVCARDNAME AS vname
         FROM ZWAMEDIAITEM WHERE ZMESSAGE IS NOT NULL`,
      )
      .all() as Array<{
      id: number;
      mid: number;
      local_path: string | null;
      title: string | null;
      vname: string | null;
    }>;
    for (const r of rows) {
      const fileName = r.local_path ? path.basename(r.local_path) : r.title || r.vname || undefined;
      const att: PhoneMessageAttachment = {
        id: `wa:att:${r.id}`,
        fileName,
        kind: fileName ? mimeKind(null, fileName) : "other",
        fileId: matchCatalogFile(ctx.catalogDb, fileName, r.local_path),
      };
      const list = map.get(r.mid) || [];
      list.push(att);
      map.set(r.mid, list);
    }
  } catch {
    /* ignore */
  }
  return map;
}

function loadAndroidWaMedia(
  db: NonNullable<ReturnType<typeof openReadonly>>,
  messageIds: number[],
  ctx: AppContext,
): Map<number, PhoneMessageAttachment[]> {
  const map = new Map<number, PhoneMessageAttachment[]>();
  if (!messageIds.length) return map;
  if (!tableExists(db, "message_media")) return map;
  try {
    const placeholders = messageIds.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT message_row_id AS mid, file_path AS file_path, mime_type AS mime,
                media_name AS media_name
         FROM message_media WHERE message_row_id IN (${placeholders})`,
      )
      .all(...messageIds) as Array<{
      mid: number;
      file_path: string | null;
      mime: string | null;
      media_name: string | null;
    }>;
    for (const r of rows) {
      const fileName = r.media_name || (r.file_path ? path.basename(r.file_path) : undefined);
      const att: PhoneMessageAttachment = {
        id: `wa:att:${r.mid}:${fileName || "m"}`,
        fileName,
        mimeType: r.mime,
        kind: mimeKind(r.mime, fileName),
        fileId: matchCatalogFile(ctx.catalogDb, fileName, r.file_path),
      };
      const list = map.get(r.mid) || [];
      list.push(att);
      map.set(r.mid, list);
    }
  } catch {
    /* ignore */
  }
  return map;
}

// ——— Telegram ———

function listTelegramChats(app: AppDefinition, ctx: AppContext): PhoneListItem[] {
  const dbPath = resolveAppDb(app, ctx) || findUnder(ctx.mediaRoot, ["cache4.db"]);
  if (!dbPath) {
    // iOS: often no simple sqlite — still return empty with detect already done
    return [];
  }
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    // Telegram Android cache4.db uses dialogs / users / chats / messages_v2 etc.
    if (tableExists(db, "dialogs")) {
      const rows = db
        .prepare(`SELECT did AS did, date AS date FROM dialogs ORDER BY date DESC LIMIT 500`)
        .all() as Array<{ did: number | string; date: number | null }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.did}`,
        title: `Dialog ${r.did}`,
        dateMs: r.date != null ? Number(r.date) * 1000 : null,
      }));
    }
    if (tableExists(db, "chats")) {
      const rows = db.prepare(`SELECT uid AS id, name AS name FROM chats LIMIT 500`).all() as Array<{
        id: number;
        name: string | null;
      }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.id}`,
        title: r.name || `Chat ${r.id}`,
      }));
    }
  } catch (err) {
    console.warn("[appMessaging] Telegram chats:", err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return [];
}

function listTelegramMessages(
  app: AppDefinition,
  rawChatId: string,
  ctx: AppContext,
): PhoneChatMessagesResult {
  const empty: PhoneChatMessagesResult = {
    messages: [],
    hasMore: false,
    hasMoreAfter: false,
    items: [],
  };
  const dbPath = resolveAppDb(app, ctx) || findUnder(ctx.mediaRoot, ["cache4.db"]);
  if (!dbPath) return empty;
  const db = openReadonly(dbPath);
  if (!db) return empty;
  try {
    const did = rawChatId;
    // messages_v2 or messages with uid
    if (tableExists(db, "messages_v2")) {
      const rows = db
        .prepare(
          `SELECT mid AS id, uid AS uid, date AS date, data AS data, out AS out_flag
           FROM messages_v2 WHERE uid = ? ORDER BY date ASC LIMIT 5000`,
        )
        .all(Number(did) || did) as Array<{
        id: number;
        uid: number;
        date: number | null;
        data: Buffer | null;
        out_flag: number | null;
      }>;
      const all: PhoneMessage[] = rows.map((r) => ({
        id: `${app.ns}:msg:${r.id}`,
        text: extractTelegramText(r.data),
        dateMs: r.date != null ? Number(r.date) * 1000 : null,
        isFromMe: !!r.out_flag,
        service: "Telegram",
        attachments: [],
      }));
      return pageMessages(all, ctx, ctx.limit ?? PAGE);
    }
    if (tableExists(db, "messages")) {
      const rows = db
        .prepare(
          `SELECT mid AS id, uid AS uid, date AS date, data AS data, out AS out_flag
           FROM messages WHERE uid = ? ORDER BY date ASC LIMIT 5000`,
        )
        .all(Number(did) || did) as Array<{
        id: number;
        date: number | null;
        data: Buffer | null;
        out_flag: number | null;
      }>;
      const all: PhoneMessage[] = rows.map((r) => ({
        id: `${app.ns}:msg:${r.id}`,
        text: extractTelegramText(r.data),
        dateMs: r.date != null ? Number(r.date) * 1000 : null,
        isFromMe: !!r.out_flag,
        service: "Telegram",
        attachments: [],
      }));
      return pageMessages(all, ctx, ctx.limit ?? PAGE);
    }
  } catch (err) {
    console.warn("[appMessaging] Telegram messages:", err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return empty;
}

function extractTelegramText(data: Buffer | Uint8Array | null): string | null {
  if (!data) return null;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  // Best-effort: pull printable UTF-8 runs
  const s = buf.toString("utf8");
  const m = s.match(/[\x20-\x7E\u00A0-\uFFFF]{3,}/g);
  if (!m) return null;
  return m.sort((a, b) => b.length - a.length)[0] || null;
}

// ——— Skype ———

function listSkypeChats(app: AppDefinition, ctx: AppContext): PhoneListItem[] {
  const dbPath = resolveAppDb(app, ctx);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    if (tableExists(db, "Conversations")) {
      const rows = db
        .prepare(
          `SELECT id AS id, displayname AS name, last_activity_timestamp AS ts
           FROM Conversations ORDER BY last_activity_timestamp DESC LIMIT 500`,
        )
        .all() as Array<{ id: number | string; name: string | null; ts: number | null }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.id}`,
        title: r.name || `Chat ${r.id}`,
        dateMs: r.ts != null ? Number(r.ts) * 1000 : null,
      }));
    }
    if (tableExists(db, "conversations")) {
      const rows = db
        .prepare(`SELECT id AS id, display_name AS name FROM conversations LIMIT 500`)
        .all() as Array<{ id: number | string; name: string | null }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.id}`,
        title: r.name || `Chat ${r.id}`,
      }));
    }
    if (tableExists(db, "Chats")) {
      const rows = db
        .prepare(`SELECT id AS id, name AS name FROM Chats LIMIT 500`)
        .all() as Array<{ id: number; name: string | null }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.id}`,
        title: r.name || `Chat ${r.id}`,
      }));
    }
  } catch (err) {
    console.warn("[appMessaging] Skype chats:", err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return [];
}

function listSkypeMessages(
  app: AppDefinition,
  rawChatId: string,
  ctx: AppContext,
): PhoneChatMessagesResult {
  const empty: PhoneChatMessagesResult = {
    messages: [],
    hasMore: false,
    hasMoreAfter: false,
    items: [],
  };
  const dbPath = resolveAppDb(app, ctx);
  if (!dbPath) return empty;
  const db = openReadonly(dbPath);
  if (!db) return empty;
  try {
    if (tableExists(db, "Messages")) {
      const rows = db
        .prepare(
          `SELECT id AS id, body_xml AS body, timestamp AS ts, author AS author
           FROM Messages WHERE convo_id = ? ORDER BY timestamp ASC LIMIT 5000`,
        )
        .all(rawChatId) as Array<{
        id: number;
        body: string | null;
        ts: number | null;
        author: string | null;
      }>;
      const all: PhoneMessage[] = rows.map((r) => ({
        id: `${app.ns}:msg:${r.id}`,
        text: stripXml(r.body),
        dateMs: r.ts != null ? Number(r.ts) * 1000 : null,
        isFromMe: false,
        handle: r.author,
        service: "Skype",
        attachments: [],
      }));
      return pageMessages(all, ctx, ctx.limit ?? PAGE);
    }
    if (tableExists(db, "messages")) {
      const rows = db
        .prepare(
          `SELECT id AS id, content AS body, time AS ts, is_sender AS from_me
           FROM messages WHERE conversation_id = ? ORDER BY time ASC LIMIT 5000`,
        )
        .all(rawChatId) as Array<{
        id: number;
        body: string | null;
        ts: number | null;
        from_me: number | null;
      }>;
      const all: PhoneMessage[] = rows.map((r) => ({
        id: `${app.ns}:msg:${r.id}`,
        text: r.body,
        dateMs: r.ts != null ? Number(r.ts) : null,
        isFromMe: !!r.from_me,
        service: "Skype",
        attachments: [],
      }));
      return pageMessages(all, ctx, ctx.limit ?? PAGE);
    }
  } catch (err) {
    console.warn("[appMessaging] Skype messages:", err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return empty;
}

// ——— Signal ———

function listSignalChats(app: AppDefinition, ctx: AppContext): PhoneListItem[] {
  const dbPath = resolveAppDb(app, ctx);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    // Unencrypted or already-decrypted Signal DB
    if (tableExists(db, "thread") || tableExists(db, "recipient")) {
      const threadTable = tableExists(db, "thread") ? "thread" : null;
      if (threadTable) {
        const rows = db
          .prepare(`SELECT _id AS id, snippet AS snippet FROM thread ORDER BY _id DESC LIMIT 500`)
          .all() as Array<{ id: number; snippet: string | null }>;
        return rows.map((r) => ({
          id: `${app.ns}:${r.id}`,
          title: r.snippet || `Thread ${r.id}`,
        }));
      }
    }
    if (tableExists(db, "conversations")) {
      // iOS GRDB style
      const rows = db
        .prepare(`SELECT id AS id, uniqueId AS uid FROM conversations LIMIT 500`)
        .all() as Array<{ id: number; uid: string | null }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.uid || r.id}`,
        title: r.uid || `Conversation ${r.id}`,
      }));
    }
  } catch (err) {
    console.warn("[appMessaging] Signal chats (may be SQLCipher):", err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return [];
}

function listSignalMessages(
  app: AppDefinition,
  rawChatId: string,
  ctx: AppContext,
): PhoneChatMessagesResult {
  const empty: PhoneChatMessagesResult = {
    messages: [],
    hasMore: false,
    hasMoreAfter: false,
    items: [],
  };
  const dbPath = resolveAppDb(app, ctx);
  if (!dbPath) return empty;
  const db = openReadonly(dbPath);
  if (!db) return empty;
  try {
    if (tableExists(db, "message") && columnExists(db, "message", "thread_id")) {
      const rows = db
        .prepare(
          `SELECT _id AS id, body AS text, date_sent AS ts, type AS type
           FROM message WHERE thread_id = ? ORDER BY date_sent ASC LIMIT 5000`,
        )
        .all(Number(rawChatId) || rawChatId) as Array<{
        id: number;
        text: string | null;
        ts: number | null;
        type: number | null;
      }>;
      const all: PhoneMessage[] = rows.map((r) => ({
        id: `${app.ns}:msg:${r.id}`,
        text: r.text,
        dateMs: r.ts != null ? Number(r.ts) : null,
        isFromMe: r.type != null ? (r.type & 0x1f) === 23 || (r.type & 0x1f) === 1 : false,
        service: "Signal",
        attachments: [],
      }));
      return pageMessages(all, ctx, ctx.limit ?? PAGE);
    }
    if (tableExists(db, "sms")) {
      const rows = db
        .prepare(
          `SELECT _id AS id, body AS text, date AS ts, type AS type, thread_id AS tid
           FROM sms WHERE thread_id = ? ORDER BY date ASC LIMIT 5000`,
        )
        .all(Number(rawChatId) || rawChatId) as Array<{
        id: number;
        text: string | null;
        ts: number | null;
        type: number | null;
      }>;
      const all: PhoneMessage[] = rows.map((r) => ({
        id: `${app.ns}:msg:${r.id}`,
        text: r.text,
        dateMs: r.ts != null ? Number(r.ts) : null,
        isFromMe: r.type === 1 || r.type === 23,
        service: "Signal",
        attachments: [],
      }));
      return pageMessages(all, ctx, ctx.limit ?? PAGE);
    }
  } catch (err) {
    console.warn("[appMessaging] Signal messages:", err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return empty;
}

// ——— Generic SQLite messengers (Messenger, Instagram, Viber, …) ———

function listGenericSqliteChats(app: AppDefinition, ctx: AppContext): PhoneListItem[] {
  const dbPath = resolveAppDb(app, ctx);
  if (!dbPath) return [];
  const db = openReadonly(dbPath);
  if (!db) return [];
  try {
    const candidates = [
      { table: "threads", id: "thread_key", title: "thread_name" },
      { table: "threads", id: "_id", title: "name" },
      { table: "conversations", id: "_id", title: "name" },
      { table: "chat", id: "_id", title: "subject" },
      { table: "chats", id: "_id", title: "name" },
      { table: "dialog", id: "_id", title: "name" },
    ];
    for (const c of candidates) {
      if (!tableExists(db, c.table)) continue;
      const cols = new Set(
        (db.prepare(`PRAGMA table_info(${c.table})`).all() as Array<{ name: string }>).map(
          (r) => r.name,
        ),
      );
      const idCol = cols.has(c.id) ? c.id : cols.has("_id") ? "_id" : cols.has("id") ? "id" : null;
      if (!idCol) continue;
      const titleCol = cols.has(c.title)
        ? c.title
        : cols.has("name")
          ? "name"
          : cols.has("title")
            ? "title"
            : null;
      const sql = `SELECT ${idCol} AS id, ${titleCol ? `${titleCol} AS title` : "NULL AS title"} FROM ${c.table} LIMIT 500`;
      const rows = db.prepare(sql).all() as Array<{ id: number | string; title: string | null }>;
      return rows.map((r) => ({
        id: `${app.ns}:${r.id}`,
        title: r.title || `${app.title} ${r.id}`,
      }));
    }
  } catch (err) {
    console.warn(`[appMessaging] ${app.id} chats:`, err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return [];
}

function listGenericSqliteMessages(
  app: AppDefinition,
  rawChatId: string,
  ctx: AppContext,
): PhoneChatMessagesResult {
  const empty: PhoneChatMessagesResult = {
    messages: [],
    hasMore: false,
    hasMoreAfter: false,
    items: [],
  };
  const dbPath = resolveAppDb(app, ctx);
  if (!dbPath) return empty;
  const db = openReadonly(dbPath);
  if (!db) return empty;
  try {
    const msgTables = ["messages", "message", "msgs"];
    for (const table of msgTables) {
      if (!tableExists(db, table)) continue;
      const cols = new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
          (r) => r.name,
        ),
      );
      const threadCol = ["thread_id", "thread_key", "conversation_id", "chat_id", "convo_id"].find(
        (c) => cols.has(c),
      );
      const textCol = ["text", "body", "snippet", "message", "content"].find((c) => cols.has(c));
      const idCol = cols.has("_id") ? "_id" : cols.has("id") ? "id" : null;
      const tsCol = ["timestamp_ms", "timestamp", "date", "time", "sent_timestamp"].find((c) =>
        cols.has(c),
      );
      const fromCol = ["is_from_me", "from_me", "outgoing", "is_sender"].find((c) => cols.has(c));
      if (!threadCol || !idCol) continue;
      const sql = `SELECT ${idCol} AS id,
        ${textCol ? `${textCol} AS text` : "NULL AS text"},
        ${tsCol ? `${tsCol} AS ts` : "NULL AS ts"},
        ${fromCol ? `${fromCol} AS from_me` : "0 AS from_me"}
        FROM ${table} WHERE ${threadCol} = ? ORDER BY ${tsCol || idCol} ASC LIMIT 5000`;
      const rows = db.prepare(sql).all(rawChatId) as Array<{
        id: number | string;
        text: string | null;
        ts: number | null;
        from_me: number | null;
      }>;
      const all: PhoneMessage[] = rows.map((r) => ({
        id: `${app.ns}:msg:${r.id}`,
        text: r.text,
        dateMs: normalizeTs(r.ts),
        isFromMe: !!r.from_me,
        service: app.title,
        attachments: [],
      }));
      return pageMessages(all, ctx, ctx.limit ?? PAGE);
    }
  } catch (err) {
    console.warn(`[appMessaging] ${app.id} messages:`, err instanceof Error ? err.message : err);
  } finally {
    db.close();
  }
  return empty;
}

// ——— Hangouts Takeout ———

function findHangoutsJson(root: string): string | null {
  return (
    findUnder(root, ["Hangouts.json", "Hangouts.json"], 8) ||
    findUnderMatching(root, /hangouts.*\.json$/i, 8) ||
    findUnderMatching(root, /MyActivity\.json$/i, 6)
  );
}

function listHangoutsChats(ctx: AppContext): PhoneListItem[] {
  const file = findHangoutsJson(ctx.backupRoot) || findHangoutsJson(ctx.mediaRoot);
  if (!file) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
      conversations?: Array<{
        conversation?: { conversation_id?: { id?: string }; name?: string };
        conversation_id?: { id?: string };
      }>;
    };
    const convos = raw.conversations || [];
    return convos.slice(0, 500).map((c, i) => {
      const id =
        c.conversation?.conversation_id?.id ||
        c.conversation_id?.id ||
        String(i);
      const title = c.conversation?.name || `Hangouts ${id}`;
      return { id: `hangouts:${id}`, title };
    });
  } catch {
    return [];
  }
}

function listHangoutsMessages(rawChatId: string, ctx: AppContext): PhoneChatMessagesResult {
  const empty: PhoneChatMessagesResult = {
    messages: [],
    hasMore: false,
    hasMoreAfter: false,
    items: [],
  };
  const file = findHangoutsJson(ctx.backupRoot) || findHangoutsJson(ctx.mediaRoot);
  if (!file) return empty;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
      conversations?: Array<{
        conversation?: { conversation_id?: { id?: string } };
        conversation_id?: { id?: string };
        events?: Array<{
          event_id?: string;
          timestamp?: string;
          chat_message?: {
            message_content?: { segment?: Array<{ text?: string }> };
          };
          sender_id?: { gaia_id?: string };
        }>;
      }>;
    };
    const convo = (raw.conversations || []).find((c) => {
      const id = c.conversation?.conversation_id?.id || c.conversation_id?.id;
      return id === rawChatId;
    });
    if (!convo?.events) return empty;
    const all: PhoneMessage[] = convo.events.map((e, i) => {
      const text =
        e.chat_message?.message_content?.segment?.map((s) => s.text || "").join("") || null;
      const ts = e.timestamp ? Math.trunc(Number(e.timestamp) / 1000) : null;
      return {
        id: `hangouts:msg:${e.event_id || i}`,
        text,
        dateMs: ts,
        isFromMe: false,
        service: "Hangouts",
        attachments: [],
      };
    });
    return pageMessages(all, ctx, ctx.limit ?? PAGE);
  } catch {
    return empty;
  }
}

// ——— helpers ———

function pageMessages(
  all: PhoneMessage[],
  ctx: AppContext,
  limit: number,
): PhoneChatMessagesResult {
  let start = 0;
  let end = all.length;
  if (ctx.aroundId) {
    const idx = all.findIndex((m) => m.id === ctx.aroundId);
    if (idx >= 0) {
      start = Math.max(0, idx - Math.floor(limit / 2));
      end = Math.min(all.length, start + limit);
    } else {
      start = Math.max(0, all.length - limit);
    }
  } else if (ctx.beforeId) {
    const idx = all.findIndex((m) => m.id === ctx.beforeId);
    end = idx >= 0 ? idx : all.length;
    start = Math.max(0, end - limit);
  } else if (ctx.afterId) {
    const idx = all.findIndex((m) => m.id === ctx.afterId);
    start = idx >= 0 ? idx + 1 : 0;
    end = Math.min(all.length, start + limit);
  } else {
    start = Math.max(0, all.length - limit);
  }
  const messages = all.slice(start, end);
  return {
    messages,
    hasMore: start > 0,
    hasMoreAfter: end < all.length,
    items: messages.map((m) => ({
      id: m.id,
      title: m.text || "(media)",
      dateMs: m.dateMs,
    })),
  };
}

function matchCatalogFile(
  catalogDb: CatalogDb | undefined,
  fileName?: string | null,
  fullPath?: string | null,
): string | null {
  if (!catalogDb) return null;
  try {
    if (fullPath) {
      const norm = fullPath.replace(/\\/g, "/").toLowerCase();
      const row = catalogDb
        .prepare(
          `SELECT id FROM file WHERE backup_source = 'messages'
           AND (lower(replace(COALESCE(origin_path,''), '\\', '/')) = ?
                OR lower(replace(COALESCE(relative_path,''), '\\', '/')) LIKE ?)
           LIMIT 1`,
        )
        .get(norm, `%${norm.split("/").pop()}`) as { id: string } | undefined;
      if (row) return row.id;
    }
    if (fileName) {
      const row = catalogDb
        .prepare(
          `SELECT id FROM file WHERE backup_source = 'messages' AND lower(name) = lower(?) LIMIT 1`,
        )
        .get(path.basename(fileName)) as { id: string } | undefined;
      if (row) return row.id;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function mimeKind(
  mime?: string | null,
  fileName?: string | null,
): "image" | "video" | "audio" | "other" {
  const m = (mime || "").toLowerCase();
  const f = (fileName || "").toLowerCase();
  if (m.startsWith("image/") || /\.(jpe?g|png|gif|webp|heic|bmp)$/.test(f)) return "image";
  if (m.startsWith("video/") || /\.(mp4|mov|mkv|webm|3gp|avi)$/.test(f)) return "video";
  if (m.startsWith("audio/") || /\.(mp3|m4a|aac|ogg|wav|opus)$/.test(f)) return "audio";
  return "other";
}

function iosCocoaToMs(value: number): number {
  // Cocoa epoch seconds or AbsoluteTime
  if (value > 1e12) return Math.trunc(value / 1e6 + 978307200000);
  if (value > 1e9) return Math.trunc(value);
  return Math.trunc(value * 1000 + 978307200000);
}

function normalizeTs(ts: number | null | undefined): number | null {
  if (ts == null) return null;
  const n = Number(ts);
  if (!Number.isFinite(n)) return null;
  if (n > 1e14) return Math.trunc(n / 1000); // us
  if (n > 1e12) return Math.trunc(n); // ms
  if (n > 1e9) return Math.trunc(n * 1000); // s
  return Math.trunc(n);
}

function stripXml(body: string | null | undefined): string | null {
  if (!body) return null;
  return body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || null;
}

/** All media path hints for classify. */
export function allAppMediaPathHints(): string[] {
  const hints = new Set<string>();
  for (const app of APP_REGISTRY) {
    for (const h of app.mediaPathHints) hints.add(h.toLowerCase());
    for (const p of app.packages) hints.add(p.toLowerCase());
  }
  for (const extra of [
    "whatsapp/media",
    "shareit",
    "xender",
    "sendanywhere",
    "bluetooth",
    "nearbyshare",
    "localsend",
    "secure folder",
    "parallel",
  ]) {
    hints.add(extra);
  }
  return [...hints];
}

export function pathIsAppMessagingMedia(relativePath: string): boolean {
  const p = relativePath.replace(/\\/g, "/").toLowerCase();
  if (pathLooksLikeMedia(p) === false && !/\.(jpe?g|png|gif|webp|heic|mp4|mov|m4a|mp3|pdf)$/i.test(p)) {
    // still check path membership for known dirs even if extension odd
  }
  for (const hint of allAppMediaPathHints()) {
    if (p.includes(hint)) return true;
  }
  return /\/(mms|sms|bugle|attachments)\//.test(p);
}
