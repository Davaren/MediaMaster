import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { clientApi } from "../api";
import { PhoneCalendarDetail } from "../components/PhoneCalendarDetail";
import { PhoneContactDetail } from "../components/PhoneContactDetail";
import { PhoneMessageThread } from "../components/PhoneMessageThread";
import { PhoneNoteDetail } from "../components/PhoneNoteDetail";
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
  const contactId = searchParams.get("contact") || "";
  const noteId = searchParams.get("note") || "";
  const eventId = searchParams.get("event") || "";
  const highlightMessageId = searchParams.get("message") || "";
  const highlightFileId = searchParams.get("file") || "";
  const mediaView = searchParams.get("view") === "media";
  const { locations } = useApp();
  const navigate = useNavigate();
  const loc = locations.find((l) => l.id === locationId);
  const [categories, setCategories] = useState<Category[]>([]);
  const [counts, setCounts] = useState({ camera: 0, messages: 0, music: 0 });
  const [items, setItems] = useState<ListItem[]>([]);
  const [search, setSearch] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [originReady, setOriginReady] = useState(!highlightFileId);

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

  // Resolve the real chat/message from a media file before opening the thread.
  useEffect(() => {
    if (!locationId || !highlightFileId || category !== "messages") {
      setOriginReady(true);
      return;
    }
    let cancelled = false;
    setOriginReady(false);
    void clientApi
      .phoneResolveMessage(locationId, highlightFileId)
      .then((origin) => {
        if (cancelled) return;
        if (origin.chatId !== chatId || origin.messageId !== highlightMessageId) {
          const next = new URLSearchParams(searchParams);
          next.set("category", "messages");
          next.set("chat", origin.chatId);
          next.set("message", origin.messageId);
          next.set("file", highlightFileId);
          setSearchParams(next, { replace: true });
        }
        setOriginReady(true);
      })
      .catch(() => {
        if (!cancelled) setOriginReady(true);
      });
    return () => {
      cancelled = true;
    };
    // Intentionally omit searchParams — only re-resolve when the file target changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId, highlightFileId, category]);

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

  const available = useMemo(() => categories.filter((c) => c.available), [categories]);
  const unavailable = useMemo(() => categories.filter((c) => !c.available), [categories]);
  const activeChat = useMemo(
    () => items.find((i) => i.id === chatId),
    [items, chatId],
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
    setSearch("");
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-header-main">
          <h1 className="page-title">Phone browser</h1>
          <p className="page-sub">{loc?.label || locationId}</p>
        </div>
        <div className="page-header-actions">
          <Link className="btn" to={`/browse/locations/${locationId}`}>
            Media
          </Link>
        </div>
      </div>
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      <div className="phone-layout">
        <aside className="panel full">
          <h2 className="section-title">Categories</h2>
          <div className="chip-nav">
            {available.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`chip${category === c.id ? " active" : ""}`}
                onClick={() => selectCategory(c.id)}
              >
                <span>
                  {LABELS[c.id] || c.id}
                  {c.id === "camera" ? ` (${counts.camera})` : ""}
                  {c.id === "music" ? ` (${counts.music})` : ""}
                  {c.id === "messages" ? ` (${counts.messages})` : ""}
                </span>
              </button>
            ))}
          </div>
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
        <section
          className={`panel ${
            (category === "messages" && chatId) ||
            (category === "contacts" && contactId) ||
            (category === "notes" && noteId) ||
            (category === "calendar" && eventId)
              ? "phone-thread-panel"
              : ""
          }`}
        >
          {category === "messages" && chatId && originReady ? (
            <PhoneMessageThread
              locationId={locationId}
              chatId={chatId}
              chatTitle={activeChat?.title}
              highlightMessageId={highlightMessageId || undefined}
              highlightFileId={highlightFileId || undefined}
              mediaView={mediaView}
              onBack={() => setSearchParams({ category: "messages" })}
              onToggleMediaView={(showMedia) => {
                const next = new URLSearchParams(searchParams);
                next.set("category", "messages");
                next.set("chat", chatId);
                if (showMedia) next.set("view", "media");
                else next.delete("view");
                setSearchParams(next);
              }}
            />
          ) : category === "messages" && highlightFileId && !originReady ? (
            <p className="phone-thread-empty">Opening conversation…</p>
          ) : category === "contacts" && contactId ? (
            <PhoneContactDetail
              locationId={locationId}
              contactId={contactId}
              onBack={() => setSearchParams({ category: "contacts" })}
              onOpenChat={(chat, opts) => {
                const next = new URLSearchParams({ category: "messages", chat });
                if (opts?.messageId) next.set("message", opts.messageId);
                if (opts?.fileId) next.set("file", opts.fileId);
                setSearchParams(next);
              }}
            />
          ) : category === "notes" && noteId ? (
            <PhoneNoteDetail
              locationId={locationId}
              noteId={noteId}
              onBack={() => setSearchParams({ category: "notes" })}
            />
          ) : category === "calendar" && eventId ? (
            <PhoneCalendarDetail
              locationId={locationId}
              eventId={eventId}
              onBack={() => setSearchParams({ category: "calendar" })}
            />
          ) : (
            <>
              <div className="toolbar">
                <input
                  aria-label="Search"
                  placeholder="Search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                {busy ? <span style={{ color: "var(--muted)" }}>Loading…</span> : null}
              </div>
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
                        if (category === "contacts") {
                          setSearchParams({ category: "contacts", contact: item.id });
                          return;
                        }
                        if (category === "notes") {
                          setSearchParams({ category: "notes", note: item.id });
                          return;
                        }
                        if (category === "calendar") {
                          setSearchParams({ category: "calendar", event: item.id });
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
                      {item.dateMs && (category === "calendar" || category === "notes") ? (
                        <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
                          {new Date(item.dateMs).toLocaleString()}
                        </div>
                      ) : null}
                    </button>
                  </li>
                ))}
                {!items.length && !busy ? (
                  <p style={{ color: "var(--muted)" }}>No items in this category.</p>
                ) : null}
              </ul>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
