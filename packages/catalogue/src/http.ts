import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { apiError, needsPlaybackTranscode, prefersPlaybackRemux } from "@mediamaster/shared";
import { openPlayableVideo } from "./playback.js";
import { readQuickTimeLiveMeta } from "./quickTimeMeta.js";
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

/** Path segments may still be percent-encoded (e.g. chat id m%3A41). */
function pathSegment(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function createCatalogueServer(
  service: CatalogService,
  token: string,
): http.Server {
  const server = http.createServer(async (req, res) => {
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

      if (req.method === "POST" && pathname === "/catalogs/ensure-backup") {
        const body = (await readJson(req)) as { path?: string; profileId?: string };
        if (!body.path) {
          send(res, 400, apiError("invalid", "path required"));
          return;
        }
        try {
          const result = service.ensureBackup(body.path);
          let task = null;
          if (result.indexesLibraryMedia && !result.locked) {
            task = await service.rescan(result.catalogId, body.profileId || "");
          }
          send(res, 200, { ...result, task });
        } catch (e) {
          send(res, 400, apiError("invalid", e instanceof Error ? e.message : "backup failed"));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/people") {
        const body = (await readJson(req)) as {
          profileId?: string;
          action?: string;
          name?: string;
          id?: string;
          sourceId?: string;
          targetId?: string;
          faceId?: string;
        };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        if (body.action === "list") {
          send(res, 200, { people: service.listPeople(body.profileId) });
          return;
        }
        if (body.action === "create") {
          send(res, 200, { person: service.createPerson(body.profileId, body.name || "Person") });
          return;
        }
        if (body.action === "rename" && body.id && body.name) {
          service.renamePerson(body.profileId, body.id, body.name);
          send(res, 200, { ok: true });
          return;
        }
        if (body.action === "delete" && body.id) {
          service.deletePerson(body.profileId, body.id);
          send(res, 200, { ok: true });
          return;
        }
        if (body.action === "deleteUnnamed") {
          send(res, 200, service.deleteUnnamedPeople(body.profileId));
          return;
        }
        if (body.action === "merge" && body.sourceId && body.targetId) {
          try {
            service.mergePeople(body.profileId, body.sourceId, body.targetId);
            send(res, 200, { ok: true });
          } catch (e) {
            const errCode = (e as { code?: string }).code;
            send(
              res,
              errCode === "not_found" ? 404 : 400,
              apiError(errCode === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "merge failed"),
            );
          }
          return;
        }
        if (body.action === "setAvatar" && body.id && body.faceId) {
          try {
            await service.setPersonThumbnailFace(body.profileId, body.id, body.faceId);
            send(res, 200, { ok: true });
          } catch (e) {
            const errCode = (e as { code?: string }).code;
            send(
              res,
              errCode === "not_found" ? 404 : 400,
              apiError(errCode === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "set avatar failed"),
            );
          }
          return;
        }
        send(res, 400, apiError("invalid", "unknown people action"));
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

      if (req.method === "POST" && pathname === "/catalogs/reconcile-mount-counts") {
        const body = (await readJson(req)) as {
          counts?: Array<{ catalogId?: string; mountCount?: number }>;
        };
        if (!Array.isArray(body.counts)) {
          send(res, 400, apiError("invalid", "counts array required"));
          return;
        }
        const result = service.reconcileMountCounts(
          body.counts
            .filter((c) => c.catalogId && typeof c.mountCount === "number")
            .map((c) => ({ catalogId: c.catalogId!, mountCount: c.mountCount! })),
        );
        send(res, 200, result);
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
          knownRevision?: number;
        };
        if (!body.catalogIds || !body.profileId) {
          send(res, 400, apiError("invalid", "catalogIds and profileId required"));
          return;
        }
        const knownRevision =
          typeof body.knownRevision === "number" && Number.isFinite(body.knownRevision)
            ? body.knownRevision
            : undefined;
        try {
          const result = service.query(
            body.catalogIds,
            body.profileId,
            (body.filter ?? {}) as never,
            (body.restriction as never) ?? "block_nsfw",
            knownRevision,
          );
          send(res, 200, result);
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          if (code === "vault_locked") {
            send(res, 403, apiError("vault_locked", e instanceof Error ? e.message : "Vault locked"));
            return;
          }
          throw e;
        }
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
        const restriction = (url.searchParams.get("restriction") || "block_nsfw") as never;
        const download =
          url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";
        const variant = (url.searchParams.get("variant") || "original") as
          | "original"
          | "thumb"
          | "preview"
          | "edited";
        let downloadName: string | undefined;
        if (profileId && catalogId && fileId) {
          const allowed = service.getFile(catalogId, profileId, fileId, restriction);
          const deleted =
            !allowed ? service.getRecentlyDeletedFile(profileId, catalogId, fileId) : null;
          if (!allowed && !deleted) {
            send(res, 404, apiError("not_found", "Media not found"));
            return;
          }
          downloadName = allowed?.name ?? deleted?.name;
        }
        let media: {
          path: string;
          contentType: string;
          videoCodec?: string | null;
          name?: string;
        } | null = null;
        try {
          media =
            variant === "edited" && profileId
              ? await service.resolveEditedMedia(catalogId, profileId, fileId)
              : await service.resolveMediaPath(
                  catalogId,
                  fileId,
                  variant === "edited" ? "original" : variant,
                  profileId || undefined,
                  download ? { preferOriginalBytes: true } : undefined,
                );
          if (!media && variant === "edited") {
            media = await service.resolveMediaPath(
              catalogId,
              fileId,
              "original",
              profileId || undefined,
              download ? { preferOriginalBytes: true } : undefined,
            );
          }
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          if (code === "vault_locked") {
            send(res, 403, apiError("vault_locked", e instanceof Error ? e.message : "Vault locked"));
            return;
          }
          throw e;
        }
        if (!media) {
          send(res, 404, apiError("not_found", "Media not found"));
          return;
        }
        if (!downloadName) downloadName = media.name || path.basename(media.path);
        if (download && variant === "edited") {
          const stem = path.basename(downloadName, path.extname(downloadName)) || "edited";
          downloadName = `${stem}-edited.jpg`;
        }
        const disposition = download
          ? {
              "Content-Disposition": `attachment; filename="${downloadName.replace(/["\\\r\n]/g, "_")}"`,
            }
          : {};
        let cacheControl: string | undefined;
        let videoCodec =
          media && "videoCodec" in media ? (media.videoCodec as string | null | undefined) : null;
        if (
          !download &&
          (variant === "original" || variant === "edited") &&
          videoCodec == null &&
          /\.(mov|mp4|m4v)$/i.test(media.path)
        ) {
          try {
            const probed = readQuickTimeLiveMeta(media.path);
            if (probed.videoCodec) {
              videoCodec = probed.videoCodec;
              service.persistVideoCodec(catalogId, fileId, probed.videoCodec);
            }
          } catch (err) {
            console.warn(
              "[playback] codec probe failed:",
              err instanceof Error ? err.message : err,
            );
          }
        }
        if (
          !download &&
          (variant === "original" || variant === "edited") &&
          needsPlaybackTranscode(media.path, videoCodec)
        ) {
          req.socket?.setTimeout(0);
          let closed = false;
          const onClose = () => {
            closed = true;
          };
          req.on("close", onClose);
          try {
            const preferRemux = prefersPlaybackRemux(media.path, videoCodec);
            let opened = openPlayableVideo({
              dataDir: service.dataDir,
              catalogId,
              fileId,
              sourcePath: media.path,
              mode: preferRemux ? "remux" : "transcode",
            });
            if (opened.kind === "stream") {
              const stream = opened.stream;
              req.off("close", onClose);
              res.writeHead(200, {
                "Content-Type": "video/mp4",
                "Cache-Control": "no-store",
              });
              opened.done.catch((err: unknown) => {
                console.error(
                  "[playback] transcode failed:",
                  err instanceof Error ? err.message : err,
                );
              });
              stream.on("error", () => {
                if (!res.writableEnded) res.destroy();
              });
              res.on("close", () => {
                stream.unpipe(res);
                if (!stream.destroyed) stream.destroy();
              });
              stream.pipe(res);
              return;
            }
            let filePath: string;
            try {
              filePath = opened.kind === "file" ? opened.path : await opened.done;
            } catch (err) {
              if (!preferRemux) throw err;
              console.warn(
                "[playback] remux failed, falling back to transcode:",
                err instanceof Error ? err.message : err,
              );
              opened = openPlayableVideo({
                dataDir: service.dataDir,
                catalogId,
                fileId,
                sourcePath: media.path,
                mode: "transcode",
              });
              if (opened.kind === "stream") {
                const stream = opened.stream;
                req.off("close", onClose);
                res.writeHead(200, {
                  "Content-Type": "video/mp4",
                  "Cache-Control": "no-store",
                });
                opened.done.catch((streamErr: unknown) => {
                  console.error(
                    "[playback] transcode failed:",
                    streamErr instanceof Error ? streamErr.message : streamErr,
                  );
                });
                stream.on("error", () => {
                  if (!res.writableEnded) res.destroy();
                });
                res.on("close", () => {
                  stream.unpipe(res);
                  if (!stream.destroyed) stream.destroy();
                });
                stream.pipe(res);
                return;
              }
              filePath = opened.kind === "file" ? opened.path : await opened.done;
            }
            req.off("close", onClose);
            if (closed || res.writableEnded) return;
            media = { path: filePath, contentType: "video/mp4" };
            cacheControl = "no-store";
          } catch (err) {
            req.off("close", onClose);
            if (closed || res.headersSent) return;
            throw err;
          }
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
              ...(cacheControl ? { "Cache-Control": cacheControl } : {}),
              ...disposition,
            });
            fs.createReadStream(media.path, { start, end }).pipe(res);
            return;
          }
        }
        res.writeHead(200, {
          "Content-Type": media.contentType,
          "Content-Length": st.size,
          "Accept-Ranges": "bytes",
          ...(cacheControl ? { "Cache-Control": cacheControl } : {}),
          ...disposition,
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

      // Stacks
      if (pathname.startsWith("/stacks")) {
        const body = req.method === "GET" ? {} : ((await readJson(req)) as Record<string, unknown>);
        const profileId = String(
          (body.profileId as string) || url.searchParams.get("profileId") || "",
        );
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        if (req.method === "POST" && pathname === "/stacks") {
          send(res, 200, {
            stack: service.createStack(profileId, (body.fileIds as string[]) || []),
          });
          return;
        }
        if (req.method === "GET" && pathname.startsWith("/stacks/")) {
          const id = pathname.split("/")[2];
          const stack = service.getStack(profileId, id);
          if (!stack) {
            send(res, 404, apiError("not_found", "Stack not found"));
            return;
          }
          send(res, 200, { stack });
          return;
        }
        if (req.method === "POST" && pathname.match(/^\/stacks\/[^/]+\/cover$/)) {
          const id = pathname.split("/")[2];
          service.setStackCover(profileId, id, String(body.coverFileId || ""));
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "POST" && pathname.match(/^\/stacks\/[^/]+\/add$/)) {
          const id = pathname.split("/")[2];
          service.addToStack(profileId, id, (body.fileIds as string[]) || []);
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "POST" && pathname.match(/^\/stacks\/[^/]+\/remove$/)) {
          const id = pathname.split("/")[2];
          service.removeFromStack(profileId, id, (body.fileIds as string[]) || []);
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "POST" && pathname.match(/^\/stacks\/[^/]+\/dissolve$/)) {
          const id = pathname.split("/")[2];
          service.dissolveStack(profileId, id);
          send(res, 200, { ok: true });
          return;
        }
        if (req.method === "DELETE" && pathname.startsWith("/stacks/")) {
          service.dissolveStack(profileId, pathname.split("/")[2]);
          send(res, 200, { ok: true });
          return;
        }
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

      if (req.method === "POST" && pathname === "/analysis/ingest") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          profileId?: string;
          fileId?: string;
          force?: boolean;
          writeCaption?: boolean;
          writeTags?: boolean;
          caption?: string;
          tags?: Array<{ tag: string; confidence?: number }>;
          nsfwScore?: number;
          nsfwReason?: string;
          nsfwFlagged?: boolean;
          clearAutoNsfw?: boolean;
          nsfwThreshold?: number;
        };
        if (!body.catalogId || !body.profileId || !body.fileId) {
          send(res, 400, apiError("invalid", "catalogId, profileId, and fileId required"));
          return;
        }
        send(res, 200, service.ingestAnalysis(body as Parameters<typeof service.ingestAnalysis>[0]));
        return;
      }

      if (req.method === "POST" && pathname === "/tags/accept") {
        const body = (await readJson(req)) as { profileId?: string; fileId?: string; tag?: string };
        if (!body.profileId || !body.fileId || !body.tag) {
          send(res, 400, apiError("invalid", "profileId, fileId, and tag required"));
          return;
        }
        service.acceptSceneTag(body.profileId, body.fileId, body.tag);
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/tags/dismiss") {
        const body = (await readJson(req)) as {
          profileId?: string;
          fileId?: string;
          tag?: string;
          catalogId?: string;
        };
        if (!body.profileId || !body.fileId || !body.tag) {
          send(res, 400, apiError("invalid", "profileId, fileId, and tag required"));
          return;
        }
        service.dismissSceneTag(body.profileId, body.fileId, body.tag, body.catalogId);
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/nsfw/mark-safe") {
        const body = (await readJson(req)) as {
          profileId?: string;
          fileId?: string;
          catalogId?: string;
        };
        if (!body.profileId || !body.fileId) {
          send(res, 400, apiError("invalid", "profileId and fileId required"));
          return;
        }
        service.markNsfwSafe(body.profileId, body.fileId, body.catalogId);
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/tags/suggested") {
        const profileId = url.searchParams.get("profileId") || "";
        send(res, 200, { tags: service.listSuggestedTags(profileId) });
        return;
      }

      if (req.method === "GET" && pathname === "/review/badge") {
        const profileId = url.searchParams.get("profileId") || "";
        send(res, 200, service.reviewBadgeCounts(profileId));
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

      // Secure vault
      if (req.method === "POST" && pathname === "/secure-vault/status") {
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, service.secureVaultStatus(body.profileId));
        return;
      }
      if (req.method === "POST" && pathname === "/secure-vault/setup") {
        const body = (await readJson(req)) as { profileId?: string; passphrase?: string };
        if (!body.profileId || !body.passphrase) {
          send(res, 400, apiError("invalid", "profileId and passphrase required"));
          return;
        }
        try {
          send(res, 200, await service.setupSecureVault(body.profileId, body.passphrase));
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "conflict" ? 409 : 400,
            apiError(code === "conflict" ? "conflict" : "invalid", e instanceof Error ? e.message : "setup failed"),
          );
        }
        return;
      }
      if (req.method === "POST" && pathname === "/secure-vault/unlock") {
        const body = (await readJson(req)) as { profileId?: string; passphrase?: string };
        if (!body.profileId || !body.passphrase) {
          send(res, 400, apiError("invalid", "profileId and passphrase required"));
          return;
        }
        try {
          send(res, 200, await service.unlockSecureVault(body.profileId, body.passphrase));
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 403,
            apiError(
              code === "vault_wrong_passphrase" ? "vault_wrong_passphrase" : code === "not_found" ? "not_found" : "forbidden",
              e instanceof Error ? e.message : "unlock failed",
            ),
          );
        }
        return;
      }
      if (req.method === "POST" && pathname === "/secure-vault/lock") {
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, service.lockSecureVault(body.profileId));
        return;
      }
      if (req.method === "POST" && pathname === "/secure-vault/change-passphrase") {
        const body = (await readJson(req)) as {
          profileId?: string;
          oldPassphrase?: string;
          newPassphrase?: string;
        };
        if (!body.profileId || !body.oldPassphrase || !body.newPassphrase) {
          send(res, 400, apiError("invalid", "profileId, oldPassphrase, newPassphrase required"));
          return;
        }
        try {
          send(
            res,
            200,
            await service.changeSecureVaultPassphrase(
              body.profileId,
              body.oldPassphrase,
              body.newPassphrase,
            ),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 403,
            apiError(
              code === "vault_wrong_passphrase" ? "vault_wrong_passphrase" : code === "not_found" ? "not_found" : "forbidden",
              e instanceof Error ? e.message : "change failed",
            ),
          );
        }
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
          secure?: boolean;
          files?: Array<{ name: string; relativePath: string }>;
        };
        if (!body.id || !body.profileId || !body.catalogId || !body.files) {
          send(res, 400, apiError("invalid", "upload fields required"));
          return;
        }
        if (body.secure && !service.secureVaultStatus(body.profileId).unlocked) {
          send(res, 403, apiError("vault_locked", "Vault is locked"));
          return;
        }
        const batch = service.startUpload({
          id: body.id,
          profileId: body.profileId,
          locationId: body.locationId || "",
          catalogId: body.catalogId,
          albumId: body.albumId ?? null,
          duplicatePolicy: body.duplicatePolicy || "skip",
          secure: !!body.secure,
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
          format?: "jpeg" | "png" | "webp";
          quality?: number;
        };
        if (!body.profileId || !body.catalogId || !body.mode) {
          send(res, 400, apiError("invalid", "profileId, catalogId, mode required"));
          return;
        }
        const result = await service.exportEdit(body.profileId, body.catalogId, fileId, body.mode, {
          format: body.format,
          quality: body.quality,
        });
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
      if (req.method === "POST" && pathname === "/cache/clear") {
        const body = (await readJson(req)) as { catalogId?: string; category?: string };
        if (!body.catalogId) {
          send(res, 400, apiError("invalid", "catalogId required"));
          return;
        }
        service.clearCatalogCache(body.catalogId, body.category || "thumbnails");
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname === "/tasks") {
        send(res, 200, { tasks: service.listTasks() });
        return;
      }

      if (req.method === "POST" && pathname === "/organize/empty-folders") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          action?: "list" | "remove";
          paths?: string[];
        };
        if (!body.catalogId) {
          send(res, 400, apiError("invalid", "catalogId required"));
          return;
        }
        if (body.action === "remove") {
          send(res, 200, service.removeEmptyFolders(body.catalogId, body.paths));
        } else {
          send(res, 200, { folders: service.listEmptyFolders(body.catalogId) });
        }
        return;
      }

      if (req.method === "POST" && pathname === "/jobs/repair-scan") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          profileId?: string;
          fileIds?: string[];
          scopeMode?: "unhealthy" | "all";
          aiFillGreen?: boolean;
          strategies?: string[];
        };
        if (!body.catalogId || !body.profileId) {
          send(res, 400, apiError("invalid", "catalogId and profileId required"));
          return;
        }
        send(res, 200, {
          task: service.startRepairRecover(body.catalogId, body.profileId, {
            fileIds: body.fileIds,
            scopeMode: body.scopeMode,
            aiFillGreen: body.aiFillGreen,
            strategies: body.strategies as import("./repairRecovery.js").RepairStrategyId[] | undefined,
          }),
        });
        return;
      }
      if (req.method === "POST" && pathname === "/jobs/repair-recover") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          profileId?: string;
          fileIds?: string[];
          scopeMode?: "unhealthy" | "all";
          aiFillGreen?: boolean;
          strategies?: string[];
        };
        if (!body.catalogId || !body.profileId) {
          send(res, 400, apiError("invalid", "catalogId and profileId required"));
          return;
        }
        send(res, 200, {
          task: service.startRepairRecover(body.catalogId, body.profileId, {
            fileIds: body.fileIds,
            scopeMode: body.scopeMode,
            aiFillGreen: body.aiFillGreen,
            strategies: body.strategies as import("./repairRecovery.js").RepairStrategyId[] | undefined,
          }),
        });
        return;
      }
      if (req.method === "POST" && pathname === "/jobs/repair-apply") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          profileId?: string;
          jobId?: string;
          selections?: Array<{ fileId: string; strategyId: string }>;
        };
        if (!body.catalogId || !body.profileId || !body.jobId || !body.selections?.length) {
          send(res, 400, apiError("invalid", "catalogId, profileId, jobId, selections required"));
          return;
        }
        send(res, 200, {
          task: service.startRepairApply(body.catalogId, body.profileId, body.jobId, body.selections),
        });
        return;
      }
      if (req.method === "GET" && pathname.match(/^\/jobs\/repair-recover\/[^/]+\/manifest$/)) {
        const jobId = pathname.split("/")[3];
        const catalogId = url.searchParams.get("catalogId") || "";
        if (!catalogId || !jobId) {
          send(res, 400, apiError("invalid", "catalogId and jobId required"));
          return;
        }
        const manifest = service.getRepairManifest(catalogId, jobId);
        if (!manifest) {
          send(res, 404, apiError("not_found", "manifest not found"));
          return;
        }
        send(res, 200, { manifest });
        return;
      }
      if (
        req.method === "GET" &&
        pathname.match(/^\/items\/[^/]+\/repair-candidate$/)
      ) {
        const fileId = pathname.split("/")[2];
        const catalogId = url.searchParams.get("catalogId") || "";
        const jobId = url.searchParams.get("jobId") || "";
        const strategy = url.searchParams.get("strategy") || "";
        const preview = url.searchParams.get("preview") === "1";
        if (!catalogId || !jobId || !strategy) {
          send(res, 400, apiError("invalid", "catalogId, jobId, strategy required"));
          return;
        }
        const abs = service.resolveRepairCandidatePath(catalogId, jobId, fileId, strategy, preview);
        if (!abs) {
          send(res, 404, apiError("not_found", "candidate not found"));
          return;
        }
        const data = fs.readFileSync(abs);
        const ext = abs.toLowerCase();
        const type = ext.endsWith(".png")
          ? "image/png"
          : ext.endsWith(".webp")
            ? "image/webp"
            : "image/jpeg";
        res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
        res.end(data);
        return;
      }

      if (req.method === "POST" && pathname === "/jobs/straighten") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          profileId?: string;
          degrees?: number;
          fileIds?: string[];
        };
        if (!body.catalogId || !body.profileId || !body.fileIds?.length) {
          send(res, 400, apiError("invalid", "catalogId, profileId, fileIds required"));
          return;
        }
        send(res, 200, {
          task: service.startStraightenJob(
            body.catalogId,
            body.profileId,
            body.degrees || 0,
            body.fileIds,
          ),
        });
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/people\/[^/]+\/character-sheets$/)) {
        const personId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, { sheets: service.getCharacterSheets(profileId, personId) });
        return;
      }

      if (req.method === "POST" && pathname.match(/^\/people\/[^/]+\/character-sheets$/)) {
        const personId = pathname.split("/")[2];
        const body = (await readJson(req)) as {
          profileId?: string;
          catalogId?: string;
          action?: string;
          label?: string;
          era?: string | null;
          sheetId?: string;
          patch?: never;
        };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        if (body.action === "create") {
          send(res, 200, {
            sheet: service.addCharacterSheet(body.profileId, personId, body.label || "Sheet", body.era),
          });
          return;
        }
        if (body.action === "patch" && body.sheetId && body.patch) {
          send(res, 200, { sheet: service.patchCharacterSheet(body.profileId, body.sheetId, body.patch) });
          return;
        }
        if (body.action === "auto-build" && body.sheetId && body.catalogId) {
          send(res, 200, {
            sheet: await service.buildCharacterSheetSlots(
              body.profileId,
              body.catalogId,
              personId,
              body.sheetId,
            ),
          });
          return;
        }
        if (body.action === "export" && body.sheetId && body.catalogId) {
          send(res, 200, await service.exportCharacterSheet(body.profileId, body.catalogId, body.sheetId));
          return;
        }
        send(res, 400, apiError("invalid", "unknown character sheet action"));
        return;
      }

      if (req.method === "POST" && pathname === "/items/embed") {
        const body = (await readJson(req)) as {
          profileId?: string;
          fileIds?: string[];
          writeGps?: boolean;
        };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(
          res,
          200,
          {
            results: await service.embedItems(
              body.profileId,
              body.fileIds || [],
              !!body.writeGps,
            ),
          },
        );
        return;
      }

      if (req.method === "GET" && pathname === "/review/faces") {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const profileId = url.searchParams.get("profileId") || "";
        const filter = url.searchParams.get("filter") || "unassigned";
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, { faces: service.listReviewFaces(profileId, filter) });
        return;
      }

      if (req.method === "POST" && pathname === "/files/resolve-paths") {
        const body = (await readJson(req)) as { catalogId?: string; fileIds?: string[] };
        if (!body.catalogId || !body.fileIds?.length) {
          send(res, 400, apiError("invalid", "catalogId and fileIds required"));
          return;
        }
        const paths: Record<string, string | null> = {};
        const media: Record<
          string,
          { path: string | null; kind: string; duration: number | null; name?: string | null }
        > = {};
        for (const fileId of body.fileIds) {
          const resolved = await service.resolveMediaPath(body.catalogId, fileId, "original");
          const meta = service.getFileAnalyzeMeta(body.catalogId, fileId);
          const pathVal = resolved?.path ?? null;
          paths[fileId] = pathVal;
          media[fileId] = {
            path: pathVal,
            kind: meta?.kind ?? "photo",
            duration: meta?.duration ?? null,
            name: meta?.name ?? resolved?.name ?? null,
          };
        }
        send(res, 200, { paths, media });
        return;
      }

      if (req.method === "POST" && pathname === "/files/list-photos") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          force?: boolean;
          includeVideos?: boolean;
        };
        if (!body.catalogId) {
          send(res, 400, apiError("invalid", "catalogId required"));
          return;
        }
        send(res, 200, {
          fileIds: service.listPhotoIdsForScan(body.catalogId, {
            force: !!body.force,
            includeVideos: !!body.includeVideos,
          }),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/faces/ingest") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          profileId?: string;
          force?: boolean;
          faces?: Array<{
            id?: string;
            fileId: string;
            x: number;
            y: number;
            w: number;
            h: number;
            tier?: string;
            source?: string;
            embeddingBase64?: string | null;
          }>;
        };
        if (!body.catalogId || !body.profileId) {
          send(res, 400, apiError("invalid", "catalogId and profileId required"));
          return;
        }
        send(res, 200, {
          count: service.ingestFaceDetections(
            body.catalogId,
            body.profileId,
            body.faces || [],
            { force: !!body.force },
          ),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/faces/cluster") {
        const body = (await readJson(req)) as {
          profileId?: string;
          catalogId?: string;
          preset?: "strict" | "balanced" | "lenient" | "custom";
          previewOnly?: boolean;
          autoAssign?: boolean;
          thresholds?: { cluster: number; match: number; margin: number };
        };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, {
          result: service.clusterFaces(body.profileId, {
            catalogId: body.catalogId,
            preset: body.preset,
            thresholds: body.thresholds,
            previewOnly: !!body.previewOnly,
            autoAssign: !!body.autoAssign,
          }),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/faces/assign") {
        const body = (await readJson(req)) as {
          profileId?: string;
          faceId?: string;
          personId?: string;
        };
        if (!body.profileId || !body.faceId || !body.personId) {
          send(res, 400, apiError("invalid", "profileId, faceId, and personId required"));
          return;
        }
        try {
          service.assignFacePerson(body.profileId, body.faceId, body.personId);
          send(res, 200, { ok: true });
        } catch (e) {
          const errCode = (e as { code?: string }).code;
          const status = errCode === "not_found" ? 404 : 400;
          const apiCode = errCode === "not_found" ? "not_found" : "invalid";
          send(res, status, apiError(apiCode, e instanceof Error ? e.message : "assign failed"));
        }
        return;
      }

      if (req.method === "POST" && pathname === "/faces/reject") {
        const body = (await readJson(req)) as {
          profileId?: string;
          faceId?: string;
          personId?: string;
        };
        if (!body.profileId || !body.faceId || !body.personId) {
          send(res, 400, apiError("invalid", "profileId, faceId, and personId required"));
          return;
        }
        service.rejectFacePerson(body.profileId, body.faceId, body.personId);
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/faces/unassign") {
        const body = (await readJson(req)) as { profileId?: string; faceId?: string };
        if (!body.profileId || !body.faceId) {
          send(res, 400, apiError("invalid", "profileId and faceId required"));
          return;
        }
        service.unassignFacePerson(body.profileId, body.faceId);
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/faces\/[^/]+\/matches$/)) {
        const faceId = decodeURIComponent(pathname.split("/")[2] ?? "");
        const profileId = url.searchParams.get("profileId");
        if (!profileId || !faceId) {
          send(res, 400, apiError("invalid", "profileId and faceId required"));
          return;
        }
        const matches = service.faceMatchSuggestions(profileId, faceId);
        send(res, 200, { matches });
        return;
      }

      if (req.method === "POST" && pathname === "/faces/manual") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          profileId?: string;
          fileId?: string;
          x?: number;
          y?: number;
          w?: number;
          h?: number;
          personId?: string | null;
          embeddingBase64?: string | null;
        };
        if (
          !body.catalogId ||
          !body.profileId ||
          !body.fileId ||
          body.x == null ||
          body.y == null ||
          body.w == null ||
          body.h == null
        ) {
          send(res, 400, apiError("invalid", "catalogId, profileId, fileId, and box required"));
          return;
        }
        const created = service.createManualFace(body.catalogId, body.profileId, {
          fileId: body.fileId,
          x: body.x,
          y: body.y,
          w: body.w,
          h: body.h,
          personId: body.personId,
          embeddingBase64: body.embeddingBase64,
        });
        send(res, 200, created);
        return;
      }

      if (req.method === "POST" && pathname === "/faces/delete-manual") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          profileId?: string;
          faceId?: string;
        };
        if (!body.catalogId || !body.profileId || !body.faceId) {
          send(res, 400, apiError("invalid", "catalogId, profileId, and faceId required"));
          return;
        }
        try {
          service.deleteFace(body.catalogId, body.profileId, body.faceId);
          send(res, 200, { ok: true });
        } catch (e) {
          const errCode = (e as { code?: string }).code;
          send(
            res,
            errCode === "not_found" ? 404 : 400,
            apiError(errCode === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "delete failed"),
          );
        }
        return;
      }

      if (req.method === "POST" && pathname === "/faces/update-box") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          faceId?: string;
          x?: number;
          y?: number;
          w?: number;
          h?: number;
        };
        if (
          !body.catalogId ||
          !body.faceId ||
          body.x == null ||
          body.y == null ||
          body.w == null ||
          body.h == null
        ) {
          send(res, 400, apiError("invalid", "catalogId, faceId, and box required"));
          return;
        }
        try {
          service.updateFaceBox(body.catalogId, body.faceId, {
            x: body.x,
            y: body.y,
            w: body.w,
            h: body.h,
          });
          send(res, 200, { ok: true });
        } catch (e) {
          const errCode = (e as { code?: string }).code;
          send(
            res,
            errCode === "not_found" ? 404 : 400,
            apiError(
              errCode === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "update failed",
            ),
          );
        }
        return;
      }

      if (req.method === "POST" && pathname === "/faces/reviewed") {
        const body = (await readJson(req)) as { profileId?: string; faceId?: string };
        if (!body.profileId || !body.faceId) {
          send(res, 400, apiError("invalid", "profileId and faceId required"));
          return;
        }
        service.markFaceReviewed(body.profileId, body.faceId);
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/faces/include-back") {
        const body = (await readJson(req)) as { profileId?: string; faceId?: string };
        if (!body.profileId || !body.faceId) {
          send(res, 400, apiError("invalid", "profileId and faceId required"));
          return;
        }
        service.includeFaceBack(body.profileId, body.faceId);
        send(res, 200, { ok: true });
        return;
      }

      if (req.method === "POST" && pathname === "/faces/auto-assign") {
        const body = (await readJson(req)) as {
          profileId?: string;
          assignments?: Array<{ faceId: string; personId: string }>;
        };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        let assigned = 0;
        for (const row of body.assignments || []) {
          if (service.autoAssignFace(body.profileId, row.faceId, row.personId)) assigned += 1;
        }
        send(res, 200, { assigned, attempted: (body.assignments || []).length });
        return;
      }

      if (req.method === "POST" && pathname === "/jobs/geocode") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          profileId?: string;
          baseUrl?: string;
        };
        if (!body.catalogId || !body.profileId) {
          send(res, 400, apiError("invalid", "catalogId and profileId required"));
          return;
        }
        send(res, 200, {
          task: service.startGeocodeJob(body.catalogId, body.profileId, body.baseUrl),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/duplicates/scan") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          similar?: boolean;
          threshold?: number;
          keepMode?: "largest" | "oldest" | "newest";
        };
        send(
          res,
          200,
          {
            groups: service.scanDuplicates(body.catalogId!, {
              similar: body.similar,
              threshold: body.threshold,
              keepMode: body.keepMode,
            }),
          },
        );
        return;
      }
      if (req.method === "POST" && pathname.match(/^\/items\/[^/]+\/similar$/)) {
        const fileId = pathname.split("/")[2];
        const body = (await readJson(req)) as { catalogId?: string };
        send(res, 200, { fileIds: service.similarTo(body.catalogId!, fileId) });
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
      if (req.method === "POST" && pathname === "/organize/send-copy/plan") {
        const body = (await readJson(req)) as {
          profileId?: string;
          mounts?: Array<{ catalogId: string; rootPath: string; kind: string }>;
          fileIds?: string[];
          destCatalogId?: string;
          destRelative?: string;
          mode?: "move" | "copy";
        };
        if (!body.mounts || !body.destCatalogId || !body.destRelative || !body.fileIds) {
          send(res, 400, apiError("invalid", "mounts, destCatalogId, destRelative, fileIds required"));
          return;
        }
        send(
          res,
          200,
          {
            plan: service.sendCopyPlanForMounts({
              mounts: body.mounts,
              fileIds: body.fileIds,
              destCatalogId: body.destCatalogId,
              destRelative: body.destRelative,
              mode: body.mode || "copy",
            }),
          },
        );
        return;
      }
      if (req.method === "POST" && pathname === "/organize/send-copy/apply") {
        const body = (await readJson(req)) as {
          profileId?: string;
          destCatalogId?: string;
          plan?: never;
        };
        if (!body.profileId || !body.destCatalogId || !body.plan) {
          send(res, 400, apiError("invalid", "profileId, destCatalogId, plan required"));
          return;
        }
        send(res, 200, service.sendCopyApply(body.profileId, body.destCatalogId, body.plan));
        return;
      }

      if (req.method === "POST" && pathname === "/catalogs/nested-backups") {
        const body = (await readJson(req)) as { folderPath?: string };
        if (!body.folderPath) {
          send(res, 400, apiError("invalid", "folderPath required"));
          return;
        }
        send(res, 200, { nested: await service.nestedBackups(body.folderPath) });
        return;
      }

      if (req.method === "POST" && pathname === "/catalogs/detect-backup") {
        const body = (await readJson(req)) as { path?: string };
        if (!body.path) {
          send(res, 400, apiError("invalid", "path required"));
          return;
        }
        send(res, 200, { detection: service.detectBackup(body.path) });
        return;
      }

      if (req.method === "POST" && pathname.match(/^\/catalogs\/[^/]+\/unlock$/)) {
        const catalogId = pathname.split("/")[2];
        const body = (await readJson(req)) as {
          profileId?: string;
          locationId?: string;
          password?: string;
          rememberPassword?: boolean;
        };
        if (!body.profileId || !body.locationId || !body.password) {
          send(res, 400, apiError("invalid", "profileId, locationId, password required"));
          return;
        }
        try {
          send(
            res,
            200,
            await service.unlockBackupMount({
              catalogId,
              profileId: body.profileId,
              locationId: body.locationId,
              password: body.password,
              rememberPassword: !!body.rememberPassword,
            }),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(code === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "unlock failed"),
          );
        }
        return;
      }

      if (req.method === "POST" && pathname.match(/^\/catalogs\/[^/]+\/brute-unlock$/)) {
        const catalogId = pathname.split("/")[2];
        const body = (await readJson(req)) as {
          profileId?: string;
          locationId?: string;
          seedPasswords?: string[];
          resume?: boolean;
        };
        if (!body.profileId || !body.locationId) {
          send(res, 400, apiError("invalid", "profileId, locationId required"));
          return;
        }
        try {
          const task = await service.bruteUnlockMount({
            catalogId,
            profileId: body.profileId,
            locationId: body.locationId,
            seedPasswords: body.seedPasswords || [],
            resume: !!body.resume,
          });
          send(res, 200, { task });
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(code === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "brute failed"),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone-browser$/)) {
        const catalogId = pathname.split("/")[2];
        try {
          send(
            res,
            200,
            service.phoneBrowserForCatalog(catalogId, {
              profileId: url.searchParams.get("profileId") || undefined,
              locationId: url.searchParams.get("locationId") || undefined,
            }),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(code === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "phone browser failed"),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/contacts\/[^/]+$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const contactId = pathSegment(parts[5]);
        try {
          send(
            res,
            200,
            service.phoneContactDetail(catalogId, contactId, {
              profileId: url.searchParams.get("profileId") || undefined,
              locationId: url.searchParams.get("locationId") || undefined,
            }),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(
              code === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "contact detail failed",
            ),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/notes\/[^/]+$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const noteId = pathSegment(parts[5]);
        try {
          send(
            res,
            200,
            service.phoneNoteDetail(catalogId, noteId, {
              profileId: url.searchParams.get("profileId") || undefined,
              locationId: url.searchParams.get("locationId") || undefined,
            }),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(
              code === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "note detail failed",
            ),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/calendar\/[^/]+$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const eventId = pathSegment(parts[5]);
        try {
          send(
            res,
            200,
            service.phoneCalendarDetail(catalogId, eventId, {
              profileId: url.searchParams.get("profileId") || undefined,
              locationId: url.searchParams.get("locationId") || undefined,
            }),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(
              code === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "calendar detail failed",
            ),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/email\/[^/]+$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const mailId = pathSegment(parts[5]);
        try {
          send(
            res,
            200,
            service.phoneMailDetail(catalogId, mailId, {
              profileId: url.searchParams.get("profileId") || undefined,
              locationId: url.searchParams.get("locationId") || undefined,
            }),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(
              code === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "mail detail failed",
            ),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/calls\/[^/]+$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const callId = pathSegment(parts[5]);
        try {
          send(
            res,
            200,
            service.phoneCallDetail(catalogId, callId, {
              profileId: url.searchParams.get("profileId") || undefined,
              locationId: url.searchParams.get("locationId") || undefined,
            }),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(
              code === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "call detail failed",
            ),
          );
        }
        return;
      }

      if (
        req.method === "GET" &&
        pathname.match(/^\/catalogs\/[^/]+\/phone\/voicemail\/[^/]+\/audio$/)
      ) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const voicemailId = pathSegment(parts[5]);
        const abs = service.phoneVoicemailAudioPath(catalogId, voicemailId, {
          profileId: url.searchParams.get("profileId") || undefined,
          locationId: url.searchParams.get("locationId") || undefined,
        });
        if (!abs) {
          send(res, 404, apiError("not_found", "Voicemail audio not found"));
          return;
        }
        const st = fs.statSync(abs);
        const ext = path.extname(abs).toLowerCase();
        const ctype =
          ext === ".wav"
            ? "audio/wav"
            : ext === ".m4a"
              ? "audio/mp4"
              : ext === ".caf"
                ? "audio/x-caf"
                : "audio/amr";
        res.writeHead(200, {
          "Content-Type": ctype,
          "Content-Length": st.size,
          "Content-Disposition": `inline; filename="${path.basename(abs)}"`,
        });
        fs.createReadStream(abs).pipe(res);
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/[^/]+$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const category = parts[4] as
          | "messages"
          | "contacts"
          | "calendar"
          | "notes"
          | "email"
          | "calls"
          | "voicemail"
          | "web"
          | "apps"
          | "music"
          | "camera";
        try {
          send(res, 200, {
            items: service.phoneCategoryList(
              catalogId,
              category,
              url.searchParams.get("search") || undefined,
              {
                profileId: url.searchParams.get("profileId") || undefined,
                locationId: url.searchParams.get("locationId") || undefined,
              },
            ),
          });
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(code === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "phone list failed"),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/messages\/resolve$/)) {
        const catalogId = pathname.split("/")[2];
        const fileId = url.searchParams.get("fileId") || "";
        if (!fileId) {
          send(res, 400, apiError("invalid", "fileId required"));
          return;
        }
        try {
          const origin = service.phoneResolveMessageOrigin(catalogId, fileId, {
            profileId: url.searchParams.get("profileId") || undefined,
            locationId: url.searchParams.get("locationId") || undefined,
          });
          if (!origin) {
            send(res, 404, apiError("not_found", "Message origin not found"));
            return;
          }
          send(res, 200, origin);
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(
              code === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "resolve failed",
            ),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/messages\/chats\/[^/]+\/media$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const chatId = pathSegment(parts[6]);
        try {
          const result = service.phoneChatMedia(catalogId, chatId, {
            profileId: url.searchParams.get("profileId") || undefined,
            locationId: url.searchParams.get("locationId") || undefined,
          });
          send(res, 200, result);
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(code === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "chat media failed"),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/messages\/chats\/[^/]+$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const chatId = pathSegment(parts[6]);
        try {
          const result = service.phoneChatMessages(catalogId, chatId, {
            beforeId: url.searchParams.get("beforeId") || undefined,
            afterId: url.searchParams.get("afterId") || undefined,
            aroundId: url.searchParams.get("aroundId") || undefined,
            aroundFileId: url.searchParams.get("aroundFileId") || undefined,
            limit: url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : undefined,
            profileId: url.searchParams.get("profileId") || undefined,
            locationId: url.searchParams.get("locationId") || undefined,
          });
          send(res, 200, result);
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(code === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "chat failed"),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/apps\/[^/]+\/chats$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const app = decodeURIComponent(parts[5] || "");
        try {
          send(res, 200, {
            items: service.phoneAppChats(catalogId, app, {
              profileId: url.searchParams.get("profileId") || undefined,
              locationId: url.searchParams.get("locationId") || undefined,
              appKey: url.searchParams.get("appKey") || undefined,
            }),
          });
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(code === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "app chats failed"),
          );
        }
        return;
      }

      if (req.method === "POST" && pathname.match(/^\/catalogs\/[^/]+\/phone\/apps\/[^/]+\/unlock$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const app = decodeURIComponent(parts[5] || "");
        try {
          const body = (await readJson(req)) as {
            key?: string;
            profileId?: string;
            locationId?: string;
            remember?: boolean;
          };
          if (!body.key) {
            send(res, 400, apiError("invalid", "key required"));
            return;
          }
          send(
            res,
            200,
            service.phoneUnlockApp(catalogId, app, {
              key: body.key,
              profileId: body.profileId,
              locationId: body.locationId,
              remember: body.remember,
            }),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(code === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "app unlock failed"),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/apps\/[^/]+\/files$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const appId = parts[5];
        try {
          send(res, 200, {
            items: service.phoneAppFiles(catalogId, appId, url.searchParams.get("path") || undefined),
          });
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(code === "not_found" ? "not_found" : "invalid", e instanceof Error ? e.message : "app files failed"),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/catalogs\/[^/]+\/phone\/apps\/[^/]+\/file$/)) {
        const parts = pathname.split("/");
        const catalogId = parts[2];
        const appId = parts[5];
        const filePath = url.searchParams.get("path") || "";
        const abs = service.phoneAppFilePath(catalogId, appId, filePath);
        if (!abs) {
          send(res, 404, apiError("not_found", "File not found"));
          return;
        }
        const st = fs.statSync(abs);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": st.size,
          "Content-Disposition": `attachment; filename="${path.basename(abs)}"`,
        });
        fs.createReadStream(abs).pipe(res);
        return;
      }

      if (req.method === "POST" && pathname === "/export/phone-forensic") {
        const body = (await readJson(req)) as {
          catalogId?: string;
          outDir?: string;
          profileId?: string;
          locationId?: string;
        };
        try {
          send(
            res,
            200,
            service.exportPhoneForensic(body.catalogId!, body.outDir!, {
              profileId: body.profileId,
              locationId: body.locationId,
            }),
          );
        } catch (e) {
          const code = (e as Error & { code?: string }).code;
          send(
            res,
            code === "not_found" ? 404 : 400,
            apiError(
              code === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "phone export failed",
            ),
          );
        }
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
      if (req.method === "POST" && pathname === "/export/merge-backups") {
        const body = (await readJson(req)) as {
          catalogIds?: string[];
          outDir?: string;
        };
        if (!body.catalogIds?.length || body.catalogIds.length < 2 || !body.outDir) {
          send(res, 400, apiError("invalid", "catalogIds (≥2) and outDir required"));
          return;
        }
        try {
          send(res, 200, service.mergeBackupExport(body.catalogIds, body.outDir));
        } catch (e) {
          const err = e as { message?: string };
          send(res, 400, apiError("invalid", err.message || "Merge failed"));
        }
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

      if (req.method === "GET" && pathname.match(/^\/items\/[^/]+\/faces$/)) {
        const fileId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, { faces: service.facesForFile(profileId, fileId) });
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/items\/[^/]+\/person-tags$/)) {
        const fileId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, { people: service.listPersonTagsForFile(profileId, fileId) });
        return;
      }

      if (req.method === "POST" && pathname === "/person-tags") {
        const body = (await readJson(req)) as {
          profileId?: string;
          fileId?: string;
          personId?: string;
          action?: "tag" | "untag";
        };
        if (!body.profileId || !body.fileId || !body.personId) {
          send(res, 400, apiError("invalid", "profileId, fileId, and personId required"));
          return;
        }
        try {
          if (body.action === "untag") {
            service.untagPersonOnFile(body.profileId, body.fileId, body.personId);
          } else {
            service.tagPersonOnFile(body.profileId, body.fileId, body.personId);
          }
          send(res, 200, { ok: true });
        } catch (e) {
          const errCode = (e as { code?: string }).code;
          send(
            res,
            errCode === "not_found" ? 404 : 400,
            apiError(
              errCode === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "person tag failed",
            ),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/people\/[^/]+\/reference-photos$/)) {
        const personId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        const excludeFileId = url.searchParams.get("excludeFileId") || undefined;
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, {
          photos: service.referencePhotosForPerson(profileId, personId, excludeFileId),
        });
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/people\/[^/]+\/photos$/)) {
        const personId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        const limit = Number(url.searchParams.get("limit") || "48");
        const offset = Number(url.searchParams.get("offset") || "0");
        const sortParam = url.searchParams.get("sort");
        const sort = sortParam === "oldest" ? "oldest" : "newest";
        send(res, 200, service.listPersonPhotos(profileId, personId, { limit, offset, sort }));
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/people\/[^/]+\/faces$/)) {
        const personId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        try {
          send(res, 200, service.listPersonFaces(profileId, personId));
        } catch (e) {
          const errCode = (e as { code?: string }).code;
          send(
            res,
            errCode === "not_found" ? 404 : 400,
            apiError(
              errCode === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "list faces failed",
            ),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/people\/[^/]+\/similar-faces$/)) {
        const personId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        const limitRaw = Number(url.searchParams.get("limit") || 50);
        try {
          send(res, 200, {
            faces: service.listSimilarFacesForPerson(profileId, personId, {
              limit: Number.isFinite(limitRaw) ? limitRaw : 50,
            }),
          });
        } catch (e) {
          const errCode = (e as { code?: string }).code;
          send(
            res,
            errCode === "not_found" ? 404 : 400,
            apiError(
              errCode === "not_found" ? "not_found" : "invalid",
              e instanceof Error ? e.message : "similar faces failed",
            ),
          );
        }
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/people\/[^/]+\/avatar$/)) {
        const personId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        const buf = service.personAvatarJpeg(profileId, personId);
        if (buf?.length) {
          res.writeHead(200, {
            "Content-Type": "image/jpeg",
            "Content-Length": buf.length,
            "Cache-Control": "private, max-age=3600",
          });
          res.end(buf);
          return;
        }
        // Fall back to thumbnail face crop when durable file missing.
        const people = service.listPeople(profileId);
        const person = people.find((p) => p.id === personId);
        const faceId = person?.thumbnailFaceId;
        if (faceId) {
          const crop = await service.faceCropPng(profileId, faceId);
          if (crop) {
            res.writeHead(200, {
              "Content-Type": "image/jpeg",
              "Content-Length": crop.buffer.length,
              "Cache-Control": "private, max-age=3600",
            });
            res.end(crop.buffer);
            return;
          }
        }
        send(res, 404, apiError("not_found", "Person avatar not found"));
        return;
      }

      if (req.method === "GET" && pathname.match(/^\/faces\/[^/]+\/crop$/)) {
        const faceId = pathname.split("/")[2];
        const profileId = url.searchParams.get("profileId") || "";
        if (!profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        const crop = await service.faceCropPng(profileId, faceId);
        if (!crop) {
          send(res, 404, apiError("not_found", "Face crop not found"));
          return;
        }
        res.writeHead(200, {
          "Content-Type": "image/jpeg",
          "Content-Length": crop.buffer.length,
          "Cache-Control": "private, max-age=3600",
        });
        res.end(crop.buffer);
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
  // Undici drops idle sockets after 4s. Node's default keep-alive is 5s, so the
  // server RSTs a connection the gateway is about to reuse (ECONNRESET).
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  return server;
}
