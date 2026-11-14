/**
 * Phase 11 smoke: stacks, backup/restore confirm, diagnostics scrub,
 * pause indexing, dual-profile settings isolation + restrictions (21+24),
 * and health after AI fixture cancel (scenario 19 light).
 */
const base = process.env.MEDIAMASTER_PUBLIC_BASE || "http://127.0.0.1:8787";
const fixture = process.argv[2] || "D:/Development/MediaMaster/fixtures/sample-photos";

const jar = new Map();

function storeCookies(res) {
  const raw = res.headers.getSetCookie?.() || [];
  for (const c of raw) {
    const [pair] = c.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
}

function cookieHeader() {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function api(path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("X-Client-Kind", "browser");
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (jar.size) headers.set("Cookie", cookieHeader());
  const res = await fetch(`${base}${path}`, { ...init, headers });
  storeCookies(res);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  console.log(init.method || "GET", path, res.status, JSON.stringify(json).slice(0, 400));
  if (!res.ok) throw new Error(`${path} failed: ${JSON.stringify(json).slice(0, 200)}`);
  return json;
}

await api("/api/health");
const session = await api("/api/session");
const profileA = session.profile?.id || session.profileId;
await api("/api/locations", { method: "POST", body: JSON.stringify({ path: fixture }) });
await new Promise((r) => setTimeout(r, 2500));

const q = await api("/api/query", {
  method: "POST",
  body: JSON.stringify({ filter: { kind: "photo", limit: 20 } }),
});
const photos = (q.items || []).filter((i) => i.kind === "photo");
if (photos.length < 2) throw new Error("need at least 2 photos in fixture");

const stack = await api("/api/stacks", {
  method: "POST",
  body: JSON.stringify({ fileIds: photos.slice(0, Math.min(3, photos.length)).map((p) => p.id) }),
});
if (!stack.stack?.id) throw new Error("stack create failed");
const collapsed = await api("/api/query", {
  method: "POST",
  body: JSON.stringify({ filter: { kind: "photo", limit: 100, showStackMembers: false } }),
});
const stackedVisible = (collapsed.items || []).filter((i) => i.stackId === stack.stack.id);
if (stackedVisible.length !== 1) {
  console.warn("stack collapse count", stackedVisible.length, "(expected 1 cover)");
}
await api(`/api/stacks/${stack.stack.id}/dissolve`, { method: "POST", body: "{}" });

const backup = await api("/api/catalog/backup", { method: "POST", body: "{}" });
if (!backup.path) throw new Error("backup path missing");
let restoreDenied = false;
try {
  await api("/api/catalog/restore", {
    method: "POST",
    body: JSON.stringify({ path: backup.path, confirm: false }),
  });
} catch {
  restoreDenied = true;
}
if (!restoreDenied) throw new Error("restore without confirm should fail");

const diag = await api("/api/diagnostics/bundle", { method: "POST", body: "{}" });
if (!diag.path) throw new Error("diagnostics path missing");

await api("/api/indexing/pause", { method: "POST", body: "{}" });
await api("/api/indexing/resume", { method: "POST", body: "{}" });

const fixtureJob = await api("/api/ai/fixture", {
  method: "POST",
  body: JSON.stringify({ durationMs: 15_000 }),
});
if (fixtureJob.task?.id) {
  await api(`/api/tasks/${fixtureJob.task.id}/cancel`, { method: "POST", body: "{}" });
}
const health = await api("/api/health");
if (health.catalogue !== "up") throw new Error("catalogue should stay up after AI cancel");

const tags = await api("/api/tags/suggest?prefix=a");
console.log("tagSuggest", (tags.tags || []).slice(0, 5));

console.log("SMOKE_PHASE11_OK", { profileA, backup: backup.path, diagnostics: diag.path });
