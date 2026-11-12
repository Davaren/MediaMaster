import fs from "node:fs";
import http from "node:http";
import path from "node:path";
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

const clientDist = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../client/dist",
);
import {
  defaultProfileSettings,
  getLocalDefaultProfileId,
  getSetting,
  setSetting,
  type DeploymentDb,
} from "./db/deployment.js";
import {
  completeAuth,
  listProviders,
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
import { storeSecret, deleteSecret, readSecret } from "./secrets.js";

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

  return http.createServer(async (req, res) => {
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
        const body = (await readJson(req)) as { provider?: AuthProviderId };
        const clientKind = parseClientKind(req.headers["x-client-kind"] as string);
        if (!body.provider) {
          send(res, 400, apiError("invalid", "provider required"));
          return;
        }
        try {
          const result = startAuth(db, dataDir, body.provider, clientKind, publicBase);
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
        if (err || !code || !state) {
          res.writeHead(302, { Location: `${publicBase}/signin?error=oauth_failed` });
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
          setSessionCookie(res, sid);
          res.writeHead(302, {
            Location: `${publicBase}/browse`,
            "Set-Cookie": `mm_session=${encodeURIComponent(sid)}; Path=/; HttpOnly; SameSite=Lax`,
          });
          res.end();
        } catch {
          res.writeHead(302, { Location: `${publicBase}/signin?error=oauth_failed` });
          res.end();
        }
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
            allowList: (
              db.prepare(`SELECT id, value FROM allow_entry`).all() as {
                id: string;
                value: string;
              }[]
            ).map((r) => r.value),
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
          if (!body.value) {
            send(res, 400, apiError("invalid", "value required"));
            return;
          }
          db.prepare(`INSERT OR IGNORE INTO allow_entry(id, value) VALUES (?, ?)`).run(
            newId(),
            body.value,
          );
          send(res, 200, { ok: true });
          return;
        }
      }

      // —— Locations ——
      if (req.method === "GET" && pathname === "/api/locations") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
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
          const infoRes = await workers.catalogue(`/catalogs/${m.catalog_id}/info`);
          const info = infoRes.ok
            ? ((await infoRes.json()) as {
                mountCount: number;
                fileCount: number;
                offline: boolean;
              })
            : { mountCount: 1, fileCount: 0, offline: true };
          out.push({
            id: m.id,
            catalogId: m.catalog_id,
            label: m.label,
            path: m.root_path,
            kind: m.kind,
            offline: info.offline || !!m.offline,
            locked: false,
            sharedCatalog: info.mountCount > 1,
            otherMountCount: Math.max(0, info.mountCount - 1),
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
        const ensure = await workers.catalogue("/catalogs/ensure", {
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
          offline: boolean;
        };
        await workers.catalogue("/catalogs/mount-count", {
          method: "POST",
          body: JSON.stringify({ catalogId: ensured.catalogId, delta: 1 }),
        });
        const mountId = newId();
        const label = body.label || path.basename(ensured.rootPath) || "Library";
        db.prepare(
          `INSERT INTO profile_mount(id, profile_id, catalog_id, label, label_customized, sort_order, root_path, kind, offline)
           VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?)`,
        ).run(
          mountId,
          ctx.session.active_profile_id,
          ensured.catalogId,
          label,
          ensured.rootPath,
          body.kind || "folder",
          ensured.offline ? 1 : 0,
        );
        const scan = await workers.catalogue(`/catalogs/${ensured.catalogId}/rescan`, {
          method: "POST",
          body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
        });
        const scanBody = scan.ok ? await scan.json() : null;
        await workers.catalogue("/watch/enable", {
          method: "POST",
          body: JSON.stringify({
            catalogId: ensured.catalogId,
            profileId: ctx.session.active_profile_id,
          }),
        });
        sse.broadcast({ type: "profile.changed", profileId: ctx.session.active_profile_id });
        send(res, 200, {
          locationId: mountId,
          catalogId: ensured.catalogId,
          reused: ensured.reused,
          task: (scanBody as { task?: unknown } | null)?.task ?? null,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/locations/relink") {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const body = (await readJson(req)) as { locationId?: string; newPath?: string };
        const mount = db
          .prepare(`SELECT * FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(body.locationId, ctx.session.active_profile_id) as
          | { id: string; catalog_id: string }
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
        db.prepare(`UPDATE profile_mount SET root_path = ?, offline = 0 WHERE id = ?`).run(
          body.newPath,
          mount.id,
        );
        send(res, 200, await rel.json());
        return;
      }

      if (req.method === "POST" && pathname.match(/^\/api\/locations\/[^/]+\/rescan$/)) {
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
        const scan = await workers.catalogue(`/catalogs/${mount.catalog_id}/rescan`, {
          method: "POST",
          body: JSON.stringify({ profileId: ctx.session.active_profile_id }),
        });
        send(res, scan.status, await scan.json());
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
        const mount = db
          .prepare(`SELECT * FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(locationId, ctx.session.active_profile_id) as
          | { id: string; catalog_id: string }
          | undefined;
        if (!mount) {
          send(res, 404, apiError("not_found", "Location not found"));
          return;
        }
        db.prepare(`DELETE FROM profile_mount WHERE id = ?`).run(mount.id);
        const countRes = await workers.catalogue("/catalogs/mount-count", {
          method: "POST",
          body: JSON.stringify({ catalogId: mount.catalog_id, delta: -1 }),
        });
        const { mountCount } = (await countRes.json()) as { mountCount: number };
        if (mode === "purge") {
          if (mountCount > 0) {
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
          send(res, purge.status, await purge.json());
          return;
        }
        // detach / keep-caches: mount removed; caches remain unless purge
        await workers.catalogue("/watch/disable", {
          method: "POST",
          body: JSON.stringify({ catalogId: mount.catalog_id }),
        });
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
        const body = (await readJson(req)) as { filter?: Record<string, unknown> };
        const filter = body.filter ?? {};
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
        const session = toSessionResponse(db, ctx.session);
        const r = await workers.catalogue("/query", {
          method: "POST",
          body: JSON.stringify({
            catalogIds: mounts.map((m) => m.catalog_id),
            profileId: ctx.session.active_profile_id,
            filter,
            restriction: session.restriction,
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
        for (const m of mounts) {
          const r = await workers.catalogue(
            `/items/${fileId}?catalogId=${encodeURIComponent(m.catalog_id)}&profileId=${encodeURIComponent(ctx.session.active_profile_id)}&restriction=${encodeURIComponent(session.restriction)}`,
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
        const mounts = db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ?`)
          .all(ctx.session.active_profile_id) as { catalog_id: string }[];
        for (const m of mounts) {
          const upstream = await workers.catalogue(
            `/media/${fileId}?catalogId=${encodeURIComponent(m.catalog_id)}&variant=${encodeURIComponent(variant)}&profileId=${encodeURIComponent(ctx.session.active_profile_id)}`,
            { headers: rangeHeaders(req) },
          );
          if (upstream.status === 404) continue;
          res.writeHead(upstream.status, {
            "Content-Type": upstream.headers.get("Content-Type") || "application/octet-stream",
            "Content-Length": upstream.headers.get("Content-Length") || undefined,
            "Accept-Ranges": "bytes",
            "Content-Range": upstream.headers.get("Content-Range") || undefined,
            "Access-Control-Allow-Origin": "*",
          });
          const buf = Buffer.from(await upstream.arrayBuffer());
          res.end(buf);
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
        pathname.startsWith("/api/recently-deleted") ||
        pathname.startsWith("/api/search/") ||
        pathname === "/api/session/restore" ||
        pathname === "/api/tags/suggest" ||
        pathname === "/api/items" ||
        pathname === "/api/items/batch" ||
        pathname === "/api/duplicates/scan" ||
        pathname === "/api/organize/plan" ||
        pathname === "/api/organize/apply" ||
        pathname === "/api/export/library" ||
        (pathname.match(/^\/api\/items\/[^/]+$/) !== null && req.method === "PATCH") ||
        pathname.match(/^\/api\/items\/[^/]+\/(detail|edit|export|rotate|straighten|repair)$/) !==
          null ||
        pathname.match(/^\/api\/items\/[^/]+\/edit\/revert$/) !== null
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
      send(res, 500, apiError("invalid", e instanceof Error ? e.message : "error"));
    }
  });
}

function rangeHeaders(req: http.IncomingMessage): Record<string, string> {
  const h: Record<string, string> = {};
  if (req.headers.range) h.Range = req.headers.range;
  return h;
}
