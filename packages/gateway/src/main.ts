import { newToken } from "@mediamaster/shared";
import { ensureAnalyzeSettingsMigrated } from "./analyzeSettings.js";
import { openDeploymentDb, getSetting } from "./db/deployment.js";
import { createGatewayServer } from "./http.js";
import { importMediaManagerAiSettings } from "./importMediaManagerAi.js";
import { seedGoogleOauthFromLocalFile } from "./oauthSeed.js";
import { defaultDataDir, ensureDataLayout } from "./paths.js";
import { SseHub } from "./sse.js";
import { Supervisor } from "./supervisor.js";
import { WorkerClient } from "./workers.js";

const supervised = process.argv.includes("--supervised") || process.env.MEDIAMASTER_SUPERVISED === "1";
const dataDir = process.env.MEDIAMASTER_DATA_DIR || defaultDataDir();
ensureDataLayout(dataDir);

const db = openDeploymentDb(dataDir);
seedGoogleOauthFromLocalFile(db, dataDir);
{
  const aiImport = importMediaManagerAiSettings(db, dataDir);
  if (aiImport.imported) {
    console.log(
      `[gateway] Imported MediaManager AI settings (${aiImport.fields} fields, ${aiImport.secrets} secrets)`,
    );
  }
}
ensureAnalyzeSettingsMigrated(db);
const bind = getSetting(db, "bind_address") || "127.0.0.1";
const authRequired = getSetting(db, "auth_required") === "true";

// Assumption Q10: non-loopback bind refuses unless auth required
const isLoopback = bind === "127.0.0.1" || bind === "localhost" || bind === "::1";
if (!isLoopback && !authRequired) {
  console.error("[gateway] Refusing non-loopback bind without auth_required (Assumption Q10)");
  process.exit(1);
}

const port = Number(process.env.MEDIAMASTER_PORT || getSetting(db, "public_port") || 8787);
const publicBase = process.env.MEDIAMASTER_PUBLIC_BASE || `http://${bind === "0.0.0.0" ? "127.0.0.1" : bind}:${port}`;

if (!process.env.MEDIAMASTER_INTERNAL_TOKEN) {
  process.env.MEDIAMASTER_INTERNAL_TOKEN = newToken();
}

const supervisor = new Supervisor({
  dataDir,
  gatewayPort: port,
  supervised,
  token: process.env.MEDIAMASTER_INTERNAL_TOKEN,
});
const workers = new WorkerClient(supervisor);
const sse = new SseHub();

const server = createGatewayServer({
  db,
  dataDir,
  supervisor,
  workers,
  sse,
  publicBase,
});

supervisor.start();

server.listen(port, bind, () => {
  console.log(`[gateway] listening on ${bind}:${port} supervised=${supervised} pid=${process.pid}`);
  console.log(`[gateway] data dir ${dataDir}`);
});

// Periodic health SSE
setInterval(() => {
  sse.broadcast({
    type: "health",
    health: {
      gateway: "up",
      catalogue: supervisor.state.catalogue,
      ai: supervisor.state.ai,
      pid: {
        gateway: process.pid,
        catalogue: supervisor.state.cataloguePid,
        ai: supervisor.state.aiPid,
      },
    },
  });
}, 5000);

async function shutdown() {
  console.log("[gateway] shutting down");
  await supervisor.stop();
  server.close();
  db.close();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
