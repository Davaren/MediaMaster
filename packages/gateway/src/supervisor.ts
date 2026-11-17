import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { newToken } from "@mediamaster/shared";

export type WorkerStatus = "up" | "down" | "starting";

export type SupervisorState = {
  token: string;
  cataloguePort: number;
  aiPort: number;
  catalogue: WorkerStatus;
  ai: WorkerStatus;
  cataloguePid: number | null;
  aiPid: number | null;
};

type ChildSlot = {
  name: "catalogue" | "ai";
  proc: ChildProcess | null;
  port: number;
  restarts: number;
  stopping: boolean;
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

export class Supervisor {
  readonly state: SupervisorState;
  private catalogue: ChildSlot;
  private ai: ChildSlot;
  private dataDir: string;
  private gatewayPort: number;
  private enabled: boolean;
  private pollTimer: NodeJS.Timeout | null = null;

  constructor(opts: {
    dataDir: string;
    gatewayPort: number;
    cataloguePort?: number;
    aiPort?: number;
    supervised: boolean;
    token?: string;
  }) {
    this.dataDir = opts.dataDir;
    this.gatewayPort = opts.gatewayPort;
    this.enabled = opts.supervised;
    const token = opts.token || process.env.MEDIAMASTER_INTERNAL_TOKEN || newToken();
    const cataloguePort = opts.cataloguePort ?? Number(process.env.MEDIAMASTER_CATALOGUE_PORT || 8791);
    const aiPort = opts.aiPort ?? Number(process.env.MEDIAMASTER_AI_PORT || 8792);
    this.state = {
      token,
      cataloguePort,
      aiPort,
      catalogue: "starting",
      ai: "starting",
      cataloguePid: null,
      aiPid: null,
    };
    this.catalogue = {
      name: "catalogue",
      proc: null,
      port: cataloguePort,
      restarts: 0,
      stopping: false,
    };
    this.ai = { name: "ai", proc: null, port: aiPort, restarts: 0, stopping: false };
  }

  start(): void {
    if (!this.enabled) {
      this.pollTimer = setInterval(() => {
        void this.probe("catalogue");
        void this.probe("ai");
      }, 2000);
      void this.probe("catalogue");
      void this.probe("ai");
      return;
    }
    this.spawnWorker(this.catalogue);
    this.spawnWorker(this.ai);
    setTimeout(() => this.assertSeparate(), 800);
  }

  private assertSeparate(): void {
    if (
      this.state.cataloguePid &&
      this.state.aiPid &&
      this.state.cataloguePid === this.state.aiPid
    ) {
      console.error("[supervisor] catalogue and AI resolved to the same PID — refusing");
      process.exit(1);
    }
  }

  private workerEntry(name: "catalogue" | "ai"): { cmd: string; args: string[] } {
    const pkg = name === "catalogue" ? "catalogue" : "ai";
    const dist = path.join(repoRoot, "packages", pkg, "dist", "main.js");
    const src = path.join(repoRoot, "packages", pkg, "src", "main.ts");
    // When the gateway itself is running under tsx (dev), prefer source so
    // catalogue/ai pick up edits without a stale dist/ rebuild.
    // tsx flags often land in execArgv (--import/--require), not argv.
    const tsxMarker = (a: string) => /(?:^|[\\/])tsx(?:[\\/]|$)/i.test(a) || a === "tsx";
    const runningUnderTsx =
      process.execArgv.some(tsxMarker) ||
      process.argv.some(tsxMarker) ||
      !!process.env.TSX_TSCONFIG_PATH;
    const preferSrc = runningUnderTsx || process.env.MEDIAMASTER_USE_SRC === "1";
    if (fs.existsSync(dist) && !preferSrc) {
      return { cmd: process.execPath, args: [dist] };
    }
    const tsxCli = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
    return { cmd: process.execPath, args: [tsxCli, src] };
  }

  private spawnWorker(slot: ChildSlot): void {
    slot.stopping = false;
    const { cmd, args } = this.workerEntry(slot.name);
    const env = {
      ...process.env,
      MEDIAMASTER_DATA_DIR: this.dataDir,
      MEDIAMASTER_INTERNAL_TOKEN: this.state.token,
      MEDIAMASTER_CATALOGUE_PORT: String(this.catalogue.port),
      MEDIAMASTER_AI_PORT: String(this.ai.port),
      MEDIAMASTER_CATALOGUE_URL: `http://127.0.0.1:${this.catalogue.port}`,
      MEDIAMASTER_MODELS_DIR: path.join(this.dataDir, "models"),
      MEDIAMASTER_GATEWAY_EVENT_URL: `http://127.0.0.1:${this.gatewayPort}/internal/events`,
    };
    if (slot.name === "catalogue") this.state.catalogue = "starting";
    else this.state.ai = "starting";

    const proc = spawn(cmd, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    slot.proc = proc;
    if (slot.name === "catalogue") this.state.cataloguePid = proc.pid ?? null;
    else this.state.aiPid = proc.pid ?? null;

    proc.stdout?.on("data", (d) => process.stdout.write(`[${slot.name}] ${d}`));
    proc.stderr?.on("data", (d) => process.stderr.write(`[${slot.name}] ${d}`));
    proc.on("exit", (code) => {
      console.warn(`[supervisor] ${slot.name} exited code=${code}`);
      if (slot.name === "catalogue") {
        this.state.catalogue = "down";
        this.state.cataloguePid = null;
      } else {
        this.state.ai = "down";
        this.state.aiPid = null;
      }
      slot.proc = null;
      if (!slot.stopping) {
        const delay = Math.min(30_000, 500 * 2 ** slot.restarts);
        slot.restarts += 1;
        console.log(`[supervisor] restarting ${slot.name} in ${delay}ms`);
        setTimeout(() => this.spawnWorker(slot), delay);
      }
    });

    void this.waitHealthy(slot);
  }

  private async waitHealthy(slot: ChildSlot): Promise<void> {
    for (let i = 0; i < 40; i++) {
      const ok = await this.probe(slot.name);
      if (ok) {
        slot.restarts = 0;
        return;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  private async probe(name: "catalogue" | "ai"): Promise<boolean> {
    const port = name === "catalogue" ? this.state.cataloguePort : this.state.aiPort;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { "x-internal-token": this.state.token },
      });
      if (res.ok) {
        const body = (await res.json()) as { pid?: number };
        if (name === "catalogue") {
          this.state.catalogue = "up";
          this.state.cataloguePid = body.pid ?? this.state.cataloguePid;
        } else {
          this.state.ai = "up";
          this.state.aiPid = body.pid ?? this.state.aiPid;
        }
        return true;
      }
    } catch {
      /* down */
    }
    if (name === "catalogue") {
      this.state.catalogue = this.enabled && this.catalogue.proc ? "starting" : "down";
    } else {
      this.state.ai = this.enabled && this.ai.proc ? "starting" : "down";
    }
    return false;
  }

  async stop(): Promise<void> {
    if (this.pollTimer) clearInterval(this.pollTimer);
    for (const slot of [this.catalogue, this.ai]) {
      slot.stopping = true;
      if (slot.proc && !slot.proc.killed) slot.proc.kill();
    }
  }
}
