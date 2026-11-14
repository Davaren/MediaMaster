import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TaskProgress } from "@mediamaster/shared";
import type { DeploymentDb } from "./db/deployment.js";
import { scrubProfileSettingsForClient } from "./settingsScrub.js";

const PACKAGE_VERSION = (() => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkgPath = path.resolve(here, "../package.json");
  try {
    const raw = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return raw.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

export function gatewayAppVersion(): string {
  return PACKAGE_VERSION;
}

export function collectRecentTaskErrors(tasks: TaskProgress[]): TaskProgress[] {
  return tasks.filter((t) => t.state === "error").slice(0, 20);
}

export type DiagnosticsBundleInput = {
  profileId: string;
  settings: Record<string, unknown>;
  taskErrors: TaskProgress[];
};

export function buildDiagnosticsBundlePayload(input: DiagnosticsBundleInput): Record<string, unknown> {
  return {
    version: gatewayAppVersion(),
    time: Date.now(),
    profileId: input.profileId,
    settings: scrubProfileSettingsForClient(input.settings),
    taskErrors: input.taskErrors.map((t) => ({
      id: t.id,
      profileId: t.profileId,
      track: t.track,
      type: t.type,
      state: t.state,
      phase: t.phase,
      message: t.message,
    })),
  };
}

export function writeDiagnosticsBundle(
  dataDir: string,
  payload: Record<string, unknown>,
): string {
  const out = path.join(dataDir, "diagnostics", `bundle-${Date.now()}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(payload, null, 2), "utf8");
  return out;
}

export function loadAllProfileSettingsRedacted(db: DeploymentDb): Record<string, Record<string, unknown>> {
  const rows = db
    .prepare(`SELECT profile_id, json FROM profile_setting`)
    .all() as { profile_id: string; json: string }[];
  const out: Record<string, Record<string, unknown>> = {};
  for (const row of rows) {
    try {
      out[row.profile_id] = scrubProfileSettingsForClient(
        JSON.parse(row.json) as Record<string, unknown>,
      );
    } catch {
      out[row.profile_id] = {};
    }
  }
  return out;
}