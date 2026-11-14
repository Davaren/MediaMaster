import fs from "node:fs";
import path from "node:path";
import { ensureDataLayout, defaultDataDir } from "./paths.js";
import { CatalogService } from "./service.js";
import { createCatalogueServer } from "./http.js";

const dataDir = process.env.MEDIAMASTER_DATA_DIR || defaultDataDir();
const token = process.env.MEDIAMASTER_INTERNAL_TOKEN || "";
const port = Number(process.env.MEDIAMASTER_CATALOGUE_PORT || "8791");
const gatewayEventUrl = process.env.MEDIAMASTER_GATEWAY_EVENT_URL || "";

if (!token) {
  console.error("MEDIAMASTER_INTERNAL_TOKEN is required");
  process.exit(1);
}

ensureDataLayout(dataDir);
const service = new CatalogService(dataDir);

service.onEvent = (event) => {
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

service.resumePendingEnrichment();

const server = createCatalogueServer(service, token);
server.listen(port, "127.0.0.1", () => {
  console.log(`[catalogue] listening on 127.0.0.1:${port} pid=${process.pid}`);
});

function shutdown() {
  console.log("[catalogue] shutting down");
  server.close();
  service.shutdown();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

function noteFatal(kind: string, err: unknown): void {
  const line = `[catalogue] ${kind}: ${err instanceof Error ? err.stack || err.message : String(err)}\n`;
  console.error(line);
  try {
    fs.appendFileSync(path.join(dataDir, "diagnostics", "catalogue-crash.log"), line);
  } catch {
    /* ignore */
  }
}

process.on("uncaughtException", (err) => {
  noteFatal("uncaughtException", err);
  process.exit(1);
});
process.on("unhandledRejection", (err) => {
  noteFatal("unhandledRejection", err);
  process.exit(1);
});
