import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { clientApi } from "../api";
import { PhoneCalendarDetail } from "../components/PhoneCalendarDetail";
import { PhoneContactDetail } from "../components/PhoneContactDetail";
import { PhoneMailDetail } from "../components/PhoneMailDetail";
import { PhoneMessageThread } from "../components/PhoneMessageThread";
import { PhoneNoteDetail } from "../components/PhoneNoteDetail";
import { PhoneCallDetail } from "../components/PhoneCallDetail";
import { useApp } from "../state";

type Category = { id: string; available: boolean; reason?: string };
type ListItem = {
  id: string;
  title: string;
  subtitle?: string;
  dateMs?: number | null;
  extra?: Record<string, string | number | null>;
};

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

const CHAT_APP_SUBTITLES = new Set(["chats", "locked"]);

function isNamespacedChatId(id: string): boolean {
  return /^[a-z0-9]+:.+/i.test(id) && !id.startsWith("vault:");
}

export function PhoneBrowserPage() {
  const { locationId = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const category = searchParams.get("category") || "messages";
  const chatId = searchParams.get("chat") || "";
  const contactId = searchParams.get("contact") || "";
  const noteId = searchParams.get("note") || "";
  const eventId = searchParams.get("event") || "";
  const mailId = searchParams.get("mail") || "";
  const callId = searchParams.get("call") || "";
  const appId = searchParams.get("app") || "";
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
  const [appKeyPrompt, setAppKeyPrompt] = useState<string | null>(null);
  const [appKeyInput, setAppKeyInput] = useState("");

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
    if (!locationId || !highlightFileId || (category !== "messages" && category !== "apps")) {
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
          if (isNamespacedChatId(origin.chatId)) {
            next.set("category", "apps");
            const ns = origin.chatId.split(":")[0];
            // map ns back is optional; keep apps + chat
          } else {
            next.set("category", "messages");
          }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId, highlightFileId, category]);

  useEffect(() => {
    if (!locationId) return;
    if (category === "camera" || category === "music") return;
    if (category === "apps" && appId && chatId) return;
    setBusy(true);
    setErr(null);
    void (async () => {
      try {
        if (category === "apps" && appId) {
          const r = await clientApi.phoneAppChats(locationId, appId);
          if (r.items.length) {
            setItems(r.items);
          } else {
            const files = await clientApi.phoneAppFiles(locationId, appId);
            setItems(files.items);
          }
        } else {
          const r = await clientApi.phoneCategory(locationId, category, search || undefined);
          setItems(r.items);
        }
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Failed to load");
      } finally {
        setBusy(false);
      }
    })();
  }, [locationId, category, search, appId, chatId]);

  const available = useMemo(() => categories.filter((c) => c.available), [categories]);
  const unavailable = useMemo(() => categories.filter((c) => !c.available), [categories]);
  const activeChat = useMemo(
    () => items.find((i) => i.id === chatId),
    [items, chatId],
  );

  const showThread =
    !!chatId &&
    originReady &&
    (category === "messages" || (category === "apps" && isNamespacedChatId(chatId)));

  function selectCategory(id: string) {
    if (id === "camera") {
      navigate(`/browse/locations/${locationId}?backupSource=camera`);
      return;
    }
    if (id === "music") {
      navigate(`/browse/locations/${locationId}?backupSource=music`);
      return;
    }
    // Message attachments live in the media library (same as Camera/Music).
    // When the only signal is the attachment count, open that grid directly.
    if (id === "messages" && counts.messages > 0) {
      // Still open the phone Messages list (attachments + app chats + SMS).
      // User can tap "Message attachments" to open the library grid.
    }
    setSearchParams({ category: id });
    setSearch("");
  }

  function openMessageAttachments() {
    navigate(`/browse/locations/${locationId}?backupSource=messages`);
  }

  function openApp(item: ListItem) {
    if (item.subtitle === "locked" || item.extra?.locked) {
      setAppKeyPrompt(item.id);
      setAppKeyInput("");
      return;
    }
    const wantsChats = !item.subtitle || CHAT_APP_SUBTITLES.has(item.subtitle) || item.subtitle === "chats";
    if (wantsChats && (item.subtitle === "chats" || item.subtitle === "locked")) {
      setSearchParams({ category: "apps", app: item.id });
      return;
    }
    if (item.subtitle === "chats") {
      setSearchParams({ category: "apps", app: item.id });
      return;
    }
    // files / vault / unknown — try chats first then files via effect
    setSearchParams({ category: "apps", app: item.id });
  }

  async function submitAppKey() {
    if (!appKeyPrompt || !appKeyInput.trim()) return;
    try {
      await clientApi.phoneAppUnlock(locationId, appKeyPrompt, {
        key: appKeyInput.trim(),
        remember: true,
      });
      setAppKeyPrompt(null);
      setSearchParams({ category: "apps", app: appKeyPrompt });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Unlock failed");
    }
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
      {appKeyPrompt ? (
        <div className="panel" style={{ marginBottom: 12 }}>
          <h3 className="section-title">Unlock {appKeyPrompt}</h3>
          <p style={{ color: "var(--muted)", fontSize: "0.9rem" }}>
            Enter key file path, hex key, or passphrase for encrypted app data.
          </p>
          <div className="toolbar">
            <input
              aria-label="App key"
              placeholder="Key / path / hex"
              value={appKeyInput}
              onChange={(e) => setAppKeyInput(e.target.value)}
              style={{ flex: 1 }}
            />
            <button type="button" className="btn primary" onClick={() => void submitAppKey()}>
              Unlock
            </button>
            <button type="button" className="btn" onClick={() => setAppKeyPrompt(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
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
            showThread ||
            (category === "contacts" && contactId) ||
            (category === "notes" && noteId) ||
            (category === "calendar" && eventId) ||
            (category === "email" && mailId) ||
            (category === "calls" && callId)
              ? "phone-thread-panel"
              : ""
          }`}
        >
          {showThread ? (
            <PhoneMessageThread
              locationId={locationId}
              chatId={chatId}
              chatTitle={activeChat?.title}
              highlightMessageId={highlightMessageId || undefined}
              highlightFileId={highlightFileId || undefined}
              mediaView={mediaView}
              onBack={() => {
                if (category === "apps" && appId) {
                  setSearchParams({ category: "apps", app: appId });
                } else if (category === "apps") {
                  setSearchParams({ category: "apps" });
                } else {
                  setSearchParams({ category: "messages" });
                }
              }}
              onToggleMediaView={(showMedia) => {
                const next = new URLSearchParams(searchParams);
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
          ) : category === "email" && mailId ? (
            <PhoneMailDetail
              locationId={locationId}
              mailId={mailId}
              onBack={() => setSearchParams({ category: "email" })}
            />
          ) : category === "calls" && callId ? (
            <PhoneCallDetail
              locationId={locationId}
              callId={callId}
              onBack={() => setSearchParams({ category: "calls" })}
            />
          ) : (
            <>
              <div className="toolbar">
                {category === "apps" && appId ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setSearchParams({ category: "apps" })}
                  >
                    ← Apps
                  </button>
                ) : null}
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
                          if (item.id === "__attachments__") {
                            openMessageAttachments();
                            return;
                          }
                          if (item.id.startsWith("__app__:")) {
                            const app = item.id.slice("__app__:".length);
                            if (item.subtitle?.includes("locked") || item.extra?.locked) {
                              setAppKeyPrompt(app);
                              setAppKeyInput("");
                              return;
                            }
                            setSearchParams({ category: "apps", app });
                            return;
                          }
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
                        if (category === "email") {
                          setSearchParams({ category: "email", mail: item.id });
                          return;
                        }
                        if (category === "calls") {
                          setSearchParams({ category: "calls", call: item.id });
                          return;
                        }
                        if (category === "voicemail") {
                          // play via detail-less audio link in list subtitle handling
                          const audio = new Audio(
                            clientApi.phoneVoicemailAudioUrl(locationId, item.id),
                          );
                          void audio.play().catch(() => setErr("Voicemail audio unavailable"));
                          return;
                        }
                        if (category === "web" && item.subtitle) {
                          window.open(item.subtitle, "_blank", "noopener,noreferrer");
                          return;
                        }
                        if (category === "apps" && !appId) {
                          openApp(item);
                          return;
                        }
                        if (category === "apps" && appId) {
                          if (isNamespacedChatId(item.id) || item.id.includes(":")) {
                            setSearchParams({
                              category: "apps",
                              app: appId,
                              chat: item.id,
                            });
                            return;
                          }
                          // folder drill-down
                          if (item.subtitle === "folder") {
                            void clientApi
                              .phoneAppFiles(locationId, appId, item.id)
                              .then((r) => setItems(r.items))
                              .catch((e: Error) => setErr(e.message));
                            return;
                          }
                        }
                      }}
                    >
                      <strong>{item.title}</strong>
                      {item.subtitle ? (
                        <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>{item.subtitle}</div>
                      ) : null}
                      {item.dateMs &&
                      (category === "calendar" || category === "notes" || category === "calls") ? (
                        <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
                          {new Date(item.dateMs).toLocaleString()}
                        </div>
                      ) : null}
                    </button>
                  </li>
                ))}
                {!items.length && !busy && category === "messages" ? (
                  <div style={{ color: "var(--muted)" }}>
                    <p>No SMS/iMessage threads found in this backup.</p>
                    {counts.messages > 0 ? (
                      <p>
                        <button type="button" className="btn" onClick={openMessageAttachments}>
                          Open {counts.messages} message attachment
                          {counts.messages === 1 ? "" : "s"} in library
                        </button>
                      </p>
                    ) : (
                      <p>Check Apps for WhatsApp, Telegram, Skype, and other messengers.</p>
                    )}
                  </div>
                ) : null}
                {!items.length && !busy && category !== "messages" ? (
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
