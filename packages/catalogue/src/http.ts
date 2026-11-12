import fs from "node:fs";
import http from "node:http";
import { apiError } from "@mediamaster/shared";
import type { CatalogService } from "./service.js";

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
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

export function createCatalogueServer(
  service: CatalogService,
  token: string,
): http.Server {
  return http.createServer(async (req, res) => {
    try {
      const auth = req.headers["x-internal-token"];
      if (auth !== token) {
        send(res, 401, apiError("forbidden", "Invalid internal token"));
        return;
      }

      const url = new URL(req.url || "/", "http://127.0.0.1");
      const { pathname } = url;

      if (req.method === "GET" && pathname === "/health") {
        send(res, 200, { ok: true, role: "catalogue", pid: process.pid, paused: service.isPaused() });
        return;
      }

      if (req.method === "POST" && pathname === "/catalogs/ensure") {
        const body = (await readJson(req)) as { rootPath?: string };
        if (!body.rootPath) {
          send(res, 400, apiError("invalid", "rootPath required"));
          return;
        }
        const result = service.ensureCatalog(body.rootPath);
        send(res, 200, result);
        return;
      }

      if (req.method === "POST" && pathname === "/catalogs/mount-count") {
        const body = (await readJson(req)) as { catalogId?: string; delta?: number };
        if (!body.catalogId || typeof body.delta !== "number") {
          send(res, 400, apiError("invalid", "catalogId and delta required"));
          return;
        }
        const mountCount = service.bumpMountCount(body.catalogId, body.delta);
        send(res, 200, { mountCount });
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/catalogs/") && pathname.endsWith("/info")) {
        const catalogId = pathname.split("/")[2];
        const info = service.catalogInfo(catalogId);
        if (!info) {
          send(res, 404, apiError("not_found", "Unknown catalog"));
          return;
        }
        send(res, 200, info);
        return;
      }

      if (req.method === "POST" && pathname.endsWith("/rescan")) {
        const catalogId = pathname.split("/")[2];
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        const task = await service.rescan(catalogId, body.profileId);
        send(res, 200, { task });
        return;
      }

      if (req.method === "POST" && pathname === "/indexing/pause") {
        service.setPaused(true);
        send(res, 200, { paused: true });
        return;
      }
      if (req.method === "POST" && pathname === "/indexing/resume") {
        service.setPaused(false);
        send(res, 200, { paused: false });
        return;
      }

      if (req.method === "POST" && pathname === "/tasks/cancel") {
        const body = (await readJson(req)) as { taskId?: string };
        send(res, 200, { cancelled: service.cancelActive(body.taskId) });
        return;
      }

      if (req.method === "POST" && pathname === "/query") {
        const body = (await readJson(req)) as {
          catalogIds?: string[];
          profileId?: string;
          filter?: Record<string, unknown>;
          restriction?: string;
        };
        if (!body.catalogIds || !body.profileId) {
          send(res, 400, apiError("invalid", "catalogIds and profileId required"));
          return;
        }
        const result = service.query(
          body.catalogIds,
          body.profileId,
          (body.filter ?? {}) as never,
          (body.restriction as never) ?? "block_nsfw",
        );
        send(res, 200, result);
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/items/")) {
        const fileId = pathname.split("/")[2];
        const catalogId = url.searchParams.get("catalogId");
        const profileId = url.searchParams.get("profileId");
        if (!catalogId || !profileId) {
          send(res, 400, apiError("invalid", "catalogId and profileId required"));
          return;
        }
        const item = service.getFile(catalogId, profileId, fileId);
        if (!item) {
          send(res, 404, apiError("not_found", "Item not found"));
          return;
        }
        send(res, 200, item);
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/media/")) {
        const fileId = pathname.split("/")[2];
        const catalogId = url.searchParams.get("catalogId") || "";
        const variant = (url.searchParams.get("variant") || "original") as
          | "original"
          | "thumb"
          | "preview";
        const media = service.resolveMediaPath(catalogId, fileId, variant);
        if (!media) {
          send(res, 404, apiError("not_found", "Media not found"));
          return;
        }
        const st = fs.statSync(media.path);
        const range = req.headers.range;
        if (range) {
          const m = /bytes=(\d+)-(\d*)/.exec(range);
          if (m) {
            const start = Number(m[1]);
            const end = m[2] ? Number(m[2]) : st.size - 1;
            res.writeHead(206, {
              "Content-Range": `bytes ${start}-${end}/${st.size}`,
              "Accept-Ranges": "bytes",
              "Content-Length": end - start + 1,
              "Content-Type": media.contentType,
            });
            fs.createReadStream(media.path, { start, end }).pipe(res);
            return;
          }
        }
        res.writeHead(200, {
          "Content-Type": media.contentType,
          "Content-Length": st.size,
          "Accept-Ranges": "bytes",
        });
        fs.createReadStream(media.path).pipe(res);
        return;
      }

      if (req.method === "POST" && pathname.endsWith("/relink")) {
        const catalogId = pathname.split("/")[2];
        const body = (await readJson(req)) as { newPath?: string };
        if (!body.newPath) {
          send(res, 400, apiError("invalid", "newPath required"));
          return;
        }
        const result = service.relink(catalogId, body.newPath);
        send(res, 200, result);
        return;
      }

      if (req.method === "POST" && pathname.endsWith("/purge")) {
        const catalogId = pathname.split("/")[2];
        try {
          service.purge(catalogId);
          send(res, 200, { ok: true });
        } catch (e) {
          if (e instanceof Error && (e as Error & { code?: string }).code === "catalog_in_use") {
            send(res, 409, apiError("catalog_in_use", "Purge blocked while mounts exist"));
            return;
          }
          throw e;
        }
        return;
      }

      if (req.method === "POST" && pathname === "/watch/enable") {
        const body = (await readJson(req)) as { catalogId?: string; profileId?: string };
        if (!body.catalogId || !body.profileId) {
          send(res, 400, apiError("invalid", "catalogId and profileId required"));
          return;
        }
        service.enableWatch(body.catalogId, body.profileId);
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/watch/disable") {
        const body = (await readJson(req)) as { catalogId?: string };
        if (!body.catalogId) {
          send(res, 400, apiError("invalid", "catalogId required"));
          return;
        }
        service.disableWatch(body.catalogId);
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/priority") {
        const body = (await readJson(req)) as { ids?: string[] };
        service.setPriority(body.ids ?? []);
        send(res, 200, { ok: true });
        return;
      }

      send(res, 404, apiError("not_found", "Unknown catalogue route"));
    } catch (e) {
      const code = (e as Error & { code?: string }).code;
      if (code === "invalid") {
        send(res, 400, apiError("invalid", e instanceof Error ? e.message : "invalid"));
        return;
      }
      if (code === "not_found") {
        send(res, 404, apiError("not_found", e instanceof Error ? e.message : "not found"));
        return;
      }
      console.error(e);
      send(res, 500, apiError("invalid", e instanceof Error ? e.message : "internal error"));
    }
  });
}
