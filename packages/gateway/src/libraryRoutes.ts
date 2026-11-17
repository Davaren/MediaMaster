import type http from "node:http";
import path from "node:path";
import {
  apiError,
  libraryFilter,
  newId,
  SEARCH_PRESETS,
  type QueryFilter,
  type SearchPerson,
  type SseEvent,
} from "@mediamaster/shared";
import type { DeploymentDb } from "./db/deployment.js";
import { toSessionResponse, type SessionRow } from "./session.js";
import type { SseHub } from "./sse.js";
import type { WorkerClient } from "./workers.js";

async function loadSearchPeople(
  workers: WorkerClient,
  profileId: string,
): Promise<SearchPerson[]> {
  try {
    const r = await workers.catalogue("/people", {
      method: "POST",
      body: JSON.stringify({ profileId, action: "list" }),
    });
    if (!r.ok) return [];
    const body = (await r.json()) as {
      people?: Array<{ id: string; name: string; photoCount?: number }>;
    };
    return (body.people ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      photoCount: p.photoCount ?? 0,
    }));
  } catch {
    return [];
  }
}

type Ctx = { session: SessionRow; automation: boolean };

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(data);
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

function requireEditor(db: DeploymentDb, session: SessionRow, res: http.ServerResponse): boolean {
  if (toSessionResponse(db, session).role === "viewer") {
    send(res, 403, apiError("viewer_readonly", "Viewer cannot modify library data"));
    return false;
  }
  return true;
}

export async function handleLibraryRoutes(opts: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  pathname: string;
  url: URL;
  db: DeploymentDb;
  workers: WorkerClient;
  sse: SseHub;
  ctx: Ctx;
}): Promise<boolean> {
  const { req, res, pathname, url, db, workers, ctx } = opts;
  const profileId = ctx.session.active_profile_id;
  const session = toSessionResponse(db, ctx.session);

  // Search Hub parse — MediaManager-parity NL → QueryFilter (with person resolution)
  if (req.method === "POST" && pathname === "/api/search/parse") {
    const body = (await readJson(req)) as { q?: string };
    const people = await loadSearchPeople(workers, profileId);
    const filter = libraryFilter(body.q || "", { people });
    send(res, 200, {
      filter,
      presets: SEARCH_PRESETS,
      ...(filter.personDisambiguation
        ? { personDisambiguation: filter.personDisambiguation }
        : {}),
    });
    return true;
  }
  if (req.method === "GET" && pathname === "/api/search/presets") {
    send(res, 200, { presets: SEARCH_PRESETS });
    return true;
  }

  // Session restore
  if (req.method === "GET" && pathname === "/api/session/restore") {
    const row = db
      .prepare(`SELECT browse_target, filter_json, view_mode FROM session_restore WHERE profile_id = ?`)
      .get(profileId) as
      | { browse_target: string | null; filter_json: string | null; view_mode: string | null }
      | undefined;
    send(res, 200, {
      profileId,
      browseTarget: row?.browse_target ?? null,
      filter: row?.filter_json ? JSON.parse(row.filter_json) : null,
      viewMode: row?.view_mode ?? null,
    });
    return true;
  }
  if (req.method === "POST" && pathname === "/api/session/restore") {
    const body = (await readJson(req)) as {
      browseTarget?: string;
      filter?: QueryFilter;
      viewMode?: string;
    };
    db.prepare(
      `INSERT INTO session_restore(profile_id, browse_target, filter_json, view_mode)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(profile_id) DO UPDATE SET
         browse_target = excluded.browse_target,
         filter_json = excluded.filter_json,
         view_mode = excluded.view_mode`,
    ).run(
      profileId,
      body.browseTarget ?? null,
      body.filter ? JSON.stringify(body.filter) : null,
      body.viewMode ?? null,
    );
    send(res, 200, { ok: true });
    return true;
  }

  // Stacks
  if (pathname.startsWith("/api/stacks")) {
    if (req.method === "POST" && pathname === "/api/stacks") {
      if (!requireEditor(db, ctx.session, res)) return true;
      const body = (await readJson(req)) as { fileIds?: string[] };
      const r = await workers.catalogue("/stacks", {
        method: "POST",
        body: JSON.stringify({ profileId, fileIds: body.fileIds || [] }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "GET" && pathname.startsWith("/api/stacks/")) {
      const id = pathname.split("/")[3];
      const r = await workers.catalogue(
        `/stacks/${id}?profileId=${encodeURIComponent(profileId)}`,
      );
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "POST" && pathname.match(/^\/api\/stacks\/[^/]+\/cover$/)) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const body = (await readJson(req)) as { coverFileId?: string };
      const r = await workers.catalogue(`/stacks/${id}/cover`, {
        method: "POST",
        body: JSON.stringify({ profileId, coverFileId: body.coverFileId }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "POST" && pathname.match(/^\/api\/stacks\/[^/]+\/add$/)) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const body = (await readJson(req)) as { fileIds?: string[] };
      const r = await workers.catalogue(`/stacks/${id}/add`, {
        method: "POST",
        body: JSON.stringify({ profileId, fileIds: body.fileIds || [] }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "POST" && pathname.match(/^\/api\/stacks\/[^/]+\/remove$/)) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const body = (await readJson(req)) as { fileIds?: string[] };
      const r = await workers.catalogue(`/stacks/${id}/remove`, {
        method: "POST",
        body: JSON.stringify({ profileId, fileIds: body.fileIds || [] }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "POST" && pathname.match(/^\/api\/stacks\/[^/]+\/dissolve$/)) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const r = await workers.catalogue(`/stacks/${id}/dissolve`, {
        method: "POST",
        body: JSON.stringify({ profileId }),
      });
      send(res, r.status, await r.json());
      return true;
    }
  }

  // Albums
  if (pathname.startsWith("/api/albums")) {
    if (req.method === "GET" && pathname === "/api/albums") {
      const r = await workers.catalogue(`/albums?profileId=${encodeURIComponent(profileId)}`);
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "POST" && pathname === "/api/albums") {
      if (!requireEditor(db, ctx.session, res)) return true;
      const body = (await readJson(req)) as { name?: string };
      const r = await workers.catalogue("/albums", {
        method: "POST",
        body: JSON.stringify({ profileId, name: body.name }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "PATCH" && pathname.startsWith("/api/albums/")) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const body = (await readJson(req)) as Record<string, unknown>;
      const r = await workers.catalogue(`/albums/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ profileId, ...body }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "DELETE" && pathname.startsWith("/api/albums/")) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const r = await workers.catalogue(`/albums/${id}`, {
        method: "DELETE",
        body: JSON.stringify({ profileId }),
      });
      send(res, r.status, await r.json());
      return true;
    }
  }

  if (pathname.startsWith("/api/collections")) {
    if (req.method === "GET" && pathname === "/api/collections") {
      const r = await workers.catalogue(`/collections?profileId=${encodeURIComponent(profileId)}`);
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "POST" && pathname === "/api/collections") {
      if (!requireEditor(db, ctx.session, res)) return true;
      const body = (await readJson(req)) as { name?: string };
      const r = await workers.catalogue("/collections", {
        method: "POST",
        body: JSON.stringify({ profileId, name: body.name }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "PATCH" && pathname.startsWith("/api/collections/")) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const body = (await readJson(req)) as Record<string, unknown>;
      const r = await workers.catalogue(`/collections/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ profileId, ...body }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "DELETE" && pathname.startsWith("/api/collections/")) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const r = await workers.catalogue(`/collections/${id}`, {
        method: "DELETE",
        body: JSON.stringify({ profileId }),
      });
      send(res, r.status, await r.json());
      return true;
    }
  }

  if (pathname.startsWith("/api/smart-albums")) {
    if (req.method === "GET" && pathname === "/api/smart-albums") {
      const r = await workers.catalogue(`/smart-albums?profileId=${encodeURIComponent(profileId)}`);
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "POST" && pathname === "/api/smart-albums") {
      if (!requireEditor(db, ctx.session, res)) return true;
      const body = (await readJson(req)) as { name?: string; filter?: QueryFilter };
      const r = await workers.catalogue("/smart-albums", {
        method: "POST",
        body: JSON.stringify({ profileId, name: body.name, filter: body.filter }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "PATCH" && pathname.startsWith("/api/smart-albums/")) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const body = (await readJson(req)) as Record<string, unknown>;
      const r = await workers.catalogue(`/smart-albums/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ profileId, ...body }),
      });
      send(res, r.status, await r.json());
      return true;
    }
    if (req.method === "DELETE" && pathname.startsWith("/api/smart-albums/")) {
      if (!requireEditor(db, ctx.session, res)) return true;
      const id = pathname.split("/")[3];
      const r = await workers.catalogue(`/smart-albums/${id}`, {
        method: "DELETE",
        body: JSON.stringify({ profileId }),
      });
      send(res, r.status, await r.json());
      return true;
    }
  }

  // Overlay patch
  if (req.method === "PATCH" && pathname.match(/^\/api\/items\/[^/]+$/)) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const fileId = pathname.split("/")[3];
    const body = (await readJson(req)) as Record<string, unknown>;
    const r = await workers.catalogue(`/items/${fileId}`, {
      method: "PATCH",
      body: JSON.stringify({ profileId, patch: body }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/items/batch") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { fileIds?: string[]; patch?: Record<string, unknown> };
    const r = await workers.catalogue("/items/batch", {
      method: "POST",
      body: JSON.stringify({ profileId, fileIds: body.fileIds, patch: body.patch }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname === "/api/tags/suggest") {
    const prefix = url.searchParams.get("prefix") || "";
    const r = await workers.catalogue(
      `/tags/suggest?profileId=${encodeURIComponent(profileId)}&prefix=${encodeURIComponent(prefix)}`,
    );
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/items\/[^/]+\/detail$/)) {
    const fileId = pathname.split("/")[3];
    const mounts = db
      .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ?`)
      .all(profileId) as { catalog_id: string }[];
    for (const m of mounts) {
      const r = await workers.catalogue(
        `/items/${fileId}/detail?catalogId=${encodeURIComponent(m.catalog_id)}&profileId=${encodeURIComponent(profileId)}&restriction=${encodeURIComponent(session.restriction)}`,
      );
      if (r.ok) {
        send(res, 200, await r.json());
        return true;
      }
    }
    send(res, 404, apiError("not_found", "Item not found"));
    return true;
  }

  // Trash
  if (req.method === "DELETE" && pathname === "/api/items") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as {
      items?: Array<{ catalogId: string; fileId: string }>;
      ids?: string[];
    };
    let items = body.items;
    if (!items && body.ids) {
      // resolve catalog ids
      const mounts = db
        .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ?`)
        .all(profileId) as { catalog_id: string }[];
      items = [];
      for (const id of body.ids) {
        for (const m of mounts) {
          const check = await workers.catalogue(
            `/items/${id}?catalogId=${encodeURIComponent(m.catalog_id)}&profileId=${encodeURIComponent(profileId)}&restriction=${encodeURIComponent(session.restriction)}`,
          );
          if (check.ok) {
            items.push({ catalogId: m.catalog_id, fileId: id });
            break;
          }
        }
      }
    }
    const r = await workers.catalogue("/trash", {
      method: "POST",
      body: JSON.stringify({ profileId, items: items || [] }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname === "/api/recently-deleted") {
    const r = await workers.catalogue(
      `/recently-deleted?profileId=${encodeURIComponent(profileId)}`,
    );
    send(res, r.status, await r.json());
    return true;
  }
  if (req.method === "POST" && pathname.match(/^\/api\/recently-deleted\/[^/]+\/restore$/)) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const id = pathname.split("/")[3];
    const r = await workers.catalogue(`/recently-deleted/${id}/restore`, {
      method: "POST",
      body: JSON.stringify({ profileId }),
    });
    send(res, r.status, await r.json());
    return true;
  }
  if (req.method === "DELETE" && pathname.match(/^\/api\/recently-deleted\/[^/]+$/)) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const id = pathname.split("/")[3];
    const r = await workers.catalogue(`/recently-deleted/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ profileId }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  // Editor
  if (req.method === "GET" && pathname.match(/^\/api\/items\/[^/]+\/edit$/)) {
    const fileId = pathname.split("/")[3];
    const r = await workers.catalogue(
      `/items/${fileId}/edit?profileId=${encodeURIComponent(profileId)}`,
    );
    send(res, r.status, await r.json());
    return true;
  }
  if (req.method === "PUT" && pathname.match(/^\/api\/items\/[^/]+\/edit$/)) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const fileId = pathname.split("/")[3];
    const body = (await readJson(req)) as { document?: unknown };
    const r = await workers.catalogue(`/items/${fileId}/edit`, {
      method: "PUT",
      body: JSON.stringify({ profileId, document: body.document }),
    });
    send(res, r.status, await r.json());
    return true;
  }
  if (req.method === "POST" && pathname.match(/^\/api\/items\/[^/]+\/edit\/revert$/)) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const fileId = pathname.split("/")[3];
    const r = await workers.catalogue(`/items/${fileId}/edit/revert`, {
      method: "POST",
      body: JSON.stringify({ profileId }),
    });
    send(res, r.status, await r.json());
    return true;
  }
  if (req.method === "POST" && pathname.match(/^\/api\/items\/[^/]+\/export$/)) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const fileId = pathname.split("/")[3];
    const body = (await readJson(req)) as {
      catalogId?: string;
      mode?: string;
      format?: "jpeg" | "png" | "webp";
      quality?: number;
    };
    const r = await workers.catalogue(`/items/${fileId}/export`, {
      method: "POST",
      body: JSON.stringify({
        profileId,
        catalogId: body.catalogId,
        mode: body.mode,
        format: body.format,
        quality: body.quality,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }
  if (req.method === "POST" && pathname.match(/^\/api\/items\/[^/]+\/(rotate|straighten|repair)$/)) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const fileId = pathname.split("/")[3];
    const action = pathname.split("/")[4];
    const body = (await readJson(req)) as Record<string, unknown>;
    const r = await workers.catalogue(`/items/${fileId}/${action}`, {
      method: "POST",
      body: JSON.stringify({ profileId, ...body }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname.match(/^\/api\/items\/[^/]+\/similar$/)) {
    const fileId = pathname.split("/")[3];
    const body = (await readJson(req)) as { catalogId?: string };
    let catalogId = body.catalogId;
    if (!catalogId) {
      const mount = db
        .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ? LIMIT 1`)
        .get(profileId) as { catalog_id: string } | undefined;
      catalogId = mount?.catalog_id;
    }
    if (!catalogId) {
      send(res, 404, apiError("not_found", "No catalog"));
      return true;
    }
    const r = await workers.catalogue(`/items/${fileId}/similar`, {
      method: "POST",
      body: JSON.stringify({ catalogId }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/duplicates/scan") {
    const body = (await readJson(req)) as {
      locationId?: string;
      similar?: boolean;
      threshold?: number;
      keepMode?: "largest" | "oldest" | "newest";
    };
    const mount = body.locationId
      ? (db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(body.locationId, profileId) as { catalog_id: string } | undefined)
      : (db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ? LIMIT 1`)
          .get(profileId) as { catalog_id: string } | undefined);
    if (!mount) {
      send(res, 404, apiError("not_found", "No location"));
      return true;
    }
    const r = await workers.catalogue("/duplicates/scan", {
      method: "POST",
      body: JSON.stringify({
        catalogId: mount.catalog_id,
        similar: body.similar,
        threshold: body.threshold,
        keepMode: body.keepMode,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/organize/plan") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { locationId?: string; mode?: string };
    const mount = db
      .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
      .get(body.locationId, profileId) as { catalog_id: string } | undefined;
    if (!mount) {
      send(res, 404, apiError("not_found", "Location not found"));
      return true;
    }
    const r = await workers.catalogue("/organize/plan", {
      method: "POST",
      body: JSON.stringify({ catalogId: mount.catalog_id, mode: body.mode || "year-month" }),
    });
    send(res, r.status, await r.json());
    return true;
  }
  if (req.method === "POST" && pathname === "/api/organize/apply") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { locationId?: string; plan?: unknown };
    const mount = db
      .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
      .get(body.locationId, profileId) as { catalog_id: string } | undefined;
    if (!mount) {
      send(res, 404, apiError("not_found", "Location not found"));
      return true;
    }
    const r = await workers.catalogue("/organize/apply", {
      method: "POST",
      body: JSON.stringify({ profileId, catalogId: mount.catalog_id, plan: body.plan }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/organize/send-copy/plan") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as {
      locationId?: string;
      fileIds?: string[];
      destRelative?: string;
      mode?: "move" | "copy";
    };
    if (!body.locationId || !body.fileIds?.length || !body.destRelative) {
      send(res, 400, apiError("invalid", "locationId, fileIds, destRelative required"));
      return true;
    }
    const destMount = db
      .prepare(`SELECT catalog_id, root_path, kind FROM profile_mount WHERE id = ? AND profile_id = ?`)
      .get(body.locationId, profileId) as
      | { catalog_id: string; root_path: string; kind: string }
      | undefined;
    if (!destMount) {
      send(res, 404, apiError("not_found", "Location not found"));
      return true;
    }
    const mounts = db
      .prepare(
        `SELECT catalog_id, root_path, kind FROM profile_mount WHERE profile_id = ?`,
      )
      .all(profileId) as Array<{ catalog_id: string; root_path: string; kind: string }>;
    const r = await workers.catalogue("/organize/send-copy/plan", {
      method: "POST",
      body: JSON.stringify({
        profileId,
        mounts: mounts.map((m) => ({
          catalogId: m.catalog_id,
          rootPath: m.root_path,
          kind: m.kind,
        })),
        fileIds: body.fileIds,
        destCatalogId: destMount.catalog_id,
        destRelative: body.destRelative,
        mode: body.mode || "copy",
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/organize/send-copy/apply") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { locationId?: string; plan?: unknown };
    const destMount = db
      .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
      .get(body.locationId, profileId) as { catalog_id: string } | undefined;
    if (!destMount || !body.plan) {
      send(res, 400, apiError("invalid", "locationId and plan required"));
      return true;
    }
    const r = await workers.catalogue("/organize/send-copy/apply", {
      method: "POST",
      body: JSON.stringify({
        profileId,
        destCatalogId: destMount.catalog_id,
        plan: body.plan,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/organize/empty-folders") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { locationId?: string; action?: "list" | "remove"; paths?: string[] };
    const mount = db
      .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
      .get(body.locationId, profileId) as { catalog_id: string } | undefined;
    if (!mount) {
      send(res, 404, apiError("not_found", "Location not found"));
      return true;
    }
    const r = await workers.catalogue("/organize/empty-folders", {
      method: "POST",
      body: JSON.stringify({
        catalogId: mount.catalog_id,
        action: body.action || "list",
        paths: body.paths,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/jobs/repair-scan") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { locationId?: string };
    const mount = db
      .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
      .get(body.locationId, profileId) as { catalog_id: string } | undefined;
    if (!mount) {
      send(res, 404, apiError("not_found", "Location not found"));
      return true;
    }
    const r = await workers.catalogue("/jobs/repair-scan", {
      method: "POST",
      body: JSON.stringify({ catalogId: mount.catalog_id, profileId }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/jobs/straighten") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { locationId?: string; degrees?: number; fileIds?: string[] };
    const mount = db
      .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
      .get(body.locationId, profileId) as { catalog_id: string } | undefined;
    if (!mount || !body.fileIds?.length) {
      send(res, 400, apiError("invalid", "locationId and fileIds required"));
      return true;
    }
    const r = await workers.catalogue("/jobs/straighten", {
      method: "POST",
      body: JSON.stringify({
        catalogId: mount.catalog_id,
        profileId,
        degrees: body.degrees,
        fileIds: body.fileIds,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/items\/[^/]+\/faces$/)) {
    const fileId = pathname.split("/")[3];
    const r = await workers.catalogue(
      `/items/${fileId}/faces?profileId=${encodeURIComponent(profileId)}`,
    );
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/items\/[^/]+\/person-tags$/)) {
    const fileId = pathname.split("/")[3];
    const r = await workers.catalogue(
      `/items/${fileId}/person-tags?profileId=${encodeURIComponent(profileId)}`,
    );
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/person-tags") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as {
      fileId?: string;
      personId?: string;
      action?: "tag" | "untag";
    };
    if (!body.fileId || !body.personId) {
      send(res, 400, apiError("invalid", "fileId and personId required"));
      return true;
    }
    const r = await workers.catalogue("/person-tags", {
      method: "POST",
      body: JSON.stringify({
        profileId,
        fileId: body.fileId,
        personId: body.personId,
        action: body.action === "untag" ? "untag" : "tag",
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/people\/[^/]+\/reference-photos$/)) {
    const personId = pathname.split("/")[3];
    const excludeFileId = url.searchParams.get("excludeFileId");
    const qs = new URLSearchParams({ profileId });
    if (excludeFileId) qs.set("excludeFileId", excludeFileId);
    const r = await workers.catalogue(`/people/${personId}/reference-photos?${qs.toString()}`);
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/people\/[^/]+\/photos$/)) {
    const personId = pathname.split("/")[3];
    const qs = new URLSearchParams({ profileId });
    const limit = url.searchParams.get("limit");
    const offset = url.searchParams.get("offset");
    const sort = url.searchParams.get("sort");
    if (limit) qs.set("limit", limit);
    if (offset) qs.set("offset", offset);
    if (sort) qs.set("sort", sort);
    const r = await workers.catalogue(`/people/${personId}/photos?${qs.toString()}`);
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/people\/[^/]+\/faces$/)) {
    const personId = pathname.split("/")[3];
    const r = await workers.catalogue(
      `/people/${personId}/faces?profileId=${encodeURIComponent(profileId)}`,
    );
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/people\/[^/]+\/similar-faces$/)) {
    const personId = pathname.split("/")[3];
    const qs = new URLSearchParams({ profileId });
    const limit = url.searchParams.get("limit");
    if (limit) qs.set("limit", limit);
    const r = await workers.catalogue(`/people/${personId}/similar-faces?${qs.toString()}`);
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/people\/[^/]+\/avatar$/)) {
    const personId = pathname.split("/")[3];
    const upstream = await workers.catalogue(
      `/people/${personId}/avatar?profileId=${encodeURIComponent(profileId)}`,
    );
    if (!upstream.ok) {
      send(
        res,
        upstream.status,
        await upstream.json().catch(() => apiError("not_found", "Person avatar not found")),
      );
      return true;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(200, {
      "Content-Type": upstream.headers.get("content-type") || "image/jpeg",
      "Content-Length": buf.length,
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "private, max-age=3600",
    });
    res.end(buf);
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/faces\/[^/]+\/crop$/)) {
    const faceId = pathname.split("/")[3];
    const upstream = await workers.catalogue(
      `/faces/${faceId}/crop?profileId=${encodeURIComponent(profileId)}`,
    );
    if (!upstream.ok) {
      send(res, upstream.status, await upstream.json().catch(() => apiError("not_found", "Face crop not found")));
      return true;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(200, {
      "Content-Type": upstream.headers.get("content-type") || "image/jpeg",
      "Content-Length": buf.length,
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "private, max-age=3600",
    });
    res.end(buf);
    return true;
  }

  if (req.method === "GET" && pathname.match(/^\/api\/people\/[^/]+\/character-sheets$/)) {
    const personId = pathname.split("/")[3];
    const r = await workers.catalogue(
      `/people/${personId}/character-sheets?profileId=${encodeURIComponent(profileId)}`,
    );
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname.match(/^\/api\/people\/[^/]+\/character-sheets$/)) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const personId = pathname.split("/")[3];
    const body = (await readJson(req)) as Record<string, unknown> & { locationId?: string };
    let catalogId: string | undefined;
    if (body.locationId) {
      const mount = db
        .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
        .get(body.locationId, profileId) as { catalog_id: string } | undefined;
      catalogId = mount?.catalog_id;
    } else {
      const first = db
        .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ? LIMIT 1`)
        .get(profileId) as { catalog_id: string } | undefined;
      catalogId = first?.catalog_id;
    }
    const r = await workers.catalogue(`/people/${personId}/character-sheets`, {
      method: "POST",
      body: JSON.stringify({ profileId, catalogId, ...body }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  const faceAssignMatch = pathname.match(/^\/api\/faces\/([^/]+)\/assign$/);
  if (req.method === "POST" && faceAssignMatch) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const faceId = decodeURIComponent(faceAssignMatch[1]);
    const body = (await readJson(req)) as { personId?: string };
    if (!body.personId) {
      send(res, 400, apiError("invalid", "personId required"));
      return true;
    }
    const r = await workers.catalogue("/faces/assign", {
      method: "POST",
      body: JSON.stringify({ profileId, faceId, personId: body.personId }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  const faceRejectMatch = pathname.match(/^\/api\/faces\/([^/]+)\/reject$/);
  if (req.method === "POST" && faceRejectMatch) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const faceId = decodeURIComponent(faceRejectMatch[1]);
    const body = (await readJson(req)) as { personId?: string };
    if (!body.personId) {
      send(res, 400, apiError("invalid", "personId required"));
      return true;
    }
    const r = await workers.catalogue("/faces/reject", {
      method: "POST",
      body: JSON.stringify({ profileId, faceId, personId: body.personId }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  const faceUnassignMatch = pathname.match(/^\/api\/faces\/([^/]+)\/unassign$/);
  if (req.method === "POST" && faceUnassignMatch) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const faceId = decodeURIComponent(faceUnassignMatch[1]);
    const r = await workers.catalogue("/faces/unassign", {
      method: "POST",
      body: JSON.stringify({ profileId, faceId }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  const faceMatchesMatch = pathname.match(/^\/api\/faces\/([^/]+)\/matches$/);
  if (req.method === "GET" && faceMatchesMatch) {
    const faceId = decodeURIComponent(faceMatchesMatch[1]);
    const r = await workers.catalogue(
      `/faces/${encodeURIComponent(faceId)}/matches?profileId=${encodeURIComponent(profileId)}`,
    );
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/faces/manual") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as {
      catalogId?: string;
      locationId?: string;
      fileId?: string;
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      personId?: string | null;
      embeddingBase64?: string | null;
    };
    let catalogId = body.catalogId;
    if (!catalogId && body.locationId) {
      catalogId = (
        db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(body.locationId, profileId) as { catalog_id: string } | undefined
      )?.catalog_id;
    }
    if (!catalogId) {
      catalogId = (
        db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ? LIMIT 1`)
          .get(profileId) as { catalog_id: string } | undefined
      )?.catalog_id;
    }
    if (!catalogId || !body.fileId || body.x == null || body.y == null || body.w == null || body.h == null) {
      send(res, 400, apiError("invalid", "catalog, fileId, and box required"));
      return true;
    }
    const r = await workers.catalogue("/faces/manual", {
      method: "POST",
      body: JSON.stringify({
        catalogId,
        profileId,
        fileId: body.fileId,
        x: body.x,
        y: body.y,
        w: body.w,
        h: body.h,
        personId: body.personId,
        embeddingBase64: body.embeddingBase64,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/faces/delete-manual") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as {
      catalogId?: string;
      locationId?: string;
      faceId?: string;
    };
    let catalogId = body.catalogId;
    if (!catalogId && body.locationId) {
      catalogId = (
        db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(body.locationId, profileId) as { catalog_id: string } | undefined
      )?.catalog_id;
    }
    if (!catalogId) {
      catalogId = (
        db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ? LIMIT 1`)
          .get(profileId) as { catalog_id: string } | undefined
      )?.catalog_id;
    }
    if (!catalogId || !body.faceId) {
      send(res, 400, apiError("invalid", "catalog and faceId required"));
      return true;
    }
    const r = await workers.catalogue("/faces/delete-manual", {
      method: "POST",
      body: JSON.stringify({
        catalogId,
        profileId,
        faceId: body.faceId,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  const faceReviewedMatch = pathname.match(/^\/api\/faces\/([^/]+)\/reviewed$/);
  if (req.method === "POST" && faceReviewedMatch) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const faceId = decodeURIComponent(faceReviewedMatch[1]);
    const r = await workers.catalogue("/faces/reviewed", {
      method: "POST",
      body: JSON.stringify({ profileId, faceId }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  const faceIncludeMatch = pathname.match(/^\/api\/faces\/([^/]+)\/include-back$/);
  if (req.method === "POST" && faceIncludeMatch) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const faceId = decodeURIComponent(faceIncludeMatch[1]);
    const r = await workers.catalogue("/faces/include-back", {
      method: "POST",
      body: JSON.stringify({ profileId, faceId }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/tags/accept") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { fileId?: string; tag?: string };
    if (!body.fileId || !body.tag) {
      send(res, 400, apiError("invalid", "fileId and tag required"));
      return true;
    }
    const r = await workers.catalogue("/tags/accept", {
      method: "POST",
      body: JSON.stringify({ profileId, fileId: body.fileId, tag: body.tag }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/tags/dismiss") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { fileId?: string; tag?: string; catalogId?: string };
    if (!body.fileId || !body.tag) {
      send(res, 400, apiError("invalid", "fileId and tag required"));
      return true;
    }
    const r = await workers.catalogue("/tags/dismiss", {
      method: "POST",
      body: JSON.stringify({
        profileId,
        fileId: body.fileId,
        tag: body.tag,
        catalogId: body.catalogId,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/nsfw/mark-safe") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { fileId?: string; catalogId?: string };
    if (!body.fileId) {
      send(res, 400, apiError("invalid", "fileId required"));
      return true;
    }
    const r = await workers.catalogue("/nsfw/mark-safe", {
      method: "POST",
      body: JSON.stringify({
        profileId,
        fileId: body.fileId,
        catalogId: body.catalogId,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname === "/api/tags/suggested") {
    const r = await workers.catalogue(`/tags/suggested?profileId=${encodeURIComponent(profileId)}`);
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "GET" && pathname === "/api/review/badge") {
    const r = await workers.catalogue(`/review/badge?profileId=${encodeURIComponent(profileId)}`);
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/export/library") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as {
      locationId?: string;
      outDir?: string;
      fileIds?: string[];
    };
    const mount = db
      .prepare(`SELECT catalog_id, root_path FROM profile_mount WHERE id = ? AND profile_id = ?`)
      .get(body.locationId, profileId) as { catalog_id: string; root_path: string } | undefined;
    if (!mount) {
      send(res, 404, apiError("not_found", "Location not found"));
      return true;
    }
    const r = await workers.catalogue("/export/library", {
      method: "POST",
      body: JSON.stringify({
        catalogId: mount.catalog_id,
        outDir: body.outDir || path.join(mount.root_path, "MediaMaster-Export"),
        fileIds: body.fileIds,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname === "/api/export/merge-backups") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as { locationIds?: string[]; outDir?: string };
    const ids = Array.isArray(body.locationIds) ? body.locationIds : [];
    if (ids.length < 2) {
      send(res, 400, apiError("invalid", "Select at least two unlocked backup locations"));
      return true;
    }
    const mounts: Array<{ catalog_id: string; root_path: string; kind: string }> = [];
    for (const locationId of ids) {
      const mount = db
        .prepare(
          `SELECT catalog_id, root_path, kind FROM profile_mount WHERE id = ? AND profile_id = ?`,
        )
        .get(locationId, profileId) as
        | { catalog_id: string; root_path: string; kind: string }
        | undefined;
      if (!mount || mount.kind !== "backup") {
        send(res, 400, apiError("invalid", "All locations must be backup mounts"));
        return true;
      }
      mounts.push(mount);
    }
    const outDir =
      body.outDir ||
      path.join(path.dirname(mounts[0]!.root_path), "MediaMaster-Merged-Backups");
    const r = await workers.catalogue("/export/merge-backups", {
      method: "POST",
      body: JSON.stringify({
        catalogIds: mounts.map((m) => m.catalog_id),
        outDir,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  // Uploads
  if (req.method === "POST" && pathname === "/api/uploads") {
    if (!requireEditor(db, ctx.session, res)) return true;
    const body = (await readJson(req)) as {
      locationId?: string;
      albumId?: string | null;
      duplicatePolicy?: "skip" | "keep-both";
      files?: Array<{ name: string; relativePath: string }>;
    };
    if (!body.locationId || !body.files?.length) {
      send(res, 400, apiError("invalid", "locationId and files required"));
      return true;
    }
    const mount = db
      .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
      .get(body.locationId, profileId) as { catalog_id: string } | undefined;
    if (!mount) {
      send(res, 404, apiError("not_found", "Location not found"));
      return true;
    }
    const id = newId();
    const r = await workers.catalogue("/uploads/start", {
      method: "POST",
      body: JSON.stringify({
        id,
        profileId,
        locationId: body.locationId,
        catalogId: mount.catalog_id,
        albumId: body.albumId ?? null,
        duplicatePolicy: body.duplicatePolicy || "skip",
        files: body.files,
      }),
    });
    send(res, r.status, await r.json());
    return true;
  }

  if (req.method === "POST" && pathname.match(/^\/api\/uploads\/[^/]+\/files$/)) {
    if (!requireEditor(db, ctx.session, res)) return true;
    const uploadId = pathname.split("/")[3];
    const body = await readJson(req);
    const r = await workers.catalogue(`/uploads/${uploadId}/files`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    send(res, r.status, await r.json());
    return true;
  }
  if (req.method === "POST" && pathname.match(/^\/api\/uploads\/[^/]+\/cancel$/)) {
    const uploadId = pathname.split("/")[3];
    const r = await workers.catalogue(`/uploads/${uploadId}/cancel`, {
      method: "POST",
      body: "{}",
    });
    send(res, r.status, await r.json());
    return true;
  }
  if (req.method === "POST" && pathname.match(/^\/api\/uploads\/[^/]+\/finish$/)) {
    const uploadId = pathname.split("/")[3];
    const r = await workers.catalogue(`/uploads/${uploadId}/finish`, {
      method: "POST",
      body: "{}",
    });
    send(res, r.status, await r.json());
    return true;
  }

  void opts.sse;
  void (null as unknown as SseEvent);
  return false;
}
