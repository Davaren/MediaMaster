import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { clientApi } from "../api";
import { useApp } from "../state";

type Category = { id: string; available: boolean; reason?: string };
type ListItem = { id: string; title: string; subtitle?: string; dateMs?: number | null };

const LABELS: Record<string, string> = {
  messages: "Messages",
  contacts: "Contacts",
  calendar: "Calendar",
  notes: "Notes",
  email: "Email",
  calls: "Calls",
  voicemail: "Voicemail",
  web: "Web History",
  apps: "Apps",
  music: "Music",
  camera: "Camera roll",
};

export function PhoneBrowserPage() {
  const { locationId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const category = searchParams.get("category") || "messages";
  const chatId = searchParams.get("chat") || "";
  const { locations } = useApp();
  const navigate = useNavigate();
  const loc = locations.find((l) => l.id === locationId);
  const [categories, setCategories] = useState<Category[]>([]);
  const [counts, setCounts] = useState({ camera: 0, messages: 0, music: 0 });
  const [items, setItems] = useState<ListItem[]>([]);
  const [detail, setDetail] = useState<ListItem[]>([]);
  const [search, setSearch] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!locationId) return;
    void clientApi
      .phoneBrowser(locationId)
      .then((r) => {
        setCategories(r.categories);
        setCounts(r.counts);
      })
      .catch((e: Error) => setErr(e.message));
  }, [locationId]);

  useEffect(() => {
    if (!locationId) return;
    if (category === "camera" || category === "music") return;
    setBusy(true);
    setErr(null);
    void clientApi
      .phoneCategory(locationId, category, search || undefined)
      .then((r) => setItems(r.items))
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false));
  }, [locationId, category, search]);

  useEffect(() => {
    if (!locationId || !chatId || category !== "messages") {
      setDetail([]);
      return;
    }
    void clientApi
      .phoneChatMessages(locationId, chatId)
      .then((r) => setDetail(r.items))
      .catch(() => setDetail([]));
  }, [locationId, chatId, category]);

  const available = useMemo(
    () => categories.filter((c) => c.available),
    [categories],
  );
  const unavailable = useMemo(
    () => categories.filter((c) => !c.available),
    [categories],
  );

  function selectCategory(id: string) {
    if (id === "camera") {
      navigate(`/browse/locations/${locationId}?backupSource=camera`);
      return;
    }
    if (id === "music") {
      navigate(`/browse/locations/${locationId}?backupSource=music`);
      return;
    }
    setSearchParams({ category: id });
  }

  return (
    <div>
      <div className="toolbar">
        <h1 style={{ margin: 0, fontSize: "1.25rem" }}>Phone browser</h1>
        <Link className="btn" to={`/browse/locations/${locationId}`}>
          Media
        </Link>
        <span style={{ color: "var(--muted)" }}>{loc?.label || locationId}</span>
      </div>
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: "1rem" }}>
        <aside className="panel">
          <h2 style={{ fontSize: "0.95rem" }}>Categories</h2>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {available.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="btn"
                  style={{
                    width: "100%",
                    textAlign: "left",
                    marginBottom: 4,
                    fontWeight: category === c.id ? 700 : 400,
                  }}
                  onClick={() => selectCategory(c.id)}
                >
                  {LABELS[c.id] || c.id}
                  {c.id === "camera" ? ` (${counts.camera})` : ""}
                  {c.id === "music" ? ` (${counts.music})` : ""}
                  {c.id === "messages" ? ` (${counts.messages})` : ""}
                </button>
              </li>
            ))}
          </ul>
          {unavailable.length ? (
            <>
              <h3 style={{ fontSize: "0.85rem", color: "var(--muted)" }}>Unavailable</h3>
              <ul style={{ listStyle: "none", padding: 0, margin: 0, fontSize: "0.8rem" }}>
                {unavailable.map((c) => (
                  <li key={c.id} title={c.reason} style={{ color: "var(--muted)", marginBottom: 4 }}>
                    {LABELS[c.id] || c.id}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </aside>
        <section className="panel">
          <div className="toolbar">
            <input
              aria-label="Search"
              placeholder="Search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {busy ? <span style={{ color: "var(--muted)" }}>Loading…</span> : null}
          </div>
          {category === "messages" && chatId ? (
            <div>
              <button type="button" className="btn" onClick={() => setSearchParams({ category: "messages" })}>
                Back to chats
              </button>
              <ul style={{ listStyle: "none", padding: 0 }}>
                {detail.map((m) => (
                  <li key={m.id} style={{ padding: "0.5rem 0", borderBottom: "1px solid var(--border)" }}>
                    <div style={{ fontSize: "0.75rem", color: "var(--muted)" }}>
                      {m.subtitle}
                      {m.dateMs ? ` · ${new Date(m.dateMs).toLocaleString()}` : ""}
                    </div>
                    <div>{m.title}</div>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <ul style={{ listStyle: "none", padding: 0 }}>
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="btn"
                    style={{ width: "100%", textAlign: "left", marginBottom: 4 }}
                    onClick={() => {
                      if (category === "messages") {
                        setSearchParams({ category: "messages", chat: item.id });
                        return;
                      }
                      if (category === "apps" && (item.id === "whatsapp" || item.id === "telegram")) {
                        void clientApi
                          .phoneAppChats(locationId, item.id)
                          .then((r) => setItems(r.items))
                          .catch((e: Error) => setErr(e.message));
                        return;
                      }
                      if (category === "apps") {
                        void clientApi
                          .phoneAppFiles(locationId, item.id)
                          .then((r) => setItems(r.items))
                          .catch((e: Error) => setErr(e.message));
                      }
                    }}
                  >
                    <strong>{item.title}</strong>
                    {item.subtitle ? (
                      <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>{item.subtitle}</div>
                    ) : null}
                  </button>
                </li>
              ))}
              {!items.length && !busy ? (
                <p style={{ color: "var(--muted)" }}>No items in this category.</p>
              ) : null}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
