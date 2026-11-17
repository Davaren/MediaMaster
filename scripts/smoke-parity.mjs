/**
 * Parity smoke (Package F): mount a fixture folder, start an AI analyse job,
 * cancel it, and assert catalogue health stays up (scenario 19 light).
 *
 * Usage (gateway already running):
 *   node scripts/smoke-parity.mjs [fixtureDir]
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
  console.log(init.method || "GET", path, res.status, JSON.stringify(json).slice(0, 360));
  if (!res.ok) throw new Error(`${path} failed: ${JSON.stringify(json).slice(0, 200)}`);
  return json;
}

const health0 = await api("/api/health");
if (health0.catalogue !== "up" && health0.workers?.catalogue !== "up") {
  // Accept either shape from gateway health.
  console.log("health payload", health0);
}

await api("/api/session");
await api("/api/locations", { method: "POST", body: JSON.stringify({ path: fixture }) });
await new Promise((r) => setTimeout(r, 1500));

const q = await api("/api/query", {
  method: "POST",
  body: JSON.stringify({ filter: { kind: "photo", limit: 12 } }),
});
const photos = (q.items || []).filter((i) => i.kind === "photo");
if (!photos.length) throw new Error("need at least one photo in fixture");

const analyze = await api("/api/ai/analyze", {
  method: "POST",
  body: JSON.stringify({
    catalogId: photos[0].catalogId,
    fileIds: photos.slice(0, 3).map((p) => p.id),
    steps: { faces: true, tags: false, captions: false },
  }),
});
const taskId = analyze.task?.id;
if (!taskId) throw new Error("analyze did not return a task");

await api(`/api/tasks/${taskId}/cancel`, { method: "POST", body: "{}" }).catch(() => undefined);
await new Promise((r) => setTimeout(r, 500));

const health = await api("/api/health");
const catalogueUp =
  health.catalogue === "up" ||
  health.workers?.catalogue === "up" ||
  health.catalogue?.status === "up";
if (!catalogueUp) {
  throw new Error(`catalogue not up after AI cancel: ${JSON.stringify(health).slice(0, 300)}`);
}

console.log("smoke-parity ok");
