import http from "node:http";
import { apiError } from "@mediamaster/shared";
import type { AiQueue } from "./queue.js";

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
  return http.createServer(async (req, res) => {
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
}
