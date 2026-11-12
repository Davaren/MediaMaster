import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DeploymentDb } from "./db/deployment.js";
import { updateProvider } from "./oauth.js";

type OauthLocalFile = {
  enabled?: boolean;
  web?: {
    client_id?: string;
    client_secret?: string;
    redirect_uri?: string;
    project_id?: string;
  };
};

/**
 * Load Google OAuth defaults from a local secrets file (never committed).
 * Search order:
 * 1. MEDIAMASTER_OAUTH_FILE
 * 2. <dataDir>/secrets/oauth.local.json
 * 3. <repo>/config/oauth.local.json
 */
export function seedGoogleOauthFromLocalFile(db: DeploymentDb, dataDir: string): void {
  const candidates = [
    process.env.MEDIAMASTER_OAUTH_FILE,
    path.join(dataDir, "secrets", "oauth.local.json"),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../config/oauth.local.json"),
  ].filter(Boolean) as string[];

  let filePath: string | null = null;
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      filePath = p;
      break;
    }
  }
  if (!filePath) return;

  let parsed: OauthLocalFile;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as OauthLocalFile;
  } catch (e) {
    console.warn(`[oauth] failed to read ${filePath}:`, e instanceof Error ? e.message : e);
    return;
  }

  const clientId = parsed.web?.client_id?.trim();
  const clientSecret = parsed.web?.client_secret?.trim();
  if (!clientId || !clientSecret || clientSecret.startsWith("YOUR_")) {
    console.warn(`[oauth] ${filePath} missing real client_id/client_secret; skipping seed`);
    return;
  }

  const existing = db
    .prepare(`SELECT client_id, secret_ptr, enabled FROM oauth_provider WHERE id = 'google'`)
    .get() as { client_id: string | null; secret_ptr: string | null; enabled: number } | undefined;

  // Seed when unset, or refresh secret when client_id matches and file is present (dev convenience).
  const shouldSeed =
    !existing?.client_id ||
    !existing?.secret_ptr ||
    existing.client_id === clientId;

  if (!shouldSeed) {
    console.log("[oauth] google provider already configured with a different client_id; leaving as-is");
    return;
  }

  const redirectUri =
    parsed.web?.redirect_uri ||
    process.env.MEDIAMASTER_PUBLIC_BASE?.replace(/\/$/, "") + "/api/auth/callback" ||
    "http://127.0.0.1:8787/api/auth/callback";

  // Also mirror into dataDir/secrets for runtime-only copy
  const mirrorDir = path.join(dataDir, "secrets");
  fs.mkdirSync(mirrorDir, { recursive: true });
  const mirror = path.join(mirrorDir, "oauth.local.json");
  if (path.resolve(filePath) !== path.resolve(mirror)) {
    fs.copyFileSync(filePath, mirror);
    try {
      fs.chmodSync(mirror, 0o600);
    } catch {
      /* windows */
    }
  }

  updateProvider(db, dataDir, "google", {
    enabled: parsed.enabled !== false,
    clientId,
    clientSecret,
    redirectUri,
  });
  console.log(`[oauth] seeded Google provider from ${filePath} (secret stored encrypted; not logged)`);
}
