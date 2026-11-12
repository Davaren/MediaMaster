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

      if (req.method === "GET" && pathname.match(/^\/items\/[^/]+$/)) {
        const fileId = pathname.split("/")[2];
        const catalogId = url.searchParams.get("catalogId");
        const profileId = url.searchParams.get("profileId");
        const restriction = (url.searchParams.get("restriction") || "block_nsfw") as never;
        if (!catalogId || !profileId) {
          send(res, 400, apiError("invalid", "catalogId and profileId required"));
          return;
        }
        const item = service.getFile(catalogId, profileId, fileId, restriction);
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
        const profileId = url.searchParams.get("profileId") || "";
        const variant = (url.searchParams.get("variant") || "original") as
          | "original"
          | "thumb"
          | "preview"
          | "edited";
        let media =
          variant === "edited" && profileId
            ? await service.resolveEditedMedia(catalogId, profileId, fileId)
            : service.resolveMediaPath(catalogId, fileId, variant === "edited" ? "original" : variant);
        if (!media && variant === "edited") {
          media = service.resolveMediaPath(catalogId, fileId, "original");
        }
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

      // Albums / collections / smart albums
      if (pathname.startsWith("/albums") || pathname.startsWith("/collections") || pathname.startsWith("/smart-albums")) {
        const body = req.method === "GET" ? {} : ((await readJson(req)) as Record<string, unknown>);
        const profileId = String(
          (body.profileId as string) || url.searchParams.get("profileId") || "",
        );
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        if (req.method === "GET" && pathname === "/albums") {
          send(res, 200, { albums: service.albums(profileId) });
          return;
        }
        if (req.method === "POST" && pathname === "/albums") {
          send(res, 200, { album: service.createAlbum(profileId, String(body.name || "Album")) });
          return;
        }
        if (req.method === "PATCH" && pathname.startsWith("/albums/")) {
          const id = pathname.split("/")[2];
          if (body.name) service.renameAlbum(profileId, id, String(body.name));
          if ("coverFileId" in body) service.setAlbumCover(profileId, id, (body.coverFileId as string) || null);
          if (Array.isArray(body.orderedIds)) service.reorderAlbums(profileId, body.orderedIds as string[]);
          if (Array.isArray(body.add)) {
            service.addAlbumItems(profileId, id, body.add as Array<{ fileId: string; catalogId: string }>);
          }
          if (Array.isArray(body.removeFileIds)) {
            service.removeAlbumItems(profileId, id, body.removeFileIds as string[]);
          }
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "DELETE" && pathname.startsWith("/albums/")) {
          service.deleteAlbum(profileId, pathname.split("/")[2]);
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "GET" && pathname === "/collections") {
          send(res, 200, { collections: service.collections(profileId) });
          return;
        }
        if (req.method === "POST" && pathname === "/collections") {
          send(res, 200, {
            collection: service.createCollection(profileId, String(body.name || "Collection")),
          });
          return;
        }
        if (req.method === "PATCH" && pathname.startsWith("/collections/")) {
          const id = pathname.split("/")[2];
          if (Array.isArray(body.albumIds)) service.setCollectionAlbums(profileId, id, body.albumIds as string[]);
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "DELETE" && pathname.startsWith("/collections/")) {
          service.deleteCollection(profileId, pathname.split("/")[2]);
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "GET" && pathname === "/smart-albums") {
          send(res, 200, { smartAlbums: service.smartAlbums(profileId) });
          return;
        }
        if (req.method === "POST" && pathname === "/smart-albums") {
          send(res, 200, {
            smartAlbum: service.createSmartAlbum(
              profileId,
              String(body.name || "Smart album"),
              (body.filter as never) || {},
            ),
          });
          return;
        }
        if (req.method === "PATCH" && pathname.startsWith("/smart-albums/")) {
          service.updateSmartAlbum(profileId, pathname.split("/")[2], {
            name: body.name as string | undefined,
            filter: body.filter as never,
          });
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "DELETE" && pathname.startsWith("/smart-albums/")) {
          service.deleteSmartAlbum(profileId, pathname.split("/")[2]);
          send(res, 200, { ok: true });
          return;
        }
      }

      // Overlays
      if (req.method === "PATCH" && pathname.startsWith("/items/")) {
        const fileId = pathname.split("/")[2];
        const body = (await readJson(req)) as { profileId?: string; patch?: Record<string, unknown> };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        service.patchItem(body.profileId, fileId, body.patch || {});
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/items/batch") {
        const body = (await readJson(req)) as {
          profileId?: string;
          fileIds?: string[];
          patch?: Record<string, unknown>;
        };
        if (!body.profileId || !body.fileIds) {
          send(res, 400, apiError("invalid", "profileId and fileIds required"));
          return;
        }
        service.batchPatch(body.profileId, body.fileIds, body.patch || {});
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/tags/suggest") {
        const profileId = url.searchParams.get("profileId") || "";
        const prefix = url.searchParams.get("prefix") || "";
        send(res, 200, { tags: service.tagSuggestions(profileId, prefix) });
        return;
      }

      if (req.method === "POST" && pathname === "/nsfw/flag") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          fileId?: string;
          flagged?: boolean;
        };
        if (!body.catalogId || !body.fileId) {
          send(res, 400, apiError("invalid", "catalogId and fileId required"));
          return;
        }
        service.setNsfwFlag(body.catalogId, body.fileId, !!body.flagged);
        send(res, 200, { ok: true });
        return;
      }

      // Trash
      if (req.method === "POST" && pathname === "/trash") {
        const body = (await readJson(req)) as {
          profileId?: string;
          items?: Array<{ catalogId: string; fileId: string }>;
        };
        if (!body.profileId || !body.items) {
          send(res, 400, apiError("invalid", "profileId and items required"));
          return;
        }
        send(res, 200, { deleted: service.trash(body.profileId, body.items) });
        return;
      }
      if (req.method === "GET" && pathname === "/recently-deleted") {
        const profileId = url.searchParams.get("profileId") || "";
        send(res, 200, { items: service.listDeleted(profileId) });
        return;
      }
      if (req.method === "POST" && pathname.startsWith("/recently-deleted/") && pathname.endsWith("/restore")) {
        const id = pathname.split("/")[2];
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        const result = service.restore(body.profileId, id);
        send(res, result.ok ? 200 : 400, result);
        return;
      }
      if (req.method === "DELETE" && pathname.startsWith("/recently-deleted/")) {
        const id = pathname.split("/")[2];
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        service.permanentDelete(body.profileId, id);
        send(res, 200, { ok: true });
        return;
      }

      // Upload
      if (req.method === "POST" && pathname === "/uploads/start") {
        const body = (await readJson(req)) as {
          id?: string;
          profileId?: string;
          locationId?: string;
          catalogId?: string;
          albumId?: string | null;
          duplicatePolicy?: "skip" | "keep-both";
          files?: Array<{ name: string; relativePath: string }>;
        };
        if (!body.id || !body.profileId || !body.catalogId || !body.files) {
          send(res, 400, apiError("invalid", "upload fields required"));
          return;
        }
        const batch = service.startUpload({
          id: body.id,
          profileId: body.profileId,
          locationId: body.locationId || "",
          catalogId: body.catalogId,
          albumId: body.albumId ?? null,
          duplicatePolicy: body.duplicatePolicy || "skip",
          files: body.files.map((f) => ({
            name: f.name,
            relativePath: f.relativePath,
            state: "pending" as const,
          })),
        });
        send(res, 200, { upload: batch });
        return;
      }
      if (req.method === "POST" && pathname.match(/^\/uploads\/[^/]+\/files$/)) {
        const uploadId = pathname.split("/")[2];
        const body = (await readJson(req)) as {
          index?: number;
          relativePath?: string;
          contentBase64?: string;
        };
        if (body.index == null || !body.relativePath || !body.contentBase64) {
          send(res, 400, apiError("invalid", "index, relativePath, contentBase64 required"));
          return;
        }
        const file = await service.uploadFileBytes({
          uploadId,
          index: body.index,
          relativePath: body.relativePath,
          bytes: Buffer.from(body.contentBase64, "base64"),
        });
        send(res, 200, { file });
        return;
      }
      if (req.method === "POST" && pathname.match(/^\/uploads\/[^/]+\/cancel$/)) {
        const uploadId = pathname.split("/")[2];
        send(res, 200, { cancelled: service.cancelUpload(uploadId) });
        return;
      }
      if (req.method === "POST" && pathname.match(/^\/uploads\/[^/]+\/finish$/)) {
        const uploadId = pathname.split("/")[2];
        send(res, 200, { upload: service.finishUpload(uploadId) });
        return;
      }

      // Phase 5–6 editor & tools
      if (req.method === "GET" && pathname.match(/^\/items\/[^/]+\/edit$/)) {
        const fileId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        send(res, 200, service.getEdit(profileId, fileId));
        return;
      }
      if (req.method === "PUT" && pathname.match(/^\/items\/[^/]+\/edit$/)) {
        const fileId = pathname.split("/")[2];
        const body = (await readJson(req)) as { profileId?: string; document?: never };
        if (!body.profileId || !body.document) {
          send(res, 400, apiError("invalid", "profileId and document required"));
          return;
        }
        send(res, 200, service.saveEdit(body.profileId, fileId, body.document));
        return;
      }
      if (req.method === "POST" && pathname.match(/^\/items\/[^/]+\/edit\/revert$/)) {
        const fileId = pathname.split("/")[2];
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        service.revertEdit(body.profileId, fileId);
        send(res, 200, { ok: true });
        return;
      }
      if (req.method === "POST" && pathname.match(/^\/items\/[^/]+\/export$/)) {
        const fileId = pathname.split("/")[2];
        const body = (await readJson(req)) as {
          profileId?: string;
          catalogId?: string;
          mode?: "overwrite" | "alongside" | "download";
        };
        if (!body.profileId || !body.catalogId || !body.mode) {
          send(res, 400, apiError("invalid", "profileId, catalogId, mode required"));
          return;
        }
        const result = await service.exportEdit(body.profileId, body.catalogId, fileId, body.mode);
        send(res, 200, result);
        return;
      }
      if (req.method === "POST" && pathname.match(/^\/items\/[^/]+\/rotate$/)) {
        const fileId = pathname.split("/")[2];
        const body = (await readJson(req)) as {
          profileId?: string;
          catalogId?: string;
          degrees?: 90 | 180 | 270;
        };
        await service.rotateFile(body.profileId!, body.catalogId!, fileId, body.degrees || 90);
        send(res, 200, { ok: true });
        return;
      }
      if (req.method === "POST" && pathname.match(/^\/items\/[^/]+\/straighten$/)) {
        const fileId = pathname.split("/")[2];
        const body = (await readJson(req)) as {
          profileId?: string;
          catalogId?: string;
          degrees?: number;
        };
        await service.straightenFile(body.profileId!, body.catalogId!, fileId, body.degrees || 0);
        send(res, 200, { ok: true });
        return;
      }
      if (req.method === "POST" && pathname.match(/^\/items\/[^/]+\/repair$/)) {
        const fileId = pathname.split("/")[2];
        const body = (await readJson(req)) as { profileId?: string; catalogId?: string };
        send(res, 200, await service.repairFile(body.profileId!, body.catalogId!, fileId));
        return;
      }
      if (req.method === "POST" && pathname === "/duplicates/scan") {
        const body = (await readJson(req)) as { catalogId?: string };
        send(res, 200, { groups: service.scanDuplicates(body.catalogId!) });
        return;
      }
      if (req.method === "POST" && pathname === "/organize/plan") {
        const body = (await readJson(req)) as { catalogId?: string; mode?: never };
        send(res, 200, { plan: service.organizePlan(body.catalogId!, body.mode || "year-month") });
        return;
      }
      if (req.method === "POST" && pathname === "/organize/apply") {
        const body = (await readJson(req)) as {
          profileId?: string;
          catalogId?: string;
          plan?: never;
        };
        send(res, 200, service.organizeApply(body.profileId!, body.catalogId!, body.plan!));
        return;
      }
      if (req.method === "POST" && pathname === "/export/library") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          outDir?: string;
          fileIds?: string[];
        };
        send(
          res,
          200,
          service.exportLibrary(body.catalogId!, body.outDir!, body.fileIds),
        );
        return;
      }

      // Detail with restriction
      if (req.method === "GET" && pathname.startsWith("/items/") && pathname.endsWith("/detail")) {
        const fileId = pathname.split("/")[2];
        const catalogId = url.searchParams.get("catalogId") || "";
        const profileId = url.searchParams.get("profileId") || "";
        const restriction = (url.searchParams.get("restriction") || "block_nsfw") as never;
        const item = service.getFileDetail(catalogId, profileId, fileId, restriction);
        if (!item) {
          send(res, 404, apiError("not_found", "Item not found"));
          return;
        }
        send(res, 200, item);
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
