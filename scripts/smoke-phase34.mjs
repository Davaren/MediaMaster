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
  const json = await res.json().catch(() => ({}));
  console.log(init.method || "GET", path, res.status, JSON.stringify(json).slice(0, 280));
  if (!res.ok) throw new Error(`${path} => ${res.status}`);
  return json;
}

await api("/api/health");
await api("/api/session");
const loc = await api("/api/locations", {
  method: "POST",
  body: JSON.stringify({ path: fixture }),
});
await new Promise((r) => setTimeout(r, 2000));
const q = await api("/api/query", { method: "POST", body: JSON.stringify({ filter: { limit: 20 } }) });
if (!q.items?.length) throw new Error("no items");
const fileId = q.items[0].id;
const catalogId = q.items[0].catalogId;

const album = await api("/api/albums", { method: "POST", body: JSON.stringify({ name: "Smoke Album" }) });
await api(`/api/albums/${album.album.id}`, {
  method: "PATCH",
  body: JSON.stringify({ add: [{ fileId, catalogId }] }),
});
const albums = await api("/api/albums");
console.log("album count", albums.albums?.[0]?.itemCount);

await api(`/api/items/${fileId}`, {
  method: "PATCH",
  body: JSON.stringify({ rating: 4, caption: "smoke", tags: ["vacation"] }),
});
const detail = await api(`/api/items/${fileId}/detail`);
console.log("detail rating", detail.rating, "tags", detail.tags);

const parsed = await api("/api/search/parse", { method: "POST", body: JSON.stringify({ q: "rating:>=4 tag:vacation" }) });
console.log("parsed", parsed.filter);

// Mark NSFW via tag; Block profile must hide it (same not_found body as missing)
await api(`/api/items/${fileId}`, {
  method: "PATCH",
  body: JSON.stringify({ tags: ["vacation", "nsfw"] }),
});
const blocked = await api("/api/query", {
  method: "POST",
  body: JSON.stringify({ filter: { limit: 50 } }),
});
console.log("blocked visible?", blocked.items.some((i) => i.id === fileId));
const openBlocked = await fetch(`${base}/api/items/${fileId}/detail`, {
  headers: { "X-Client-Kind": "browser", Cookie: cookieHeader() },
});
console.log("open blocked status", openBlocked.status);

const smart = await api("/api/smart-albums", {
  method: "POST",
  body: JSON.stringify({ name: "Rated", filter: { ratingMin: 4 } }),
});
console.log("smart", smart.smartAlbum?.id);

// Upload a tiny jpeg
const jpeg = Buffer.from([
  0xff, 0xd8, 0xff, 0xd9,
]);
const upload = await api("/api/uploads", {
  method: "POST",
  body: JSON.stringify({
    locationId: loc.locationId,
    albumId: album.album.id,
    duplicatePolicy: "keep-both",
    files: [{ name: "upload-smoke.jpg", relativePath: "upload-smoke.jpg" }],
  }),
});
await api(`/api/uploads/${upload.upload.id}/files`, {
  method: "POST",
  body: JSON.stringify({
    index: 0,
    relativePath: "upload-smoke.jpg",
    contentBase64: jpeg.toString("base64"),
  }),
});
await api(`/api/uploads/${upload.upload.id}/finish`, { method: "POST", body: "{}" });

// Trash by explicit catalog+file ids (Block open-by-id would hide NSFW rows)
await api("/api/items", {
  method: "DELETE",
  body: JSON.stringify({ items: [{ catalogId, fileId }] }),
});
const deleted = await api("/api/recently-deleted");
console.log("deleted", deleted.items?.length);
const delId = deleted.items.find((d) => d.fileId === fileId)?.id;
if (delId) {
  await api(`/api/recently-deleted/${delId}/restore`, { method: "POST", body: "{}" });
}

await api("/api/session/restore", {
  method: "POST",
  body: JSON.stringify({ browseTarget: "/browse", filter: { kind: "photo" }, viewMode: "grid" }),
});
console.log("SMOKE34_OK");
