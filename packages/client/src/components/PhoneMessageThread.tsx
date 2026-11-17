import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { clientApi } from "../api";

export type PhoneThreadAttachment = {
  id: string;
  fileName?: string;
  mimeType?: string | null;
  fileId?: string | null;
  kind?: "image" | "video" | "audio" | "other";
};

export type PhoneThreadMediaItem = PhoneThreadAttachment & {
  messageId: string;
  dateMs?: number | null;
};

export type PhoneThreadMessage = {
  id: string;
  text?: string | null;
  dateMs?: number | null;
  isFromMe: boolean;
  handle?: string | null;
  partyName?: string | null;
  service?: string | null;
  attachments: PhoneThreadAttachment[];
};

type Props = {
  locationId: string;
  chatId: string;
  chatTitle?: string;
  highlightMessageId?: string;
  highlightFileId?: string;
  mediaView?: boolean;
  onBack: () => void;
  onToggleMediaView: (showMedia: boolean) => void;
};

const PAGE_SIZE = 40;

function isIMessage(service?: string | null): boolean {
  const s = (service || "").toLowerCase();
  if (!s) return true;
  return s.includes("imessage");
}

function formatThreadTime(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDaySeparator(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(ms) === dayKey(now.getTime())) return "Today";
  if (dayKey(ms) === dayKey(yesterday.getTime())) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

function messageMatchesHighlight(
  message: PhoneThreadMessage,
  highlightMessageId?: string,
  highlightFileId?: string,
): boolean {
  if (highlightMessageId && message.id === highlightMessageId) return true;
  if (highlightFileId && message.attachments.some((a) => a.fileId === highlightFileId)) return true;
  return false;
}

function mergeUnique(
  existing: PhoneThreadMessage[],
  incoming: PhoneThreadMessage[],
  mode: "prepend" | "append" | "replace",
): PhoneThreadMessage[] {
  if (mode === "replace") return incoming;
  const seen = new Set(existing.map((m) => m.id));
  const extra = incoming.filter((m) => !seen.has(m.id));
  return mode === "prepend" ? [...extra, ...existing] : [...existing, ...extra];
}

export function PhoneMessageThread({
  locationId,
  chatId,
  chatTitle,
  highlightMessageId,
  highlightFileId,
  mediaView = false,
  onBack,
  onToggleMediaView,
}: Props) {
  const [messages, setMessages] = useState<PhoneThreadMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [hasMoreAfter, setHasMoreAfter] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [loadingLater, setLoadingLater] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mediaItems, setMediaItems] = useState<PhoneThreadMediaItem[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const initialScrollDone = useRef(false);
  const highlightDone = useRef(false);
  const loadGen = useRef(0);
  const mediaGen = useRef(0);

  async function fetchPage(opts: {
    beforeId?: string;
    afterId?: string;
    aroundId?: string;
    aroundFileId?: string;
  }) {
    return clientApi.phoneChatMessages(locationId, chatId, {
      ...opts,
      limit: PAGE_SIZE,
    });
  }

  useEffect(() => {
    const gen = ++loadGen.current;
    initialScrollDone.current = false;
    highlightDone.current = false;
    stickToBottom.current = !(highlightMessageId || highlightFileId);
    setMessages([]);
    setHasMore(false);
    setHasMoreAfter(false);
    setLoading(true);
    setError(null);

    void (async () => {
      try {
        const result =
          highlightMessageId || highlightFileId
            ? await fetchPage({
                aroundId: highlightMessageId || undefined,
                aroundFileId: highlightFileId || undefined,
              })
            : await fetchPage({});
        if (gen !== loadGen.current) return;
        setMessages(result.messages);
        setHasMore(result.hasMore);
        setHasMoreAfter(!!result.hasMoreAfter);
      } catch (e) {
        if (gen !== loadGen.current) return;
        setError(e instanceof Error ? e.message : "Failed to load messages");
      } finally {
        if (gen === loadGen.current) setLoading(false);
      }
    })();
  }, [locationId, chatId, highlightMessageId, highlightFileId]);

  useEffect(() => {
    if (!mediaView) return;
    const gen = ++mediaGen.current;
    setMediaLoading(true);
    setMediaError(null);
    void (async () => {
      try {
        const result = await clientApi.phoneChatMedia(locationId, chatId);
        if (gen !== mediaGen.current) return;
        setMediaItems(result.items);
      } catch (e) {
        if (gen !== mediaGen.current) return;
        setMediaError(e instanceof Error ? e.message : "Failed to load media");
      } finally {
        if (gen === mediaGen.current) setMediaLoading(false);
      }
    })();
  }, [mediaView, locationId, chatId]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || mediaView || loading || loadingEarlier || loadingLater) return;

    const wantsHighlight = !!(highlightMessageId || highlightFileId);
    if (wantsHighlight && !highlightDone.current && messages.length) {
      const hit = messages.find((m) =>
        messageMatchesHighlight(m, highlightMessageId, highlightFileId),
      );
      if (hit) {
        highlightDone.current = true;
        stickToBottom.current = false;
        requestAnimationFrame(() => {
          const node = el.querySelector(
            `[data-message-id="${CSS.escape(hit.id)}"]`,
          ) as HTMLElement | null;
          node?.scrollIntoView({ block: "center", behavior: "smooth" });
        });
        return;
      }
      highlightDone.current = true;
    }

    if (!wantsHighlight && (!initialScrollDone.current || stickToBottom.current)) {
      el.scrollTop = el.scrollHeight;
      initialScrollDone.current = true;
    }
  }, [
    messages,
    loading,
    loadingEarlier,
    loadingLater,
    mediaView,
    highlightMessageId,
    highlightFileId,
  ]);

  const rows = useMemo(() => {
    const out: Array<
      | { type: "day"; key: string; label: string }
      | {
          type: "message";
          key: string;
          message: PhoneThreadMessage;
          showHandle: boolean;
          clustered: boolean;
          partyLabel: string;
        }
    > = [];
    let lastDay = "";
    let lastFromMe: boolean | null = null;
    let lastHandle = "";
    for (const message of messages) {
      if (message.dateMs) {
        const key = dayKey(message.dateMs);
        if (key !== lastDay) {
          lastDay = key;
          out.push({ type: "day", key: `day-${key}`, label: formatDaySeparator(message.dateMs) });
          lastFromMe = null;
          lastHandle = "";
        }
      }
      const handle = message.handle || "";
      const partyLabel = message.partyName || handle;
      const clustered =
        lastFromMe === message.isFromMe && (message.isFromMe || handle === lastHandle);
      const showHandle = !message.isFromMe && !clustered && !!partyLabel;
      out.push({
        type: "message",
        key: message.id,
        message,
        showHandle,
        clustered,
        partyLabel,
      });
      lastFromMe = message.isFromMe;
      lastHandle = handle;
    }
    return out;
  }, [messages]);

  async function loadEarlier() {
    if (!hasMore || loadingEarlier || loading || !messages.length) return;
    const el = scrollerRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    stickToBottom.current = false;
    setLoadingEarlier(true);
    try {
      const result = await fetchPage({ beforeId: messages[0]?.id });
      setHasMore(result.hasMore);
      setMessages((prev) => mergeUnique(prev, result.messages, "prepend"));
      requestAnimationFrame(() => {
        if (!el) return;
        el.scrollTop = el.scrollHeight - prevHeight + prevTop;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load earlier messages");
    } finally {
      setLoadingEarlier(false);
    }
  }

  async function loadLater() {
    if (!hasMoreAfter || loadingLater || loading || !messages.length) return;
    setLoadingLater(true);
    stickToBottom.current = false;
    try {
      const result = await fetchPage({ afterId: messages[messages.length - 1]?.id });
      setHasMoreAfter(!!result.hasMoreAfter);
      setMessages((prev) => mergeUnique(prev, result.messages, "append"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load newer messages");
    } finally {
      setLoadingLater(false);
    }
  }

  return (
    <div className="phone-thread-shell">
      <div className="phone-thread-toolbar">
        <button type="button" className="btn" onClick={onBack}>
          Back to chats
        </button>
        <div className="phone-thread-title">
          <strong>{chatTitle || "Conversation"}</strong>
        </div>
        <button
          type="button"
          className="btn"
          title={
            mediaView
              ? "Show conversation history"
              : "Show only media attached in this conversation"
          }
          onClick={() => onToggleMediaView(!mediaView)}
        >
          {mediaView ? "View chat" : "View media"}
        </button>
      </div>

      {mediaView ? (
        <>
          {mediaError ? (
            <p style={{ color: "var(--danger)", padding: "0 0.75rem" }}>{mediaError}</p>
          ) : null}
          <div className="phone-thread-media">
            {mediaLoading && !mediaItems.length ? (
              <p className="phone-thread-empty">Loading media…</p>
            ) : null}
            {!mediaLoading && !mediaItems.length ? (
              <p className="phone-thread-empty">No media in this conversation.</p>
            ) : null}
            {mediaItems.length ? (
              <div className="phone-media-grid">
                {mediaItems.map((item) => (
                  <MediaGalleryItem key={`${item.messageId}-${item.id}`} item={item} />
                ))}
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <>
          {error ? <p style={{ color: "var(--danger)", padding: "0 0.75rem" }}>{error}</p> : null}

          <div
            className="phone-thread"
            ref={scrollerRef}
            onScroll={() => {
              const el = scrollerRef.current;
              if (!el) return;
              const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
              stickToBottom.current = nearBottom && !hasMoreAfter;
              if (el.scrollTop < 64 && hasMore && !loadingEarlier) void loadEarlier();
              if (nearBottom && hasMoreAfter && !loadingLater) void loadLater();
            }}
          >
            {hasMore ? (
              <div className="phone-thread-earlier">
                <button
                  type="button"
                  className="btn"
                  disabled={loadingEarlier}
                  onClick={() => void loadEarlier()}
                >
                  {loadingEarlier ? "Loading…" : "Load earlier messages"}
                </button>
              </div>
            ) : null}

            {loading && !messages.length ? (
              <p className="phone-thread-empty">Loading conversation…</p>
            ) : null}

            {!loading && !messages.length ? (
              <p className="phone-thread-empty">No messages in this chat.</p>
            ) : null}

            {rows.map((row) => {
              if (row.type === "day") {
                return (
                  <div key={row.key} className="phone-day-sep">
                    <span>{row.label}</span>
                  </div>
                );
              }
              const { message, showHandle, clustered, partyLabel } = row;
              const imessage = isIMessage(message.service);
              const channel = message.isFromMe ? (imessage ? "imessage" : "sms") : "incoming";
              const highlighted = messageMatchesHighlight(
                message,
                highlightMessageId,
                highlightFileId,
              );
              return (
                <article
                  key={row.key}
                  data-message-id={message.id}
                  className={`phone-bubble-row ${message.isFromMe ? "from-me" : "from-them"} ${clustered ? "clustered" : ""}${highlighted ? " highlighted" : ""}`}
                  data-channel={channel}
                >
                  {showHandle ? (
                    <div className="phone-bubble-handle" title={message.handle || undefined}>
                      {partyLabel}
                    </div>
                  ) : null}
                  <div className="phone-bubble-stack">
                    {message.attachments.map((att) => (
                      <AttachmentBlock key={att.id} attachment={att} />
                    ))}
                    {message.text ? (
                      <div className={`phone-bubble phone-bubble-${channel}`}>
                        <p className="phone-bubble-text">{message.text}</p>
                        {message.dateMs ? (
                          <time
                            className="phone-bubble-time"
                            dateTime={new Date(message.dateMs).toISOString()}
                          >
                            {formatThreadTime(message.dateMs)}
                          </time>
                        ) : null}
                      </div>
                    ) : message.attachments.length && message.dateMs ? (
                      <time
                        className="phone-attachment-time"
                        dateTime={new Date(message.dateMs).toISOString()}
                      >
                        {formatThreadTime(message.dateMs)}
                      </time>
                    ) : null}
                    {!message.text && !message.attachments.length ? (
                      <div className={`phone-bubble phone-bubble-${channel}`}>
                        <p className="phone-bubble-text phone-bubble-empty">(empty)</p>
                      </div>
                    ) : null}
                  </div>
                </article>
              );
            })}

            {hasMoreAfter ? (
              <div className="phone-thread-earlier">
                <button
                  type="button"
                  className="btn"
                  disabled={loadingLater}
                  onClick={() => void loadLater()}
                >
                  {loadingLater ? "Loading…" : "Load newer messages"}
                </button>
              </div>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

function MediaGalleryItem({ item }: { item: PhoneThreadMediaItem }) {
  return (
    <div className="phone-media-cell">
      <AttachmentBlock attachment={item} />
      {item.dateMs ? (
        <time className="phone-media-cell-time" dateTime={new Date(item.dateMs).toISOString()}>
          {formatThreadTime(item.dateMs)}
        </time>
      ) : null}
    </div>
  );
}

function AttachmentBlock({ attachment }: { attachment: PhoneThreadAttachment }) {
  const kind = attachment.kind || "other";
  const fileId = attachment.fileId;

  if (fileId && kind === "image") {
    const thumb = clientApi.mediaUrl(fileId, "thumb");
    const full = clientApi.mediaUrl(fileId, "original");
    return (
      <a
        href={full}
        target="_blank"
        rel="noreferrer"
        className="phone-attachment-media kind-image"
        title={attachment.fileName || "Open image"}
      >
        <img src={thumb} alt={attachment.fileName || "Attachment"} loading="lazy" />
      </a>
    );
  }

  if (fileId && kind === "video") {
    return (
      <a
        href={clientApi.mediaUrl(fileId, "original")}
        target="_blank"
        rel="noreferrer"
        className="phone-attachment-media kind-video"
        title={attachment.fileName || "Open video"}
      >
        <img
          src={clientApi.mediaUrl(fileId, "thumb")}
          alt={attachment.fileName || "Video attachment"}
          loading="lazy"
        />
        <span className="phone-attachment-badge">Video</span>
      </a>
    );
  }

  if (fileId && kind === "audio") {
    return (
      <div className="phone-attachment-audio">
        <audio controls preload="metadata" src={clientApi.mediaUrl(fileId, "original")}>
          <track kind="captions" />
        </audio>
        {attachment.fileName ? (
          <span className="phone-attachment-name">{attachment.fileName}</span>
        ) : null}
      </div>
    );
  }

  if (fileId) {
    return (
      <Link to={`/editor/${encodeURIComponent(fileId)}`} className="phone-attachment-file">
        <span className="phone-attachment-file-icon" aria-hidden />
        <span className="phone-attachment-name">{attachment.fileName || "Attachment"}</span>
      </Link>
    );
  }

  return (
    <div className="phone-attachment-file missing">
      <span className="phone-attachment-name">
        {attachment.fileName || "Attachment (not indexed)"}
      </span>
    </div>
  );
}
