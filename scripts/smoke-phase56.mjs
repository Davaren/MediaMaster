const base = process.env.MEDIAMASTER_PUBLIC_BASE || "http://127.0.0.1:8787";
const fixture = process.argv[2] || "D:/Development/MediaMaster/fixtures/sample-photos";
const jar = new Map();
function storeCookies(res) {
  for (const c of res.headers.getSetCookie?.() || []) {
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
  const json = await res.json().catch(() => ({}));
  console.log(init.method || "GET", path, res.status, JSON.stringify(json).slice(0, 260));
  if (!res.ok) throw new Error(`${path} => ${res.status}`);
  return json;
}

await api("/api/health");
const session = await api("/api/session");
const providers = await api("/api/auth/providers");
console.log(
  "google enabled?",
  providers.providers?.some((p) => p.id === "google" && p.enabled && p.configured),
);

const loc = await api("/api/locations", {
  method: "POST",
  body: JSON.stringify({ path: fixture }),
});
await new Promise((r) => setTimeout(r, 2000));
const q = await api("/api/query", { method: "POST", body: JSON.stringify({ filter: { kind: "photo", limit: 5 } }) });
const item = q.items[0];
if (!item) throw new Error("no photo");

await api(`/api/items/${item.id}/edit`, {
  method: "PUT",
  body: JSON.stringify({
    document: {
      version: 1,
      rotate: 90,
      flipH: false,
      flipV: false,
      straightenDeg: 0,
      crop: null,
      adjustments: { brightness: 0.1, contrast: 0, saturation: 0 },
    },
  }),
});
const edit = await api(`/api/items/${item.id}/edit`);
console.log("hasEdits", edit.hasEdits, "rotate", edit.document.rotate);

await api(`/api/items/${item.id}/export`, {
  method: "POST",
  body: JSON.stringify({ catalogId: item.catalogId, mode: "alongside" }),
});

const dups = await api("/api/duplicates/scan", {
  method: "POST",
  body: JSON.stringify({ locationId: loc.locationId }),
});
console.log("dup groups", dups.groups?.length);

const plan = await api("/api/organize/plan", {
  method: "POST",
  body: JSON.stringify({ locationId: loc.locationId, mode: "year" }),
});
console.log("organize plan items", plan.plan?.items?.length);

const exp = await api("/api/export/library", {
  method: "POST",
  body: JSON.stringify({ locationId: loc.locationId }),
});
console.log("export", exp.fileCount, exp.deduped, exp.indexPath);

console.log("profile", session.profile?.name);
console.log("SMOKE56_OK");
