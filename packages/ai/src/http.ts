import http from "node:http";
import { apiError } from "@mediamaster/shared";
import type { AiQueue, AnalyzeOptions, GenerateOptions } from "./queue.js";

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

export function createAiServer(queue: AiQueue, token: string): http.Server {
  const server = http.createServer(async (req, res) => {
    try {
      if (req.headers["x-internal-token"] !== token) {
        send(res, 401, apiError("forbidden", "Invalid internal token"));
        return;
      }
      const url = new URL(req.url || "/", "http://127.0.0.1");

      if (req.method === "GET" && url.pathname === "/health") {
        send(res, 200, { ok: true, role: "ai", pid: process.pid, jobs: queue.list().length });
        return;
      }

      if (req.method === "POST" && url.pathname === "/jobs/fixture") {
        const body = (await readJson(req)) as { profileId?: string; durationMs?: number };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        const task = queue.startFixture(body.profileId, body.durationMs ?? 30_000);
        send(res, 200, { task });
        return;
      }

      if (req.method === "POST" && url.pathname === "/jobs/analyze") {
        const body = (await readJson(req)) as AnalyzeOptions;
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, { task: queue.startAnalyze(body) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/jobs/reembed") {
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, { task: queue.startReembed(body.profileId) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/jobs/cluster") {
        const body = (await readJson(req)) as {
          profileId?: string;
          catalogId?: string;
          preset?: "strict" | "balanced" | "lenient" | "custom";
          autoAssign?: boolean;
        };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, {
          task: queue.startCluster(body.profileId, body.preset ?? "balanced", {
            catalogId: body.catalogId,
            autoAssign: !!body.autoAssign,
          }),
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/jobs/auto-assign") {
        const body = (await readJson(req)) as {
          profileId?: string;
          catalogId?: string;
          previewOnly?: boolean;
          likenessPreset?: "strict" | "balanced" | "lenient" | "custom";
        };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, {
          task: queue.startAutoAssign(body.profileId, !!body.previewOnly, {
            catalogId: body.catalogId,
            likenessPreset: body.likenessPreset,
          }),
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/jobs/generate") {
        const body = (await readJson(req)) as GenerateOptions & { referenceIds?: string[] };
        if (!body.profileId || !body.prompt || !body.mode) {
          send(res, 400, apiError("invalid", "profileId, mode, prompt required"));
          return;
        }
        const refs = Array.isArray(body.referenceIds) ? body.referenceIds : [];
        if (refs.length > 7) {
          send(res, 400, apiError("invalid", "At most 7 reference photos are allowed"));
          return;
        }
        if (body.mode === "video") {
          const preset = String(body.workflowPreset || body.model || "").trim();
          const provider = body.provider || "comfyui";
          const knownVideo =
            !preset ||
            preset === "wan-video" ||
            preset === "minimax-h3" ||
            preset === "face-swap-video" ||
            preset.startsWith("wan-video") ||
            preset.startsWith("minimax");
          if ((provider !== "comfyui" && provider !== "xai") || !knownVideo) {
            send(
              res,
              400,
              apiError("video_preset_unavailable", "Video preset is not available for this provider"),
            );
            return;
          }
        }
        send(res, 200, { task: queue.startGenerate(body) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/assistant/chat") {
        const body = (await readJson(req)) as {
          profileId?: string;
          message?: string;
          capabilities?: import("@mediamaster/shared").AssistantCapabilities;
          chatEndpoint?: { url?: string; model?: string; apiKey?: string; systemPrompt?: string };
          selectedIds?: string[];
          context?: import("@mediamaster/shared").AssistantChatContext;
          catalogIds?: string[];
          restriction?: string;
        };
        if (!body.profileId || !body.message) {
          send(res, 400, apiError("invalid", "profileId and message required"));
          return;
        }
        send(
          res,
          200,
          await queue.assistantChat(body.profileId, body.message, {
            capabilities: body.capabilities,
            chatEndpoint: body.chatEndpoint,
            selectedIds: body.selectedIds,
            context: body.context,
            catalogIds: body.catalogIds,
            restriction: body.restriction,
          }),
        );
        return;
      }

      if (req.method === "POST" && url.pathname === "/assistant/confirm") {
        const body = (await readJson(req)) as { id?: string };
        if (!body.id) {
          send(res, 400, apiError("invalid", "id required"));
          return;
        }
        send(res, 200, queue.confirmAction(body.id));
        return;
      }

      if (req.method === "GET" && url.pathname === "/likeness-presets") {
        send(res, 200, { presets: queue.likenessPresets() });
        return;
      }

      if (req.method === "GET" && url.pathname === "/models/status") {
        send(res, 200, queue.modelInstallStatus());
        return;
      }

      if (req.method === "POST" && url.pathname === "/models/download-essential") {
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, { task: queue.startDownloadEssential(body.profileId) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/models/download-enhanced") {
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, { task: queue.startDownloadEnhanced(body.profileId) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/models/download-nsfw") {
        const body = (await readJson(req)) as { profileId?: string };
        if (!body.profileId) {
          send(res, 400, apiError("invalid", "profileId required"));
          return;
        }
        send(res, 200, { task: queue.startDownloadNsfw(body.profileId) });
        return;
      }

      if (req.method === "POST" && url.pathname === "/tasks/cancel") {
        const body = (await readJson(req)) as { taskId?: string };
        if (!body.taskId) {
          send(res, 400, apiError("invalid", "taskId required"));
          return;
        }
        send(res, 200, { cancelled: queue.cancel(body.taskId) });
        return;
      }

      if (req.method === "GET" && url.pathname === "/tasks") {
        send(res, 200, { tasks: queue.list() });
        return;
      }

      send(res, 404, apiError("not_found", "Unknown AI route"));
    } catch (e) {
      console.error(e);
      send(res, 500, apiError("invalid", e instanceof Error ? e.message : "error"));
    }
  });
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  return server;
}
