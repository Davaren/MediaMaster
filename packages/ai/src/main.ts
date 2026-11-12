import { AiQueue } from "./queue.js";
import { createAiServer } from "./http.js";

const token = process.env.MEDIAMASTER_INTERNAL_TOKEN || "";
const port = Number(process.env.MEDIAMASTER_AI_PORT || "8792");
const gatewayEventUrl = process.env.MEDIAMASTER_GATEWAY_EVENT_URL || "";

if (!token) {
  console.error("MEDIAMASTER_INTERNAL_TOKEN is required");
  process.exit(1);
}

const queue = new AiQueue();
queue.onEvent = (event) => {
  if (!gatewayEventUrl) return;
  void fetch(gatewayEventUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-internal-token": token,
    },
    body: JSON.stringify(event),
  }).catch(() => undefined);
};

const server = createAiServer(queue, token);
server.listen(port, "127.0.0.1", () => {
  console.log(`[ai] listening on 127.0.0.1:${port} pid=${process.pid}`);
});

function shutdown() {
  console.log("[ai] shutting down");
  server.close();
  queue.shutdown();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
