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
  console.log(init.method || "GET", path, res.status, JSON.stringify(json).slice(0, 500));
  if (!res.ok) throw new Error(`${path} failed`);
  return json;
}

await api("/api/health");
await api("/api/session");
await api("/api/locations", { method: "POST", body: JSON.stringify({ path: fixture }) });
await new Promise((r) => setTimeout(r, 2500));
const q = await api("/api/query", { method: "POST", body: JSON.stringify({ filter: { limit: 50 } }) });
console.log("items", q.total);
await api("/api/ai/fixture", { method: "POST", body: JSON.stringify({ durationMs: 8000 }) });
await api("/api/health");
console.log("SMOKE_OK");
