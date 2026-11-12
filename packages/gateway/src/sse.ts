import type http from "node:http";
import type { SseEvent } from "@mediamaster/shared";

type Client = {
  res: http.ServerResponse;
  profileId: string;
};

export class SseHub {
  private clients = new Set<Client>();

  add(res: http.ServerResponse, profileId: string): void {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "Access-Control-Allow-Origin": "*",
    });
    res.write(`event: ready\ndata: {}\n\n`);
    const client: Client = { res, profileId };
    this.clients.add(client);
    res.on("close", () => this.clients.delete(client));
  }

  broadcast(event: SseEvent): void {
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const c of this.clients) {
      if (event.type === "catalog.changed" || event.type === "profile.changed") {
        if (event.profileId !== c.profileId) continue;
      }
      if (event.type === "upload.progress" && event.upload.profileId !== c.profileId) continue;
      try {
        c.res.write(payload);
      } catch {
        this.clients.delete(c);
      }
    }
  }

  // Tasks: only send to matching profile
  broadcastTask(event: Extract<SseEvent, { type: "task.progress" | "task.finished" }>): void {
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const c of this.clients) {
      if (event.task.profileId !== c.profileId) continue;
      try {
        c.res.write(payload);
      } catch {
        this.clients.delete(c);
      }
    }
  }
}
