import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  apiError,
  newId,
  parseClientKind,
  type AuthProviderId,
  type HealthResponse,
  type RestrictionLevel,
  type SseEvent,
} from "@mediamaster/shared";

import {
  defaultProfileSettings,
  getLocalDefaultProfileId,
  getSetting,
  setSetting,
  type DeploymentDb,
} from "./db/deployment.js";
import {
  completeAuth,
  consumeAuthBridge,
  issueAuthBridge,
  listProviders,
  peekReturnOrigin,
  safeReturnOrigin,
  startAuth,
  updateProvider,
  upsertAccountFromIdentity,
} from "./oauth.js";
import {
  createAnonymousSession,
  destroySession,
  getSession,
  isSessionExpired,
  profileSummary,
  toSessionResponse,
  touchSession,
} from "./session.js";
import type { SseHub } from "./sse.js";
import type { Supervisor } from "./supervisor.js";
import type { WorkerClient } from "./workers.js";
import { handleLibraryRoutes } from "./libraryRoutes.js";
import { handleAssistantChat, handleAssistantConfirm } from "./assistantRoute.js";
import { resolveEnhanceOrSwapPayload } from "./generateMediaResolve.js";
import { storeSecret, deleteSecret, readSecret } from "./secrets.js";
import {
  addKnownPassword,
  knownPasswordSeeds,
  listKnownPasswords,
  removeKnownPassword,
} from "./knownPasswords.js";
import { exportCatalogBackup, restoreCatalogBackup, CatalogBackupError } from "./catalogBackup.js";
import {
  buildDiagnosticsBundlePayload,
  collectRecentTaskErrors,
  writeDiagnosticsBundle,
} from "./diagnosticsBundle.js";
import {
  scrubProfileSettingsForClient,
  WRITE_ONLY_API_KEYS,
} from "./settingsScrub.js";
import { saveGeneratedPreview } from "./generateSave.js";
import {
  isAnalyzeSettingKey,
  loadAnalyzeSettings,
  patchAnalyzeSettings,
  stripAnalyzeSettings,
} from "./analyzeSettings.js";

const clientDist = resolveClientDist();

function resolveClientDist(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../client/dist"),
    path.resolve(here, "../../../client/dist"),
  ];
  return candidates.find((p) => fs.existsSync(path.join(p, "index.html"))) ?? candidates[0];
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Kind, X-Shared-Secret",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "Access-Control-Expose-Headers": "X-Session-Id",
  });
  res.end(data);
}

function cors(res: http.ServerResponse): void {
  res.writeHead(204, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Kind, X-Shared-Secret",
    "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
  });
  res.end();
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function cookieSessionId(req: http.IncomingMessage): string | null {
  const raw = req.headers.cookie || "";
  const m = /(?:^|;\s*)mm_session=([^;]+)/.exec(raw);
  return m ? decodeURIComponent(m[1]) : null;
}

function setSessionCookie(res: http.ServerResponse, sessionId: string): void {
  res.setHeader(
    "Set-Cookie",
    `mm_session=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax`,
  );
}

function stringOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function loadProfileSettings(db: DeploymentDb, profileId: string): Record<string, unknown> {
  const row = db.prepare(`SELECT json FROM profile_setting WHERE profile_id = ?`).get(profileId) as
    | { json: string }
    | undefined;
  return {
    ...defaultProfileSettings(),
    ...(row ? (JSON.parse(row.json) as Record<string, unknown>) : {}),
    // Analyze / face / NSFW / caption config is deployment-global.
    ...loadAnalyzeSettings(db),
  };
}

function applyAnalyzeWriteOnlySecrets(
  db: DeploymentDb,
  dataDir: string,
  merged: Record<string, unknown>,
  body: Record<string, unknown>,
): void {
  for (const [plainKey, ptrKey] of Object.entries(WRITE_ONLY_API_KEYS)) {
    if (!isAnalyzeSettingKey(ptrKey)) continue;
    delete merged[plainKey];
    delete merged[`${plainKey}Set`];
    const raw = body[plainKey];
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    if (!value) continue;
    const prev = typeof merged[ptrKey] === "string" ? (merged[ptrKey] as string) : null;
    if (prev) deleteSecret(db, prev);
    merged[ptrKey] = storeSecret(db, dataDir, value);
  }
}

/** Parse Settings "key=nodeId" lines into a Comfy node mapping object. */
function parseComfyNodeMapping(raw: unknown): Record<string, string> | undefined {
  if (!raw) return undefined;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) out[k] = v.trim();
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return Object.keys(out).length ? out : undefined;
}

function applyWriteOnlySecrets(
  db: DeploymentDb,
  dataDir: string,
  merged: Record<string, unknown>,
  body: Record<string, unknown>,
): void {
  for (const [plainKey, ptrKey] of Object.entries(WRITE_ONLY_API_KEYS)) {
    delete merged[plainKey];
    delete merged[`${plainKey}Set`];
    const raw = body[plainKey];
    if (typeof raw !== "string") continue;
    const value = raw.trim();
    if (!value) continue;
    const prev = typeof merged[ptrKey] === "string" ? (merged[ptrKey] as string) : null;
    if (prev) deleteSecret(db, prev);
    merged[ptrKey] = storeSecret(db, dataDir, value);
  }
}

export type GatewayDeps = {
  db: DeploymentDb;
  dataDir: string;
  supervisor: Supervisor;
  workers: WorkerClient;
  sse: SseHub;
  publicBase: string;
};

export function createGatewayServer(deps: GatewayDeps): http.Server {
  const { db, dataDir, supervisor, workers, sse, publicBase } = deps;

  async function requireSession(req: http.IncomingMessage, res: http.ServerResponse) {
    const authRequired = getSetting(db, "auth_required") === "true";
    const clientKind = parseClientKind(
      (req.headers["x-client-kind"] as string) || "browser",
    );
    let sid = cookieSessionId(req) || (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    let session = sid ? getSession(db, sid) : null;

    // Shared secret → automation profile (Assumption Q9)
    const sharedHeader = req.headers["x-shared-secret"] as string | undefined;
    if (sharedHeader) {
      const ptr = getSetting(db, "shared_secret_ptr");
      const expected = readSecret(db, dataDir, ptr || null);
      if (expected && sharedHeader === expected) {
        const profileId = getSetting(db, "automation_profile_id") || getLocalDefaultProfileId(db);
        return {
          session: {
            id: "automation",
            account_id: null,
            active_profile_id: profileId,
            created_at: Date.now(),
            last_seen: Date.now(),
            absolute_expiry: null,
            client_kind: clientKind,
          },
          automation: true as const,
        };
      }
    }

    if (!session || isSessionExpired(db, session)) {
      if (session) destroySession(db, session.id);
      if (authRequired) {
        send(res, 401, apiError("auth_required", "Sign-in is required"));
        return null;
      }
      session = createAnonymousSession(db, clientKind);
      setSessionCookie(res, session.id);
    } else {
      touchSession(db, session.id);
    }
    return { session, automation: false as const };
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        cors(res);
        return;
      }

      const url = new URL(req.url || "/", publicBase);
      const { pathname } = url;

      // Internal worker events
      if (req.method === "POST" && pathname === "/internal/events") {
        if (req.headers["x-internal-token"] !== supervisor.state.token) {
          send(res, 401, apiError("forbidden", "bad token"));
          return;
        }
        const event = (await readJson(req)) as SseEvent | {
          type: "task.progress" | "task.finished";
          task: SseEvent extends never ? never : import("@mediamaster/shared").TaskProgress;
        };
        if (event.type === "task.progress" || event.type === "task.finished") {
          sse.broadcastTask(event as Extract<SseEvent, { type: "task.progress" | "task.finished" }>);
        } else if (event.type === "upload.progress") {
          sse.broadcast(event as SseEvent);
        } else {
          sse.broadcast(event as SseEvent);
        }
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/api/health") {
        const health: HealthResponse = {
          gateway: "up",
          catalogue: supervisor.state.catalogue,
          ai: supervisor.state.ai,
          pid: {
            gateway: process.pid,
            catalogue: supervisor.state.cataloguePid,
            ai: supervisor.state.aiPid,
          },
        };
        send(res, 200, health);
        return;
      }

      if (req.method === "GET" && pathname === "/api/events") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        sse.add(res, ctx.session.active_profile_id);
        return;
      }

      // —— Session ——
      if (req.method === "GET" && pathname === "/api/session") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        send(res, 200, toSessionResponse(db, ctx.session));
        return;
      }

      if (req.method === "GET" && pathname === "/api/auth/providers") {
        const all = listProviders(db);
        send(
          res,
          200,
          { providers: all.filter((p) => p.enabled) },
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/start") {
        const body = (await readJson(req)) as { provider?: AuthProviderId; returnTo?: string };
        const clientKind = parseClientKind(req.headers["x-client-kind"] as string);
        if (!body.provider) {
          send(res, 400, apiError("invalid", "provider required"));
          return;
        }
        const hinted = body.returnTo || firstHeader(req.headers.origin) || firstHeader(req.headers.referer);
        const returnOrigin = safeReturnOrigin(hinted, publicBase);
        try {
          const result = startAuth(db, dataDir, body.provider, clientKind, publicBase, returnOrigin);
          send(res, 200, result);
        } catch (e) {
          send(res, 400, apiError("invalid", e instanceof Error ? e.message : "auth start failed"));
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/auth/callback") {
        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        const err = url.searchParams.get("error");
        const returnOrigin = state ? peekReturnOrigin(db, state) : null;
        const signInError = (error: string) =>
          returnOrigin
            ? `${returnOrigin}/signin?error=${encodeURIComponent(error)}`
            : `${publicBase}/signin?error=${encodeURIComponent(error)}`;
        const failTo = signInError("oauth_failed");
        if (err || !code || !state) {
          res.writeHead(302, { Location: failTo });
          res.end();
          return;
        }
        try {
          const identity = await completeAuth(db, dataDir, code, state, publicBase);
          const { accountId, profileId } = upsertAccountFromIdentity(db, identity);
          const clientKind = parseClientKind("browser");
          const now = Date.now();
          const sid = newId();
          const absolute = now + Number(getSetting(db, "absolute_timeout_ms") || 0);
          db.prepare(
            `INSERT INTO session(id, account_id, active_profile_id, created_at, last_seen, absolute_expiry, client_kind)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(sid, accountId, profileId, now, now, absolute || null, clientKind);
          const gatewayOrigin = new URL(publicBase).origin;
          // Vite (or any other loopback UI) is a different origin from the OAuth callback.
          // A cookie set here would stick to the gateway host, so hand the session off
          // through the client origin, where the proxy can store it.
          if (returnOrigin && returnOrigin !== gatewayOrigin) {
            const ticket = issueAuthBridge(db, sid);
            res.writeHead(302, {
              Location: `${returnOrigin}/api/auth/bridge?ticket=${encodeURIComponent(ticket)}`,
            });
            res.end();
            return;
          }
          res.writeHead(302, {
            Location: `${publicBase}/browse`,
            "Set-Cookie": `mm_session=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax`,
          });
          res.end();
        } catch (e) {
          const errorCode =
            e && typeof e === "object" && "code" in e && (e as { code?: string }).code === "forbidden"
              ? "not_allowed"
              : "oauth_failed";
          res.writeHead(302, { Location: signInError(errorCode) });
          res.end();
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/auth/bridge") {
        const ticket = url.searchParams.get("ticket") || "";
        const sid = consumeAuthBridge(db, ticket);
        if (!sid) {
          res.writeHead(302, { Location: "/signin?error=oauth_failed" });
          res.end();
          return;
        }
        res.writeHead(302, {
          Location: "/browse",
          "Set-Cookie": `mm_session=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax`,
        });
        res.end();
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/sign-out") {
        const sid = cookieSessionId(req);
        if (sid) destroySession(db, sid);
        res.setHeader("Set-Cookie", "mm_session=; Path=/; Max-Age=0");
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/auth/disconnect") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (!ctx.session.account_id) {
          send(res, 400, apiError("invalid", "Not signed in"));
          return;
        }
        const body = (await readJson(req)) as { provider?: string };
        if (!body.provider) {
          send(res, 400, apiError("invalid", "provider required"));
          return;
        }
        db.prepare(`DELETE FROM linked_identity WHERE account_id = ? AND provider = ?`).run(
          ctx.session.account_id,
          body.provider,
        );
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/session/profile") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (ctx.automation) {
          send(res, 403, apiError("forbidden", "Automation secret cannot switch profiles"));
          return;
        }
        const body = (await readJson(req)) as { profileId?: string };
        const profile = body.profileId ? profileSummary(db, body.profileId) : null;
        if (!profile) {
          send(res, 404, apiError("not_found", "Profile not found"));
          return;
        }
        const row = db.prepare(`SELECT account_id FROM profile WHERE id = ?`).get(body.profileId!) as {
          account_id: string | null;
        };
        if (ctx.session.account_id) {
          if (row.account_id !== ctx.session.account_id) {
            send(res, 403, apiError("forbidden", "Profile not owned by this account"));
            return;
          }
        } else if (row.account_id !== null) {
          send(res, 403, apiError("forbidden", "Cannot use account profile anonymously"));
          return;
        }
        db.prepare(`UPDATE session SET active_profile_id = ? WHERE id = ?`).run(
          body.profileId,
          ctx.session.id,
        );
        const session = getSession(db, ctx.session.id)!;
        send(res, 200, toSessionResponse(db, session));
        return;
      }

      // —— Profiles ——
      if (req.method === "GET" && pathname === "/api/profiles") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const rows = ctx.session.account_id
          ? (db
              .prepare(`SELECT id FROM profile WHERE account_id = ? ORDER BY created_at`)
              .all(ctx.session.account_id) as { id: string }[])
          : (db
              .prepare(`SELECT id FROM profile WHERE account_id IS NULL`)
              .all() as { id: string }[]);
        send(res, 200, { profiles: rows.map((r) => profileSummary(db, r.id)) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/profiles") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (!ctx.session.account_id) {
          send(res, 403, apiError("forbidden", "Sign in to create profiles"));
          return;
        }
        const body = (await readJson(req)) as { name?: string };
        const id = newId();
        db.prepare(
          `INSERT INTO profile(id, account_id, name, role, restriction, restriction_lock, created_at)
           VALUES (?, ?, ?, 'editor', 'block_nsfw', 0, ?)`,
        ).run(id, ctx.session.account_id, body.name || "New profile", Date.now());
        db.prepare(`INSERT INTO profile_setting(profile_id, json) VALUES (?, ?)`).run(
          id,
          JSON.stringify(defaultProfileSettings()),
        );
        send(res, 200, { profile: profileSummary(db, id) });
        return;
      }

      if (req.method === "PATCH" && pathname.startsWith("/api/profiles/")) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const id = pathname.split("/")[3];
        const body = (await readJson(req)) as {
          name?: string;
          role?: string;
          restriction?: RestrictionLevel;
          restrictionLock?: boolean;
        };
        const existing = db
          .prepare(`SELECT account_id, restriction, restriction_lock FROM profile WHERE id = ?`)
          .get(id) as
          | { account_id: string | null; restriction: string; restriction_lock: number }
          | undefined;
        if (!existing) {
          send(res, 404, apiError("not_found", "Profile not found"));
          return;
        }
        if (ctx.session.account_id && existing.account_id !== ctx.session.account_id) {
          send(res, 403, apiError("forbidden", "Not your profile"));
          return;
        }
        if (
          existing.restriction_lock &&
          body.restriction &&
          body.restriction !== "block_nsfw" &&
          existing.restriction === "block_nsfw"
        ) {
          send(res, 403, apiError("forbidden", "Restriction is locked; re-auth required"));
          return;
        }
        db.prepare(
          `UPDATE profile SET
            name = COALESCE(?, name),
            role = COALESCE(?, role),
            restriction = COALESCE(?, restriction),
            restriction_lock = COALESCE(?, restriction_lock)
           WHERE id = ?`,
        ).run(
          body.name ?? null,
          body.role ?? null,
          body.restriction ?? null,
          body.restrictionLock === undefined ? null : body.restrictionLock ? 1 : 0,
          id,
        );
        sse.broadcast({ type: "profile.changed", profileId: id });
        send(res, 200, { profile: profileSummary(db, id) });
        return;
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/profiles/")) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const id = pathname.split("/")[3];
        const row = db.prepare(`SELECT account_id FROM profile WHERE id = ?`).get(id) as
          | { account_id: string | null }
          | undefined;
        if (!row) {
          send(res, 404, apiError("not_found", "Profile not found"));
          return;
        }
        if (!row.account_id) {
          send(res, 400, apiError("invalid", "Cannot delete local default profile"));
          return;
        }
        if (row.account_id !== ctx.session.account_id) {
          send(res, 403, apiError("forbidden", "Not your profile"));
          return;
        }
        const count = (
          db.prepare(`SELECT COUNT(*) AS c FROM profile WHERE account_id = ?`).get(row.account_id) as {
            c: number;
          }
        ).c;
        if (count <= 1) {
          send(res, 400, apiError("invalid", "Cannot delete the last profile"));
          return;
        }
        const mounts = db
          .prepare(`SELECT id, catalog_id FROM profile_mount WHERE profile_id = ?`)
          .all(id) as { id: string; catalog_id: string }[];
        for (const m of mounts) {
          await workers.catalogue("/catalogs/mount-count", {
            method: "POST",
            body: JSON.stringify({ catalogId: m.catalog_id, delta: -1 }),
          });
        }
        db.prepare(`DELETE FROM profile_mount WHERE profile_id = ?`).run(id);
        db.prepare(`DELETE FROM profile_setting WHERE profile_id = ?`).run(id);
        db.prepare(`DELETE FROM profile WHERE id = ?`).run(id);
        send(res, 200, { ok: true });
        return;
      }

      // —— Deployment settings (admin) ——
      if (pathname.startsWith("/api/deployment")) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const isAdmin =
          !!ctx.session.account_id &&
          !!(
            db.prepare(`SELECT is_admin FROM account WHERE id = ?`).get(ctx.session.account_id) as
              | { is_admin: number }
              | undefined
          )?.is_admin;
        // Allow local anonymous admin for first-run desktop config when no accounts exist
        const accountCount = (
          db.prepare(`SELECT COUNT(*) AS c FROM account`).get() as { c: number }
        ).c;
        if (!isAdmin && !(accountCount === 0 && !ctx.session.account_id)) {
          send(res, 403, apiError("forbidden", "Admin only"));
          return;
        }

        if (req.method === "GET" && pathname === "/api/deployment/settings") {
          send(res, 200, {
            authRequired: getSetting(db, "auth_required") === "true",
            bindAddress: getSetting(db, "bind_address"),
            anonymousLocalOnly: getSetting(db, "anonymous_local_only") === "true",
            sharedSecretConfigured: !!getSetting(db, "shared_secret_ptr"),
            automationProfileId: getSetting(db, "automation_profile_id") || null,
            providers: listProviders(db),
            allowList: db.prepare(`SELECT id, value FROM allow_entry ORDER BY value`).all() as {
              id: string;
              value: string;
            }[],
          });
          return;
        }

        if (req.method === "POST" && pathname === "/api/deployment/settings") {
          const body = (await readJson(req)) as {
            authRequired?: boolean;
            bindAddress?: string;
            anonymousLocalOnly?: boolean;
            sharedSecret?: string;
            automationProfileId?: string;
          };
          if (body.authRequired !== undefined)
            setSetting(db, "auth_required", body.authRequired ? "true" : "false");
          if (body.bindAddress !== undefined) setSetting(db, "bind_address", body.bindAddress);
          if (body.anonymousLocalOnly !== undefined)
            setSetting(db, "anonymous_local_only", body.anonymousLocalOnly ? "true" : "false");
          if (body.automationProfileId !== undefined)
            setSetting(db, "automation_profile_id", body.automationProfileId);
          if (body.sharedSecret) {
            const old = getSetting(db, "shared_secret_ptr");
            if (old) deleteSecret(db, old);
            const ptr = storeSecret(db, dataDir, body.sharedSecret);
            setSetting(db, "shared_secret_ptr", ptr);
          }
          send(res, 200, { ok: true });
          return;
        }

        if (req.method === "POST" && pathname === "/api/deployment/providers") {
          const body = (await readJson(req)) as {
            id: AuthProviderId;
            enabled?: boolean;
            clientId?: string;
            clientSecret?: string;
            redirectUri?: string;
            azureTenant?: string;
          };
          updateProvider(db, dataDir, body.id, body);
          send(res, 200, { providers: listProviders(db) });
          return;
        }

        if (req.method === "POST" && pathname === "/api/deployment/allow-list") {
          const body = (await readJson(req)) as { value?: string };
          const value = body.value?.trim().toLowerCase();
          if (!value) {
            send(res, 400, apiError("invalid", "value required"));
            return;
          }
          if (!value.startsWith("@") && !value.includes("@")) {
            send(res, 400, apiError("invalid", "use an email or @domain.com"));
            return;
          }
          db.prepare(`INSERT OR IGNORE INTO allow_entry(id, value) VALUES (?, ?)`).run(
            newId(),
            value,
          );
          send(res, 200, {
            ok: true,
            allowList: db.prepare(`SELECT id, value FROM allow_entry ORDER BY value`).all(),
          });
          return;
        }

        const allowListDelete = /^\/api\/deployment\/allow-list\/([^/]+)$/.exec(pathname);
        if (req.method === "DELETE" && allowListDelete) {
          const id = decodeURIComponent(allowListDelete[1]!);
          db.prepare(`DELETE FROM allow_entry WHERE id = ?`).run(id);
          send(res, 200, {
            ok: true,
            allowList: db.prepare(`SELECT id, value FROM allow_entry ORDER BY value`).all(),
          });
          return;
        }
      }

      // —— Known passwords ——
      if (pathname === "/api/known-passwords" || pathname.startsWith("/api/known-passwords/")) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("forbidden", "Viewers cannot manage known passwords"));
          return;
        }

        if (req.method === "GET" && pathname === "/api/known-passwords") {
          send(res, 200, { passwords: listKnownPasswords(db, dataDir) });
          return;
        }

        if (req.method === "POST" && pathname === "/api/known-passwords") {
          const body = (await readJson(req)) as { password?: string };
          if (!body.password?.trim()) {
            send(res, 400, apiError("invalid", "password required"));
            return;
          }
          send(res, 200, addKnownPassword(db, dataDir, body.password));
          return;
        }

        if (req.method === "DELETE" && pathname.startsWith("/api/known-passwords/")) {
          const id = decodeURIComponent(pathname.slice("/api/known-passwords/".length));
          if (!id || id.includes("/") || id.includes("\\")) {
            send(res, 400, apiError("invalid", "password id required"));
            return;
          }
          send(res, 200, { passwords: removeKnownPassword(db, dataDir, id) });
          return;
        }
      }

      // —— Locations ——
      if (req.method === "GET" && pathname === "/api/locations") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        await collapseDuplicateMounts(db, workers, ctx.session.active_profile_id);
        await reconcileMountRefcounts(db, workers);
        const mounts = db
          .prepare(
            `SELECT id, catalog_id, label, root_path, kind, offline FROM profile_mount
             WHERE profile_id = ? ORDER BY sort_order, label`,
          )
          .all(ctx.session.active_profile_id) as Array<{
          id: string;
          catalog_id: string;
          label: string;
          root_path: string;
          kind: string;
          offline: number;
        }>;
        const out = [];
        for (const m of mounts) {
          let info: {
            mountCount: number;
            fileCount: number;
            offline: boolean;
            backupLocked?: boolean;
          } = { mountCount: 1, fileCount: 0, offline: true };
          try {
            const infoRes = await workers.catalogue(`/catalogs/${m.catalog_id}/info`);
            if (infoRes.ok) {
              info = (await infoRes.json()) as {
                mountCount: number;
                fileCount: number;
                offline: boolean;
                backupLocked?: boolean;
              };
            }
          } catch {
            info = { mountCount: 1, fileCount: 0, offline: true };
          }
          // Trust deployment rows for "shared" UI — catalogue refcounts can go stale.
          const totalMounts = (
            db.prepare(`SELECT COUNT(*) AS c FROM profile_mount WHERE catalog_id = ?`).get(m.catalog_id) as {
              c: number;
            }
          ).c;
          out.push({
            id: m.id,
            catalogId: m.catalog_id,
            label: m.label,
            path: m.root_path,
            kind: m.kind,
            offline: info.offline || !!m.offline,
            locked: !!info.backupLocked,
            sharedCatalog: totalMounts > 1,
            otherMountCount: Math.max(0, totalMounts - 1),
            fileCount: info.fileCount,
            discoverReady: info.fileCount > 0,
          });
        }
        send(res, 200, { locations: out });
        return;
      }

      if (req.method === "POST" && pathname === "/api/locations") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const caps = toSessionResponse(db, ctx.session).clientCapabilities;
        if (!caps.managedFolders) {
          send(res, 403, apiError("capability_denied", "Client cannot add managed folders"));
          return;
        }
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("viewer_readonly", "Viewer cannot add locations"));
          return;
        }
        const body = (await readJson(req)) as { path?: string; label?: string; kind?: string };
        if (!body.path) {
          send(res, 400, apiError("invalid", "path required"));
          return;
        }

        // Auto-detect phone backup / export at the path itself (Add folder = also mounts backups)
        const detectRes = await workers.catalogue("/catalogs/detect-backup", {
          method: "POST",
          body: JSON.stringify({ path: body.path }),
        });
        const detection = detectRes.ok
          ? ((await detectRes.json()) as {
              detection?: { kind: string; locked: boolean; label: string } | null;
            }).detection
          : null;

        const ensure = detection
          ? await workers.catalogue("/catalogs/ensure-backup", {
              method: "POST",
              body: JSON.stringify({
                path: body.path,
                label: body.label,
                profileId: ctx.session.active_profile_id,
              }),
            })
          : await workers.catalogue("/catalogs/ensure", {
              method: "POST",
              body: JSON.stringify({ rootPath: body.path }),
            });
        if (!ensure.ok) {
          const err = await ensure.json();
          send(res, ensure.status, err);
          return;
        }
        const ensured = (await ensure.json()) as {
          catalogId: string;
          reused: boolean;
          rootPath: string;
          offline?: boolean;
          kind?: string;
          locked?: boolean;
        };
        const rootPath = ensured.rootPath || body.path;
        const mountKind = detection ? "backup" : body.kind || "folder";
        await collapseDuplicateMounts(db, workers, ctx.session.active_profile_id);
        const existing = db
          .prepare(`SELECT id FROM profile_mount WHERE profile_id = ? AND catalog_id = ?`)
          .get(ctx.session.active_profile_id, ensured.catalogId) as { id: string } | undefined;
        if (existing) {
          // Promote a previously mis-detected folder mount to backup when markers match.
          if (detection) {
            const label = body.label || detection.label || path.basename(rootPath) || "Library";
            db.prepare(
              `UPDATE profile_mount SET kind = 'backup', root_path = ?, label = CASE WHEN label_customized = 1 THEN label ELSE ? END, offline = ? WHERE id = ?`,
            ).run(rootPath, label, ensured.offline ? 1 : 0, existing.id);
          }
          const scan = await workers.catalogue(`/catalogs/${ensured.catalogId}/rescan`, {
            method: "POST",
            body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
          });
          const scanBody = scan.ok ? ((await scan.json()) as { task?: unknown }) : null;
          const nested = await mountNestedBackups(
            db,
            workers,
            ctx.session.active_profile_id,
            existing.id,
            rootPath,
          );
          sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
          send(res, 200, {
            locationId: existing.id,
            catalogId: ensured.catalogId,
            reused: true,
            alreadyMounted: true,
            kind: mountKind,
            locked: !!detection?.locked,
            nested,
            task: scanBody?.task ?? null,
          });
          return;
        }
        const mountId = newId();
        const label =
          body.label || detection?.label || path.basename(rootPath) || "Library";
        const labelCustomized = body.label?.trim() ? 1 : 0;
        try {
          db.prepare(
            `INSERT INTO profile_mount(id, profile_id, catalog_id, label, label_customized, sort_order, root_path, kind, offline)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          ).run(
            mountId,
            ctx.session.active_profile_id,
            ensured.catalogId,
            label,
            labelCustomized,
            rootPath,
            mountKind,
            ensured.offline ? 1 : 0,
          );
        } catch (e) {
          if (!isUniqueConstraintError(e)) throw e;
          const raced = db
            .prepare(`SELECT id FROM profile_mount WHERE profile_id = ? AND catalog_id = ?`)
            .get(ctx.session.active_profile_id, ensured.catalogId) as { id: string } | undefined;
          if (raced) {
            const nested = await mountNestedBackups(
              db,
              workers,
              ctx.session.active_profile_id,
              raced.id,
              rootPath,
            );
            sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
            send(res, 200, {
              locationId: raced.id,
              catalogId: ensured.catalogId,
              reused: true,
              alreadyMounted: true,
              kind: mountKind,
              locked: !!detection?.locked,
              nested,
              task: null,
            });
            return;
          }
          throw e;
        }
        await workers.catalogue("/catalogs/mount-count", {
          method: "POST",
          body: JSON.stringify({ catalogId: ensured.catalogId, delta: 1 }),
        });
        const scan = await workers.catalogue(`/catalogs/${ensured.catalogId}/rescan`, {
          method: "POST",
          body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
        });
        const scanBody = scan.ok ? await scan.json() : null;
        if (mountKind === "folder") {
          await workers.catalogue("/watch/enable", {
            method: "POST",
            body: JSON.stringify({
              catalogId: ensured.catalogId,
              profileId: ctx.session.active_profile_id,
            }),
          });
        }
        const nested = await mountNestedBackups(
          db,
          workers,
          ctx.session.active_profile_id,
          mountId,
          rootPath,
        );
        sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
        send(res, 200, {
          locationId: mountId,
          catalogId: ensured.catalogId,
          reused: ensured.reused,
          kind: mountKind,
          locked: !!detection?.locked,
          nested,
          task: (scanBody as { task?: unknown } | null)?.task ?? null,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/locations/relink") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as { locationId?: string; newPath?: string };
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("viewer_readonly", "Viewer cannot change locations"));
          return;
        }
        const mount = db
          .prepare(`SELECT * FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(body.locationId, ctx.session.active_profile_id) as
          | { id: string; catalog_id: string; kind: string }
          | undefined;
        if (!mount || !body.newPath) {
          send(res, 400, apiError("invalid", "locationId and newPath required"));
          return;
        }
        const rel = await workers.catalogue(`/catalogs/${mount.catalog_id}/relink`, {
          method: "POST",
          body: JSON.stringify({ newPath: body.newPath }),
        });
        if (!rel.ok) {
          send(res, rel.status, await rel.json());
          return;
        }
        db.prepare(`UPDATE profile_mount SET root_path = ?, offline = 0 WHERE catalog_id = ?`).run(
          body.newPath,
          mount.catalog_id,
        );
        const nested =
          mount.kind !== "backup"
            ? await mountNestedBackups(
                db,
                workers,
                ctx.session.active_profile_id,
                mount.id,
                body.newPath,
              )
            : [];
        sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
        const relBody = (await rel.json()) as Record<string, unknown>;
        send(res, 200, { ...relBody, nested });
        return;
      }

      if (req.method === "POST" && pathname.match(/^\/api\/locations\/[^/]+\/rescan$/)) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const locationId = pathname.split("/")[3];
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("viewer_readonly", "Viewer cannot change locations"));
          return;
        }
        const mount = db
          .prepare(
            `SELECT catalog_id, root_path, kind FROM profile_mount WHERE id = ? AND profile_id = ?`,
          )
          .get(locationId, ctx.session.active_profile_id) as
          | { catalog_id: string; root_path: string | null; kind: string }
          | undefined;
        if (!mount) {
          send(res, 404, apiError("not_found", "Location not found"));
          return;
        }
        const scan = await workers.catalogue(`/catalogs/${mount.catalog_id}/rescan`, {
          method: "POST",
          body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
        });
        const nested =
          mount.kind !== "backup" && mount.root_path
            ? await mountNestedBackups(
                db,
                workers,
                ctx.session.active_profile_id,
                locationId,
                mount.root_path,
              )
            : [];
        if (nested.length) {
          sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
        }
        const scanBody = (await scan.json().catch(() => ({}))) as Record<string, unknown>;
        send(res, scan.status, { ...scanBody, nested });
        return;
      }

      if (req.method === "POST" && pathname.match(/^\/api\/locations\/[^/]+\/unlock$/)) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("viewer_readonly", "Viewer cannot unlock backups"));
          return;
        }
        const locationId = pathname.split("/")[3];
        const mount = db
          .prepare(`SELECT catalog_id, kind FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(locationId, ctx.session.active_profile_id) as { catalog_id: string; kind: string } | undefined;
        if (!mount) {
          send(res, 404, apiError("not_found", "Location not found"));
          return;
        }
        const body = (await readJson(req)) as { password?: string; rememberPassword?: boolean };
        if (!body.password) {
          send(res, 400, apiError("invalid", "password required"));
          return;
        }
        const r = await workers.catalogue(`/catalogs/${mount.catalog_id}/unlock`, {
          method: "POST",
          body: JSON.stringify({
            profileId: ctx.session.active_profile_id,
            locationId,
            password: body.password,
            rememberPassword: !!body.rememberPassword,
          }),
        });
        send(res, r.status, await r.json());
        sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
        return;
      }

      if (req.method === "POST" && pathname.match(/^\/api\/locations\/[^/]+\/brute-unlock$/)) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("viewer_readonly", "Viewer cannot unlock backups"));
          return;
        }
        const locationId = pathname.split("/")[3];
        const mount = db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(locationId, ctx.session.active_profile_id) as { catalog_id: string } | undefined;
        if (!mount) {
          send(res, 404, apiError("not_found", "Location not found"));
          return;
        }
        const body = (await readJson(req)) as { resume?: boolean };
        const seeds = knownPasswordSeeds(db, dataDir);
        const r = await workers.catalogue(`/catalogs/${mount.catalog_id}/brute-unlock`, {
          method: "POST",
          body: JSON.stringify({
            profileId: ctx.session.active_profile_id,
            locationId,
            seedPasswords: seeds,
            resume: !!body.resume,
          }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/api\/locations\/[^/]+\/phone-browser$/)) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const locationId = pathname.split("/")[3];
        const mount = db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(locationId, ctx.session.active_profile_id) as { catalog_id: string } | undefined;
        if (!mount) {
          send(res, 404, apiError("not_found", "Location not found"));
          return;
        }
        const qs = new URLSearchParams({
          profileId: ctx.session.active_profile_id,
          locationId,
        });
        const r = await workers.catalogue(
          `/catalogs/${mount.catalog_id}/phone-browser?${qs.toString()}`,
        );
        send(res, r.status, await r.json());
        return;
      }

      if (
        (req.method === "GET" || req.method === "POST") &&
        pathname.match(/^\/api\/locations\/[^/]+\/phone\//)
      ) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const locationId = pathname.split("/")[3];
        const mount = db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(locationId, ctx.session.active_profile_id) as { catalog_id: string } | undefined;
        if (!mount) {
          send(res, 404, apiError("not_found", "Location not found"));
          return;
        }
        const rest = pathname.replace(`/api/locations/${locationId}/phone`, "");
        const qs = new URLSearchParams(url.searchParams);
        qs.set("profileId", ctx.session.active_profile_id);
        qs.set("locationId", locationId);
        const cataloguePath = `/catalogs/${mount.catalog_id}/phone${rest}?${qs.toString()}`;
        const r =
          req.method === "POST"
            ? await workers.catalogue(cataloguePath, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(await readJson(req)),
              })
            : await workers.catalogue(cataloguePath);
        if (r.headers.get("content-type")?.includes("application/octet-stream")) {
          const buf = Buffer.from(await r.arrayBuffer());
          res.writeHead(r.status, {
            "Content-Type": "application/octet-stream",
            "Content-Length": buf.length,
            "Content-Disposition": r.headers.get("content-disposition") || "attachment",
          });
          res.end(buf);
          return;
        }
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "PATCH" && pathname.match(/^\/api\/locations\/[^/]+$/)) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("viewer_readonly", "Viewer cannot change locations"));
          return;
        }
        const locationId = pathname.split("/")[3];
        const body = (await readJson(req)) as { label?: string };
        const label = typeof body.label === "string" ? body.label.trim() : "";
        if (!label) {
          send(res, 400, apiError("invalid", "label required"));
          return;
        }
        const mount = db
          .prepare(`SELECT id FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(locationId, ctx.session.active_profile_id) as { id: string } | undefined;
        if (!mount) {
          send(res, 404, apiError("not_found", "Location not found"));
          return;
        }
        db.prepare(
          `UPDATE profile_mount SET label = ?, label_customized = 1 WHERE id = ?`,
        ).run(label, mount.id);
        sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
        send(res, 200, { ok: true, locationId: mount.id, label });
        return;
      }

      if (req.method === "DELETE" && pathname.startsWith("/api/locations/")) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const locationId = pathname.split("/")[3];
        const body = (await readJson(req)) as {
          mode?: "detach" | "keep-caches" | "purge";
        };
        const mode = body.mode || "detach";
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("viewer_readonly", "Viewer cannot change locations"));
          return;
        }
        const mount = db
          .prepare(`SELECT * FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(locationId, ctx.session.active_profile_id) as MountRow | undefined;
        if (!mount) {
          send(res, 404, apiError("not_found", "Location not found"));
          return;
        }
        const others = db
          .prepare(`SELECT COUNT(*) AS c FROM profile_mount WHERE catalog_id = ? AND id != ?`)
          .get(mount.catalog_id, mount.id) as { c: number };
        if (mode === "purge" && others.c > 0) {
          send(
            res,
            409,
            apiError("catalog_in_use", "Purge blocked while another profile mounts this catalog"),
          );
          return;
        }
        db.prepare(`DELETE FROM profile_mount WHERE id = ?`).run(mount.id);
        // Nested backups remain as locations; drop the dangling parent pointer.
        db.prepare(`UPDATE profile_mount SET parent_mount_id = NULL WHERE parent_mount_id = ?`).run(
          mount.id,
        );
        const countRes = await workers.catalogue("/catalogs/mount-count", {
          method: "POST",
          body: JSON.stringify({ catalogId: mount.catalog_id, delta: -1 }),
        });
        const { mountCount } = (await countRes.json()) as { mountCount: number };
        if (mode === "purge") {
          if (mountCount > 0) {
            restoreMount(db, mount);
            await workers.catalogue("/catalogs/mount-count", {
              method: "POST",
              body: JSON.stringify({ catalogId: mount.catalog_id, delta: 1 }),
            });
            send(
              res,
              409,
              apiError("catalog_in_use", "Purge blocked while another profile mounts this catalog"),
            );
            return;
          }
          const purge = await workers.catalogue(`/catalogs/${mount.catalog_id}/purge`, {
            method: "POST",
            body: "{}",
          });
          if (!purge.ok) {
            restoreMount(db, mount);
            await workers.catalogue("/catalogs/mount-count", {
              method: "POST",
              body: JSON.stringify({ catalogId: mount.catalog_id, delta: 1 }),
            });
          }
          sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
          send(res, purge.status, await purge.json());
          return;
        }
        if (mountCount === 0) {
          await workers.catalogue("/watch/disable", {
            method: "POST",
            body: JSON.stringify({ catalogId: mount.catalog_id }),
          });
        }
        sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
        send(res, 200, { ok: true, mode, mountCount });
        return;
      }

      if (req.method === "POST" && pathname === "/api/indexing/pause") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const r = await workers.catalogue("/indexing/pause", { method: "POST", body: "{}" });
        send(res, r.status, await r.json());
        return;
      }
      if (req.method === "POST" && pathname === "/api/indexing/resume") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const r = await workers.catalogue("/indexing/resume", { method: "POST", body: "{}" });
        send(res, r.status, await r.json());
        return;
      }

      // —— Query / media ——
      if (req.method === "POST" && pathname === "/api/query") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as {
          filter?: Record<string, unknown>;
          knownRevision?: number;
        };
        const filter = body.filter ?? {};
        let catalogIds: string[] = [];
        if (filter.secureVault === true) {
          const statusRes = await workers.catalogue("/secure-vault/status", {
            method: "POST",
            body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
          });
          const status = statusRes.ok
            ? ((await statusRes.json()) as { catalogId?: string | null })
            : null;
          catalogIds = status?.catalogId ? [status.catalogId] : [];
        } else {
          let mounts = db
            .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ?`)
            .all(ctx.session.active_profile_id) as { catalog_id: string }[];
          if (typeof filter.locationId === "string") {
            const m = db
              .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
              .get(filter.locationId, ctx.session.active_profile_id) as
              | { catalog_id: string }
              | undefined;
            mounts = m ? [m] : [];
          }
          catalogIds = [...new Set(mounts.map((m) => m.catalog_id))];
        }
        const session = toSessionResponse(db, ctx.session);
        const knownRevision =
          typeof body.knownRevision === "number" && Number.isFinite(body.knownRevision)
            ? body.knownRevision
            : undefined;
        const r = await workers.catalogue("/query", {
          method: "POST",
          body: JSON.stringify({
            catalogIds,
            profileId: ctx.session.active_profile_id,
            filter,
            restriction: session.restriction,
            knownRevision,
          }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/api\/items\/[^/]+$/) ) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const fileId = pathname.split("/")[3];
        const session = toSessionResponse(db, ctx.session);
        const mounts = db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ?`)
          .all(ctx.session.active_profile_id) as { catalog_id: string }[];
        const catalogIds = mounts.map((m) => m.catalog_id);
        try {
          const statusRes = await workers.catalogue("/secure-vault/status", {
            method: "POST",
            body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
          });
          if (statusRes.ok) {
            const status = (await statusRes.json()) as { catalogId?: string | null };
            if (status.catalogId && !catalogIds.includes(status.catalogId)) {
              catalogIds.push(status.catalogId);
            }
          }
        } catch {
          /* ignore */
        }
        for (const catalogId of catalogIds) {
          const r = await workers.catalogue(
            `/items/${fileId}?catalogId=${encodeURIComponent(catalogId)}&profileId=${encodeURIComponent(ctx.session.active_profile_id)}&restriction=${encodeURIComponent(session.restriction)}`,
          );
          if (r.ok) {
            send(res, 200, await r.json());
            return;
          }
        }
        send(res, 404, apiError("not_found", "Item not found"));
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/media/")) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const fileId = pathname.split("/")[3];
        const variant = url.searchParams.get("variant") || "original";
        const download = url.searchParams.get("download");
        const session = toSessionResponse(db, ctx.session);
        const mounts = db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ?`)
          .all(ctx.session.active_profile_id) as { catalog_id: string }[];
        const catalogIds = mounts.map((m) => m.catalog_id);
        try {
          const statusRes = await workers.catalogue("/secure-vault/status", {
            method: "POST",
            body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
          });
          if (statusRes.ok) {
            const status = (await statusRes.json()) as { catalogId?: string | null };
            if (status.catalogId && !catalogIds.includes(status.catalogId)) {
              catalogIds.push(status.catalogId);
            }
          }
        } catch {
          /* ignore */
        }
        for (const catalogId of catalogIds) {
          const downloadQs =
            download === "1" || download === "true" ? `&download=${encodeURIComponent(download)}` : "";
          const upstream = await workers.catalogue(
            `/media/${fileId}?catalogId=${encodeURIComponent(catalogId)}&variant=${encodeURIComponent(variant)}&profileId=${encodeURIComponent(ctx.session.active_profile_id)}&restriction=${encodeURIComponent(session.restriction)}${downloadQs}`,
            { headers: rangeHeaders(req) },
          );
          if (upstream.status === 404) {
            await upstream.body?.cancel().catch(() => undefined);
            continue;
          }
          if (upstream.status === 403) {
            const errBody = await upstream.json().catch(() => null);
            send(res, 403, errBody ?? apiError("vault_locked", "Vault is locked"));
            return;
          }
          req.socket?.setTimeout(0);
          const headers: Record<string, string | number> = {
            "Content-Type": upstream.headers.get("Content-Type") || "application/octet-stream",
            "Access-Control-Allow-Origin": "*",
          };
          for (const name of [
            "Content-Length",
            "Content-Range",
            "Accept-Ranges",
            "Cache-Control",
            "Content-Disposition",
          ]) {
            const value = upstream.headers.get(name);
            if (value) headers[name] = value;
          }
          res.writeHead(upstream.status, headers);
          if (!upstream.body) {
            res.end();
            return;
          }
          const body = Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream);
          body.on("error", () => {
            if (!res.writableEnded) res.destroy();
          });
          res.on("close", () => body.destroy());
          body.pipe(res);
          return;
        }
        send(res, 404, apiError("not_found", "Media not found"));
        return;
      }

      if (req.method === "POST" && pathname === "/api/priority") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as { ids?: string[] };
        await workers.catalogue("/priority", {
          method: "POST",
          body: JSON.stringify({ ids: body.ids ?? [] }),
        });
        send(res, 200, { ok: true });
        return;
      }

      // —— Phase 3–4 library routes ——
      if (
        pathname.startsWith("/api/albums") ||
        pathname.startsWith("/api/collections") ||
        pathname.startsWith("/api/smart-albums") ||
        pathname.startsWith("/api/uploads") ||
        pathname.startsWith("/api/secure-vault") ||
        pathname.startsWith("/api/recently-deleted") ||
        pathname.startsWith("/api/search/") ||
        pathname === "/api/session/restore" ||
        pathname === "/api/tags/suggest" ||
        pathname === "/api/items" ||
        pathname === "/api/items/batch" ||
        pathname === "/api/duplicates/scan" ||
        pathname === "/api/organize/plan" ||
        pathname === "/api/organize/apply" ||
        pathname === "/api/organize/send-copy/plan" ||
        pathname === "/api/organize/send-copy/apply" ||
        pathname === "/api/organize/empty-folders" ||
        pathname === "/api/jobs/repair-scan" ||
        pathname === "/api/jobs/repair-recover" ||
        pathname === "/api/jobs/repair-apply" ||
        pathname.match(/^\/api\/jobs\/repair-recover\/[^/]+\/manifest$/) !== null ||
        pathname.match(/^\/api\/items\/[^/]+\/repair-candidate$/) !== null ||
        pathname === "/api/jobs/straighten" ||
        pathname === "/api/export/library" ||
        pathname === "/api/export/merge-backups" ||
        (pathname.match(/^\/api\/people\/[^/]+\/character-sheets$/) !== null) ||
        (pathname.match(/^\/api\/people\/[^/]+\/reference-photos$/) !== null) ||
        (pathname.match(/^\/api\/people\/[^/]+\/photos$/) !== null) ||
        (pathname.match(/^\/api\/people\/[^/]+\/faces$/) !== null) ||
        (pathname.match(/^\/api\/people\/[^/]+\/similar-faces$/) !== null) ||
        (pathname.match(/^\/api\/people\/[^/]+\/avatar$/) !== null) ||
        (pathname.match(/^\/api\/items\/[^/]+$/) !== null && req.method === "PATCH") ||
        pathname.match(
          /^\/api\/items\/[^/]+\/(detail|edit|export|rotate|straighten|repair|faces|repair-candidate)$/,
        ) !== null ||
        pathname.match(/^\/api\/items\/[^/]+\/edit\/revert$/) !== null ||
        pathname.match(
          /^\/api\/faces\/[^/]+\/(crop|assign|reject|unassign|matches|reviewed|include-back)$/,
        ) !== null ||
        pathname === "/api/faces/manual" ||
        pathname === "/api/faces/delete-manual" ||
        pathname === "/api/tags/suggested" ||
        pathname === "/api/tags/accept" ||
        pathname === "/api/tags/dismiss" ||
        pathname === "/api/nsfw/mark-safe" ||
        pathname === "/api/review/badge"
      ) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const handled = await handleLibraryRoutes({
          req,
          res,
          pathname,
          url,
          db,
          workers,
          sse,
          ctx,
        });
        if (handled) return;
      }

      // —— Tasks ——
      if (req.method === "POST" && pathname.match(/^\/api\/tasks\/[^/]+\/cancel$/)) {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const taskId = pathname.split("/")[3];
        const [c, a] = await Promise.all([
          workers.catalogue("/tasks/cancel", {
            method: "POST",
            body: JSON.stringify({ taskId }),
          }),
          workers.ai("/tasks/cancel", {
            method: "POST",
            body: JSON.stringify({ taskId }),
          }),
        ]);
        const cj = (await c.json()) as { cancelled?: boolean };
        const aj = (await a.json()) as { cancelled?: boolean };
        send(res, 200, { cancelled: !!(cj.cancelled || aj.cancelled) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/fixture") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as { durationMs?: number };
        const r = await workers.ai("/jobs/fixture", {
          method: "POST",
          body: JSON.stringify({
            profileId: ctx.session.active_profile_id,
            durationMs: body.durationMs,
          }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/analyze") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("forbidden", "Viewers cannot start analysis"));
          return;
        }
        const body = (await readJson(req)) as Record<string, unknown>;
        let catalogId = typeof body.catalogId === "string" ? body.catalogId : undefined;
        if (!catalogId && typeof body.locationId === "string") {
          catalogId = (
            db
              .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
              .get(body.locationId, ctx.session.active_profile_id) as
              | { catalog_id: string }
              | undefined
          )?.catalog_id;
          if (!catalogId) {
            send(res, 404, apiError("not_found", "Location not found for this profile"));
            return;
          }
        }
        if (!catalogId) {
          send(
            res,
            400,
            apiError("invalid", "Analyze requires a locationId or catalogId (per folder)"),
          );
          return;
        }
        const settings = loadProfileSettings(db, ctx.session.active_profile_id);
        const captionProviderRaw =
          typeof settings.captionProvider === "string" ? settings.captionProvider.trim() : "";
        // Legacy MediaManager used "remote" for OpenAI-compatible / local LLM endpoints.
        const captionProvider =
          captionProviderRaw === "none" ||
          captionProviderRaw === "ollama" ||
          captionProviderRaw === "openai"
            ? captionProviderRaw
            : captionProviderRaw === "remote"
              ? "openai"
              : "openai";
        let captionUrl =
          typeof settings.captionEndpoint === "string" ? settings.captionEndpoint.trim() : "";
        if (captionProvider === "none") {
          captionUrl = "";
        } else if (!captionUrl && (captionProvider === "ollama" || captionProviderRaw === "remote")) {
          captionUrl = "http://127.0.0.1:11434/v1";
        }
        const captionKey =
          readSecret(db, dataDir, stringOrNull(settings.captionApiKeyPtr)) ||
          readSecret(db, dataDir, stringOrNull(settings.remoteLlmApiKeyPtr)) ||
          undefined;
        const captionModel =
          typeof settings.captionVisionModel === "string" && settings.captionVisionModel.trim()
            ? settings.captionVisionModel.trim()
            : typeof settings.captionModel === "string" && settings.captionModel.trim()
              ? settings.captionModel.trim()
              : "qwen3.8:27b";
        const captionPrompt =
          typeof settings.captionPrompt === "string" ? settings.captionPrompt : "";
        const minSceneTagConfidence =
          typeof settings.minSceneTagConfidence === "number"
            ? settings.minSceneTagConfidence
            : 0.25;
        const likenessPreset =
          body.likenessPreset === "strict" ||
          body.likenessPreset === "balanced" ||
          body.likenessPreset === "lenient" ||
          body.likenessPreset === "custom"
            ? body.likenessPreset
            : settings.likenessPreset === "strict" ||
                settings.likenessPreset === "lenient" ||
                settings.likenessPreset === "custom"
              ? settings.likenessPreset
              : "balanced";
        const r = await workers.ai("/jobs/analyze", {
          method: "POST",
          body: JSON.stringify({
            ...body,
            catalogId,
            profileId: ctx.session.active_profile_id,
            captionProvider,
            captionEndpoint: captionUrl
              ? {
                  url: captionUrl,
                  apiKey: captionKey,
                  model: captionModel,
                  prompt: captionPrompt || undefined,
                }
              : undefined,
            minSceneTagConfidence,
            faceTier: body.faceTier ?? settings.faceTier,
            cloudFaceProvider:
              body.cloudFaceProvider ??
              (typeof settings.cloudFaceProvider === "string"
                ? settings.cloudFaceProvider
                : "ollama"),
            cloudFaceEndpoint: (() => {
              const provider =
                (typeof body.cloudFaceProvider === "string"
                  ? body.cloudFaceProvider
                  : typeof settings.cloudFaceProvider === "string"
                    ? settings.cloudFaceProvider
                    : "ollama") || "ollama";
              if (provider !== "ollama") return undefined;
              const assistantUrl =
                typeof settings.assistantChatUrl === "string"
                  ? settings.assistantChatUrl.trim()
                  : "";
              const url =
                (typeof settings.cloudFaceEndpoint === "string" && settings.cloudFaceEndpoint.trim()
                  ? settings.cloudFaceEndpoint.trim()
                  : captionUrl || assistantUrl) || "";
              if (!url) return undefined;
              const model =
                (typeof settings.cloudFaceModel === "string" && settings.cloudFaceModel.trim()
                  ? settings.cloudFaceModel.trim()
                  : captionModel) || "qwen3.8:27b";
              return { url, apiKey: captionKey, model };
            })(),
            cloudFaceAws: (() => {
              const provider =
                (typeof body.cloudFaceProvider === "string"
                  ? body.cloudFaceProvider
                  : typeof settings.cloudFaceProvider === "string"
                    ? settings.cloudFaceProvider
                    : "ollama") || "ollama";
              if (provider !== "aws-rekognition") return undefined;
              const region =
                (typeof body.awsRegion === "string" && body.awsRegion.trim()
                  ? body.awsRegion.trim()
                  : typeof settings.awsRegion === "string"
                    ? settings.awsRegion.trim()
                    : "") || "";
              const accessKeyId = readSecret(db, dataDir, stringOrNull(settings.awsAccessKeyIdPtr));
              const secretAccessKey = readSecret(
                db,
                dataDir,
                stringOrNull(settings.awsSecretAccessKeyPtr),
              );
              if (!region || !accessKeyId || !secretAccessKey) return undefined;
              return { region, accessKeyId, secretAccessKey };
            })(),
            cloudFaceAzure: (() => {
              const provider =
                (typeof body.cloudFaceProvider === "string"
                  ? body.cloudFaceProvider
                  : typeof settings.cloudFaceProvider === "string"
                    ? settings.cloudFaceProvider
                    : "ollama") || "ollama";
              if (provider !== "azure-face") return undefined;
              const endpoint =
                (typeof body.azureFaceEndpoint === "string" && body.azureFaceEndpoint.trim()
                  ? body.azureFaceEndpoint.trim()
                  : typeof settings.azureFaceEndpoint === "string"
                    ? settings.azureFaceEndpoint.trim()
                    : "") || "";
              const key = readSecret(db, dataDir, stringOrNull(settings.azureFaceKeyPtr));
              if (!endpoint || !key) return undefined;
              return { endpoint, key };
            })(),
            nsfw: body.nsfw ?? settings.nsfwEnabled !== false,
            nsfwThreshold: body.nsfwThreshold ?? settings.nsfwThreshold,
            videoFaceMode: body.videoFaceMode ?? settings.videoFaceMode,
            likenessPreset,
            autoAssignFaces:
              body.autoAssignFaces !== undefined
                ? !!body.autoAssignFaces
                : !!settings.autoAssignFaces,
            autoAssignPreview: !!body.autoAssignPreview,
          }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "GET" && pathname === "/api/ai/models/status") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const r = await workers.ai("/models/status");
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/models/download-essential") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("forbidden", "Viewers cannot download models"));
          return;
        }
        const r = await workers.ai("/models/download-essential", {
          method: "POST",
          body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/models/download-enhanced") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("forbidden", "Viewers cannot download models"));
          return;
        }
        const r = await workers.ai("/models/download-enhanced", {
          method: "POST",
          body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/models/download-nsfw") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("forbidden", "Viewers cannot download models"));
          return;
        }
        const r = await workers.ai("/models/download-nsfw", {
          method: "POST",
          body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/cluster") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("forbidden", "Viewers cannot cluster faces"));
          return;
        }
        const body = (await readJson(req)) as Record<string, unknown>;
        let catalogId = typeof body.catalogId === "string" ? body.catalogId : undefined;
        if (!catalogId && typeof body.locationId === "string") {
          catalogId = (
            db
              .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
              .get(body.locationId, ctx.session.active_profile_id) as
              | { catalog_id: string }
              | undefined
          )?.catalog_id;
        }
        if (!catalogId) {
          catalogId = (
            db
              .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ? LIMIT 1`)
              .get(ctx.session.active_profile_id) as { catalog_id: string } | undefined
          )?.catalog_id;
        }
        const settings = loadProfileSettings(db, ctx.session.active_profile_id);
        const preset =
          body.preset === "strict" ||
          body.preset === "balanced" ||
          body.preset === "lenient" ||
          body.preset === "custom"
            ? body.preset
            : settings.likenessPreset === "strict" ||
                settings.likenessPreset === "lenient" ||
                settings.likenessPreset === "custom"
              ? settings.likenessPreset
              : "balanced";
        const r = await workers.ai("/jobs/cluster", {
          method: "POST",
          body: JSON.stringify({
            profileId: ctx.session.active_profile_id,
            catalogId,
            preset,
            autoAssign: body.autoAssign !== undefined ? !!body.autoAssign : !!settings.autoAssignFaces,
          }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/auto-assign") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("forbidden", "Viewers cannot auto-assign faces"));
          return;
        }
        const body = (await readJson(req)) as Record<string, unknown>;
        let catalogId = typeof body.catalogId === "string" ? body.catalogId : undefined;
        if (!catalogId) {
          catalogId = (
            db
              .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ? LIMIT 1`)
              .get(ctx.session.active_profile_id) as { catalog_id: string } | undefined
          )?.catalog_id;
        }
        const settings = loadProfileSettings(db, ctx.session.active_profile_id);
        const likenessPreset =
          body.likenessPreset === "strict" ||
          body.likenessPreset === "balanced" ||
          body.likenessPreset === "lenient" ||
          body.likenessPreset === "custom"
            ? body.likenessPreset
            : settings.likenessPreset === "strict" ||
                settings.likenessPreset === "lenient" ||
                settings.likenessPreset === "custom"
              ? settings.likenessPreset
              : "balanced";
        const r = await workers.ai("/jobs/auto-assign", {
          method: "POST",
          body: JSON.stringify({
            profileId: ctx.session.active_profile_id,
            catalogId,
            previewOnly: !!body.previewOnly,
            likenessPreset,
          }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/generate") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as Record<string, unknown>;
        const settings = loadProfileSettings(db, ctx.session.active_profile_id);
        const mode = body.mode === "video" ? "video" : "image";
        const providerRaw =
          mode === "video"
            ? String(settings.videoGenProvider || "comfyui")
            : String(settings.imageGenProvider || "comfyui");
        const provider =
          providerRaw === "openai" || providerRaw === "xai" || providerRaw === "comfyui"
            ? providerRaw
            : "comfyui";
        const endpointFromSettings =
          mode === "video"
            ? String(settings.comfyVideoUrl || "").trim()
            : String(settings.comfyImageUrl || "").trim();
        // ComfyUI local default when Settings URL is blank but provider is Comfy.
        const endpoint =
          endpointFromSettings ||
          (provider === "comfyui" ? "http://127.0.0.1:8188" : "");
        const model =
          mode === "video"
            ? String(settings.comfyVideoModel || "").trim() || undefined
            : String(settings.comfyImageModel || "").trim() || undefined;
        const checkpoint =
          mode === "video"
            ? String(settings.comfyVideoCheckpoint || "").trim() || undefined
            : String(settings.comfyImageCheckpoint || "").trim() || undefined;
        const customWorkflowPath =
          mode === "video"
            ? String(settings.comfyVideoWorkflowPath || "").trim() || undefined
            : String(settings.comfyImageWorkflowPath || "").trim() || undefined;
        const nodeMapping = parseComfyNodeMapping(
          mode === "video" ? settings.comfyVideoNodeMapping : settings.comfyImageNodeMapping,
        );
        const workflowPreset =
          typeof body.workflowPreset === "string" && body.workflowPreset.trim()
            ? body.workflowPreset.trim()
            : model;
        const apiKey =
          (mode === "video"
            ? readSecret(db, dataDir, stringOrNull(settings.videoGenApiKeyPtr))
            : readSecret(db, dataDir, stringOrNull(settings.imageGenApiKeyPtr))) ||
          undefined;
        let referenceImageBase64 =
          typeof body.referenceImageBase64 === "string" ? body.referenceImageBase64 : undefined;
        let referenceImageDataUrl =
          typeof body.referenceImageDataUrl === "string" ? body.referenceImageDataUrl : undefined;
        const referenceIds = Array.isArray(body.referenceIds)
          ? body.referenceIds.filter((id): id is string => typeof id === "string" && !!id.trim())
          : [];
        if (referenceIds.length > 7) {
          send(
            res,
            400,
            apiError("invalid", "At most 7 reference photos are allowed (spec §15.7)"),
          );
          return;
        }
        if (mode === "video") {
          const preset = (workflowPreset || "").trim();
          const knownVideo =
            !preset ||
            preset === "wan-video" ||
            preset === "minimax-h3" ||
            preset === "face-swap-video" ||
            preset.startsWith("wan-video") ||
            preset.startsWith("minimax");
          const providerOk = provider === "comfyui" || provider === "xai";
          if (!providerOk || !knownVideo) {
            send(
              res,
              400,
              apiError("video_preset_unavailable", "Video preset is not available for this provider"),
            );
            return;
          }
          if (provider === "xai" && !endpoint) {
            send(
              res,
              400,
              apiError("video_preset_unavailable", "xAI video endpoint is not configured"),
            );
            return;
          }
        }
        const activeProfileId = ctx.session.active_profile_id;
        const mounts = db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ?`)
          .all(activeProfileId) as { catalog_id: string }[];
        const catalogIds = mounts.map((m) => m.catalog_id);
        const editReferenceImagesBase64: string[] = [];
        async function loadFileBase64(fileId: string): Promise<string | null> {
          for (const m of mounts) {
            const upstream = await workers.catalogue(
              `/media/${fileId}?catalogId=${encodeURIComponent(m.catalog_id)}&variant=original&profileId=${encodeURIComponent(activeProfileId)}`,
            );
            if (upstream.status === 404) {
              await upstream.body?.cancel().catch(() => undefined);
              continue;
            }
            if (!upstream.ok) continue;
            return Buffer.from(await upstream.arrayBuffer()).toString("base64");
          }
          return null;
        }
        if (!referenceImageBase64 && !referenceImageDataUrl && referenceIds.length) {
          const first = await loadFileBase64(referenceIds[0]!);
          if (first) referenceImageBase64 = first;
          // Local Comfy likeness: extra refs fill edit/identity slots (cap already enforced).
          if (provider === "comfyui" && mode === "image") {
            for (const id of referenceIds.slice(1, 7)) {
              const b64 = await loadFileBase64(id);
              if (b64) editReferenceImagesBase64.push(b64);
            }
          }
        }

        const action = body.action === "enhance" || body.action === "swap" ? body.action : undefined;
        let enhanceSwap: Awaited<ReturnType<typeof resolveEnhanceOrSwapPayload>> | null = null;
        if (action) {
          const sources = Array.isArray(body.sources)
            ? (body.sources as Array<{ fileId?: string; instruction?: string; faceId?: string }>)
            : undefined;
          enhanceSwap = await resolveEnhanceOrSwapPayload({
            workers,
            profileId: ctx.session.active_profile_id,
            catalogIds,
            action,
            primaryFileId:
              typeof body.primaryFileId === "string"
                ? body.primaryFileId
                : typeof body.sourceFileId === "string"
                  ? body.sourceFileId
                  : referenceIds[0],
            sources,
            faceFileId: typeof body.faceFileId === "string" ? body.faceFileId : undefined,
            faceId: typeof body.faceId === "string" ? body.faceId : undefined,
            prompt: typeof body.prompt === "string" ? body.prompt : undefined,
            mode,
          });
          if (!enhanceSwap.ok) {
            send(res, 400, apiError("invalid", enhanceSwap.message));
            return;
          }
        }

        const resolvedMode = enhanceSwap?.ok ? enhanceSwap.mode : mode;
        const r = await workers.ai("/jobs/generate", {
          method: "POST",
          body: JSON.stringify({
            ...body,
            mode: resolvedMode,
            profileId: ctx.session.active_profile_id,
            provider: typeof body.provider === "string" ? body.provider : provider,
            endpoint: typeof body.endpoint === "string" && body.endpoint ? body.endpoint : endpoint,
            model: typeof body.model === "string" && body.model ? body.model : model,
            workflowPreset: enhanceSwap?.ok ? enhanceSwap.workflowPreset : workflowPreset,
            customWorkflowPath: enhanceSwap?.ok
              ? undefined
              : typeof body.customWorkflowPath === "string" && body.customWorkflowPath.trim()
                ? body.customWorkflowPath.trim()
                : customWorkflowPath,
            nodeMapping:
              body.nodeMapping && typeof body.nodeMapping === "object"
                ? (body.nodeMapping as Record<string, string>)
                : nodeMapping,
            checkpoint: enhanceSwap?.ok
              ? undefined
              : typeof body.checkpoint === "string" && body.checkpoint
                ? body.checkpoint
                : checkpoint,
            referenceCheckpoint:
              resolvedMode === "video" && !enhanceSwap?.ok
                ? String(settings.comfyVideoReferenceCheckpoint || "").trim() || undefined
                : undefined,
            clipName:
              resolvedMode === "video" && !enhanceSwap?.ok
                ? String(settings.comfyVideoClip || "").trim() || undefined
                : undefined,
            vaeName:
              resolvedMode === "video" && !enhanceSwap?.ok
                ? String(settings.comfyVideoVae || "").trim() || undefined
                : undefined,
            clipVisionName:
              resolvedMode === "video" && !enhanceSwap?.ok
                ? String(settings.comfyVideoClipVision || "").trim() || undefined
                : undefined,
            durationSeconds:
              typeof body.durationSeconds === "number"
                ? body.durationSeconds
                : resolvedMode === "video" && !enhanceSwap?.ok
                  ? 5
                  : undefined,
            referenceImageBase64: enhanceSwap?.ok ? undefined : referenceImageBase64,
            referenceImageDataUrl: enhanceSwap?.ok ? undefined : referenceImageDataUrl,
            prompt: enhanceSwap?.ok ? enhanceSwap.prompt : body.prompt,
            size: enhanceSwap?.ok && enhanceSwap.size ? enhanceSwap.size : body.size,
            omitCheckpoint: enhanceSwap?.ok ? true : undefined,
            editReferenceImagesBase64: enhanceSwap?.ok
              ? enhanceSwap.editReferenceImagesBase64
              : editReferenceImagesBase64.length
                ? editReferenceImagesBase64
                : undefined,
            faceSwapTargetBase64: enhanceSwap?.ok ? enhanceSwap.faceSwapTargetBase64 : undefined,
            faceSwapTargetName: enhanceSwap?.ok ? enhanceSwap.faceSwapTargetName : undefined,
            faceSwapSourceBase64: enhanceSwap?.ok ? enhanceSwap.faceSwapSourceBase64 : undefined,
            faceSwapSourceName: enhanceSwap?.ok ? enhanceSwap.faceSwapSourceName : undefined,
            apiKey,
          }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/ai/generate/save") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as {
          url?: string;
          prompt?: string;
          locationId?: string;
          fileName?: string;
        };
        const result = await saveGeneratedPreview({
          db,
          workers,
          profileId: ctx.session.active_profile_id,
          body,
        });
        if (!result.ok) {
          send(res, result.status, apiError(result.code, result.message));
          return;
        }
        send(res, 200, {
          ok: true,
          fileId: result.fileId,
          uploadId: result.uploadId,
          locationId: result.locationId,
          relativePath: result.relativePath,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/assistant/chat") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        await handleAssistantChat({ req, res, db, workers, session: ctx.session, dataDir });
        return;
      }

      if (req.method === "POST" && pathname === "/api/assistant/confirm") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        await handleAssistantConfirm({ req, res, db, workers, session: ctx.session });
        return;
      }

      if (req.method === "GET" && pathname === "/api/tasks") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const [c, a] = await Promise.all([
          workers.catalogue("/tasks").catch(() => null),
          workers.ai("/tasks").catch(() => null),
        ]);
        const ct = c ? ((await c.json()) as { tasks?: unknown[] }).tasks || [] : [];
        const at = a ? ((await a.json()) as { tasks?: unknown[] }).tasks || [] : [];
        send(res, 200, { tasks: [...ct, ...at] });
        return;
      }

      if (req.method === "GET" && pathname === "/api/people") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const r = await workers.catalogue("/people", {
          method: "POST",
          body: JSON.stringify({ profileId: ctx.session.active_profile_id, action: "list" }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/people") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as {
          name?: string;
          action?: string;
          id?: string;
          sourceId?: string;
          targetId?: string;
          faceId?: string;
        };
        const r = await workers.catalogue("/people", {
          method: "POST",
          body: JSON.stringify({
            profileId: ctx.session.active_profile_id,
            action: body.action || "create",
            name: body.name,
            id: body.id,
            sourceId: body.sourceId,
            targetId: body.targetId,
            faceId: body.faceId,
          }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "GET" && pathname === "/api/review/faces") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const filter = url.searchParams.get("filter") || "unassigned";
        const r = await workers.catalogue(
          `/review/faces?profileId=${encodeURIComponent(ctx.session.active_profile_id)}&filter=${encodeURIComponent(filter)}`,
        );
        send(res, r.status, await r.json().catch(() => ({ faces: [] })));
        return;
      }

      if (req.method === "GET" && pathname === "/api/profile/settings") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        send(
          res,
          200,
          scrubProfileSettingsForClient(loadProfileSettings(db, ctx.session.active_profile_id)),
        );
        return;
      }

      if (req.method === "POST" && pathname === "/api/profile/settings") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as Record<string, unknown>;
        const analyzeBody: Record<string, unknown> = {};
        const profileBody: Record<string, unknown> = {};
        // Write-only plain secret keys belong to the analyze config when their pointer variant is an
        // analyze key — route them there so applyAnalyzeWriteOnlySecrets persists the secret pointer
        // into deployment settings (not the profile row, which would strip orphaned pointers).
        const isAnalyzeWriteOnlySecret = (key: string): boolean => {
          const ptr = WRITE_ONLY_API_KEYS[key];
          return Boolean(ptr && isAnalyzeSettingKey(ptr));
        };
        for (const [key, value] of Object.entries(body)) {
          if (isAnalyzeSettingKey(key) || isAnalyzeWriteOnlySecret(key)) analyzeBody[key] = value;
          else profileBody[key] = value;
        }
        if (Object.keys(analyzeBody).length) {
          const analyzeMerged = { ...loadAnalyzeSettings(db), ...analyzeBody };
          applyAnalyzeWriteOnlySecrets(db, dataDir, analyzeMerged, body);
          patchAnalyzeSettings(db, analyzeMerged);
        }
        const row = db
          .prepare(`SELECT json FROM profile_setting WHERE profile_id = ?`)
          .get(ctx.session.active_profile_id) as { json: string } | undefined;
        const merged: Record<string, unknown> = stripAnalyzeSettings({
          ...(row ? JSON.parse(row.json) : defaultProfileSettings()),
          ...profileBody,
        });
        applyWriteOnlySecrets(db, dataDir, merged, profileBody);
        // Never persist analyze keys on the profile row.
        const profileOnly = stripAnalyzeSettings(merged);
        db.prepare(
          `INSERT INTO profile_setting(profile_id, json) VALUES (?, ?)
           ON CONFLICT(profile_id) DO UPDATE SET json = excluded.json`,
        ).run(ctx.session.active_profile_id, JSON.stringify(profileOnly));
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/api/cache/clear") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as { category?: string; locationId?: string };
        let catalogId: string | undefined;
        if (body.locationId) {
          catalogId = (
            db
              .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
              .get(body.locationId, ctx.session.active_profile_id) as { catalog_id: string } | undefined
          )?.catalog_id;
        }
        if (!catalogId) {
          catalogId = (
            db
              .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ? LIMIT 1`)
              .get(ctx.session.active_profile_id) as { catalog_id: string } | undefined
          )?.catalog_id;
        }
        const r = await workers.catalogue("/cache/clear", {
          method: "POST",
          body: JSON.stringify({
            catalogId,
            category: body.category || "thumbnails",
          }),
        });
        send(res, r.status, await r.json().catch(() => ({ ok: true })));
        return;
      }

      if (req.method === "POST" && pathname === "/api/diagnostics/bundle") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const [c, a] = await Promise.all([
          workers.catalogue("/tasks").catch(() => null),
          workers.ai("/tasks").catch(() => null),
        ]);
        const ct = c ? ((await c.json()) as { tasks?: import("@mediamaster/shared").TaskProgress[] }).tasks || [] : [];
        const at = a ? ((await a.json()) as { tasks?: import("@mediamaster/shared").TaskProgress[] }).tasks || [] : [];
        const taskErrors = collectRecentTaskErrors([...ct, ...at]);
        const settings = loadProfileSettings(db, ctx.session.active_profile_id);
        const payload = buildDiagnosticsBundlePayload({
          profileId: ctx.session.active_profile_id,
          settings,
          taskErrors,
        });
        const out = writeDiagnosticsBundle(dataDir, payload);
        send(res, 200, { path: out });
        return;
      }

      if (req.method === "POST" && pathname === "/api/catalog/backup") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as { outDir?: string };
        const out = exportCatalogBackup(dataDir, typeof body.outDir === "string" ? body.outDir : undefined);
        send(res, 200, { path: out });
        return;
      }

      if (req.method === "POST" && pathname === "/api/catalog/restore") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as { path?: string; confirm?: boolean };
        if (!body.path?.trim()) {
          send(res, 400, apiError("invalid", "path required"));
          return;
        }
        try {
          const result = restoreCatalogBackup(dataDir, body.path, body.confirm === true);
          send(res, 200, result);
        } catch (e) {
          if (e instanceof CatalogBackupError) {
            send(res, 400, apiError("invalid", e.message));
            return;
          }
          throw e;
        }
        return;
      }

      if (req.method === "POST" && pathname === "/api/geocode") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as { locationId?: string; baseUrl?: string };
        let catalogId: string | undefined;
        if (body.locationId) {
          catalogId = (
            db
              .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
              .get(body.locationId, ctx.session.active_profile_id) as
              | { catalog_id: string }
              | undefined
          )?.catalog_id;
        }
        if (!catalogId) {
          catalogId = (
            db
              .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ? LIMIT 1`)
              .get(ctx.session.active_profile_id) as { catalog_id: string } | undefined
          )?.catalog_id;
        }
        if (!catalogId) {
          send(res, 400, apiError("invalid", "No library location to geocode"));
          return;
        }
        const settingsRow = db
          .prepare(`SELECT json FROM profile_setting WHERE profile_id = ?`)
          .get(ctx.session.active_profile_id) as { json: string } | undefined;
        const settings = settingsRow ? (JSON.parse(settingsRow.json) as Record<string, unknown>) : {};
        const r = await workers.catalogue("/jobs/geocode", {
          method: "POST",
          body: JSON.stringify({
            catalogId,
            profileId: ctx.session.active_profile_id,
            baseUrl: body.baseUrl || settings.nominatimBaseUrl,
          }),
        });
        send(res, r.status, await r.json());
        return;
      }

      if (req.method === "POST" && pathname === "/api/items/embed") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("forbidden", "Viewers cannot embed"));
          return;
        }
        const body = (await readJson(req)) as { fileIds?: string[]; writeGps?: boolean };
        const r = await workers.catalogue("/items/embed", {
          method: "POST",
          body: JSON.stringify({
            profileId: ctx.session.active_profile_id,
            fileIds: body.fileIds || [],
            writeGps: !!body.writeGps,
          }),
        });
        send(res, r.status, await r.json().catch(() => ({ results: [] })));
        return;
      }

      if (req.method === "POST" && pathname === "/api/locations/backup") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        if (toSessionResponse(db, ctx.session).role === "viewer") {
          send(res, 403, apiError("forbidden", "Viewers cannot add backups"));
          return;
        }
        const body = (await readJson(req)) as { path?: string; label?: string };
        if (!body.path) {
          send(res, 400, apiError("invalid", "path required"));
          return;
        }
        const r = await workers.catalogue("/catalogs/ensure-backup", {
          method: "POST",
          body: JSON.stringify({
            path: body.path,
            label: body.label,
            profileId: ctx.session.active_profile_id,
          }),
        });
        const data = (await r.json()) as {
          catalogId?: string;
          kind?: string;
          locked?: boolean;
          reused?: boolean;
          label?: string;
          task?: unknown;
          error?: { message?: string };
        };
        if (!r.ok || !data.catalogId) {
          send(res, r.status || 400, data);
          return;
        }
        const locationId = newId();
        const label = body.label || data.label || path.basename(body.path);
        const labelCustomized = body.label?.trim() ? 1 : 0;
        db.prepare(
          `INSERT INTO profile_mount(id, profile_id, catalog_id, label, label_customized, sort_order, root_path, kind, offline)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'backup', 0)`,
        ).run(
          locationId,
          ctx.session.active_profile_id,
          data.catalogId,
          label,
          labelCustomized,
          Date.now(),
          body.path,
        );
        send(res, 200, {
          locationId,
          kind: data.kind,
          locked: !!data.locked,
          task: data.task ?? null,
        });
        return;
      }

      // SPA static assets when client is built
      if (req.method === "GET" && !pathname.startsWith("/api") && !pathname.startsWith("/internal")) {
        const rel = pathname === "/" ? "/index.html" : pathname;
        const filePath = path.join(clientDist, rel);
        if (filePath.startsWith(clientDist) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          const types: Record<string, string> = {
            ".html": "text/html",
            ".js": "text/javascript",
            ".css": "text/css",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".jpg": "image/jpeg",
          };
          res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
          fs.createReadStream(filePath).pipe(res);
          return;
        }
        const index = path.join(clientDist, "index.html");
        if (fs.existsSync(index)) {
          res.writeHead(200, { "Content-Type": "text/html" });
          fs.createReadStream(index).pipe(res);
          return;
        }
        send(res, 200, {
          name: "MediaMaster gateway",
          health: "/api/health",
          session: "/api/session",
          hint: "Build @mediamaster/client or run Vite on :5173",
        });
        return;
      }

      send(res, 404, apiError("not_found", `No route ${pathname}`));
    } catch (e) {
      console.error(e);
      if (res.headersSent) {
        res.destroy();
        return;
      }
      send(res, 500, apiError("invalid", e instanceof Error ? e.message : "error"));
    }
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  return server;
}

type MountRow = {
  id: string;
  profile_id: string;
  catalog_id: string;
  label: string;
  label_customized: number;
  sort_order: number;
  parent_mount_id: string | null;
  root_path: string;
  kind: string;
  offline: number;
};

function isUniqueConstraintError(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    "code" in e &&
    (e as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE"
  );
}

async function reconcileMountRefcounts(db: DeploymentDb, workers: WorkerClient): Promise<void> {
  const rows = db
    .prepare(`SELECT catalog_id AS catalogId, COUNT(*) AS mountCount FROM profile_mount GROUP BY catalog_id`)
    .all() as Array<{ catalogId: string; mountCount: number }>;
  await workers.catalogue("/catalogs/reconcile-mount-counts", {
    method: "POST",
    body: JSON.stringify({ counts: rows }),
  });
}

async function collapseDuplicateMounts(
  db: DeploymentDb,
  workers: WorkerClient,
  profileId: string,
): Promise<void> {
  const groups = db
    .prepare(
      `SELECT catalog_id FROM profile_mount
       WHERE profile_id = ? GROUP BY catalog_id HAVING COUNT(*) > 1`,
    )
    .all(profileId) as { catalog_id: string }[];
  for (const group of groups) {
    const rows = db
      .prepare(
        `SELECT id FROM profile_mount
         WHERE profile_id = ? AND catalog_id = ? ORDER BY sort_order, rowid`,
      )
      .all(profileId, group.catalog_id) as { id: string }[];
    const del = db.prepare(`DELETE FROM profile_mount WHERE id = ?`);
    for (const extra of rows.slice(1)) del.run(extra.id);
  }
  const remaining = db
    .prepare(
      `SELECT COUNT(*) AS c FROM (
         SELECT 1 FROM profile_mount GROUP BY profile_id, catalog_id HAVING COUNT(*) > 1
       ) AS duplicate_groups`,
    )
    .get() as { c: number };
  if (remaining.c === 0) {
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS profile_mount_one_catalog ON profile_mount(profile_id, catalog_id)`,
    );
  }
  // Always resync catalogue refcounts — duplicate collapse alone missed inflated singles.
  await reconcileMountRefcounts(db, workers);
}

async function mountNestedBackups(
  db: DeploymentDb,
  workers: WorkerClient,
  profileId: string,
  parentMountId: string,
  folderPath: string,
): Promise<string[]> {
  const r = await workers.catalogue("/catalogs/nested-backups", {
    method: "POST",
    body: JSON.stringify({ folderPath }),
  });
  if (!r.ok) return [];
  const data = (await r.json()) as {
    nested?: Array<{ path: string; kind: string; locked: boolean; label: string }>;
  };
  const created: string[] = [];
  for (const hit of data.nested || []) {
    const ensure = await workers.catalogue("/catalogs/ensure-backup", {
      method: "POST",
      body: JSON.stringify({ path: hit.path, profileId }),
    });
    if (!ensure.ok) continue;
    const ensured = (await ensure.json()) as { catalogId?: string };
    if (!ensured.catalogId) continue;
    const existing = db
      .prepare(
        `SELECT id, label_customized FROM profile_mount WHERE profile_id = ? AND catalog_id = ?`,
      )
      .get(profileId, ensured.catalogId) as
      | { id: string; label_customized: number }
      | undefined;
    const preferredLabel = hit.label || path.basename(hit.path);
    if (existing) {
      if (!existing.label_customized && preferredLabel) {
        db.prepare(`UPDATE profile_mount SET label = ? WHERE id = ?`).run(
          preferredLabel,
          existing.id,
        );
      }
      continue;
    }
    const childId = newId();
    try {
      db.prepare(
        `INSERT INTO profile_mount(id, profile_id, catalog_id, label, label_customized, sort_order, parent_mount_id, root_path, kind, offline)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'backup', 0)`,
      ).run(
        childId,
        profileId,
        ensured.catalogId,
        preferredLabel,
        Date.now(),
        parentMountId,
        hit.path,
      );
    } catch (e) {
      // Concurrent add/rescan already created this mount — do not bump refcount.
      if (isUniqueConstraintError(e)) continue;
      throw e;
    }
    await workers.catalogue("/catalogs/mount-count", {
      method: "POST",
      body: JSON.stringify({ catalogId: ensured.catalogId, delta: 1 }),
    });
    // Index media from the newly mounted backup (unlocked / non-media kinds still safe)
    void workers.catalogue(`/catalogs/${ensured.catalogId}/rescan`, {
      method: "POST",
      body: JSON.stringify({ profileId }),
    });
    created.push(childId);
  }
  return created;
}

function restoreMount(db: DeploymentDb, mount: MountRow): void {
  db.prepare(
    `INSERT INTO profile_mount(id, profile_id, catalog_id, label, label_customized, sort_order, parent_mount_id, root_path, kind, offline)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    mount.id,
    mount.profile_id,
    mount.catalog_id,
    mount.label,
    mount.label_customized,
    mount.sort_order,
    mount.parent_mount_id,
    mount.root_path,
    mount.kind,
    mount.offline,
  );
}

function rangeHeaders(req: http.IncomingMessage): Record<string, string> {
  const h: Record<string, string> = {};
  if (req.headers.range) h.Range = req.headers.range;
  return h;
}
