import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { clientApi } from "../api";

type ContactField = { label: string; value: string };
type ContactChat = { id: string; title: string; subtitle?: string; dateMs?: number | null };
type ContactMedia = {
  id: string;
  fileName?: string;
  mimeType?: string | null;
  fileId?: string | null;
  kind?: "image" | "video" | "audio" | "other";
  messageId: string;
  dateMs?: number | null;
  chatId: string;
};

type ContactDetail = {
  id: string;
  displayName: string;
  fields: ContactField[];
  phones: ContactField[];
  emails: ContactField[];
  chats: ContactChat[];
  media: ContactMedia[];
};

export function PhoneContactDetail({
  locationId,
  contactId,
  onBack,
  onOpenChat,
}: {
  locationId: string;
  contactId: string;
  onBack: () => void;
  onOpenChat: (chatId: string, opts?: { messageId?: string; fileId?: string }) => void;
}) {
  const [detail, setDetail] = useState<ContactDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(null);
    void clientApi
      .phoneContact(locationId, contactId)
      .then((r) => {
        if (!cancelled) setDetail(r);
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [locationId, contactId]);

  return (
    <div className="phone-contact-shell">
      <div className="phone-thread-toolbar">
        <button type="button" className="btn" onClick={onBack}>
          Back to contacts
        </button>
        <div className="phone-thread-title">
          <strong>{detail?.displayName || "Contact"}</strong>
        </div>
      </div>

      {error ? <p style={{ color: "var(--danger)", padding: "0 0.75rem" }}>{error}</p> : null}
      {busy && !detail ? <p className="phone-thread-empty">Loading contact…</p> : null}

      {detail ? (
        <div className="phone-contact-body">
          <section className="phone-contact-section">
            <h2>Details</h2>
            {!detail.phones.length && !detail.emails.length && !detail.fields.length ? (
              <p className="phone-contact-muted">No extra fields in this backup.</p>
            ) : (
              <dl className="phone-contact-fields">
                {detail.phones.map((f) => (
                  <div key={`phone-${f.label}-${f.value}`} className="phone-contact-row">
                    <dt>{f.label}</dt>
                    <dd>{f.value}</dd>
                  </div>
                ))}
                {detail.emails.map((f) => (
                  <div key={`email-${f.label}-${f.value}`} className="phone-contact-row">
                    <dt>{f.label}</dt>
                    <dd>{f.value}</dd>
                  </div>
                ))}
                {detail.fields.map((f) => (
                  <div key={`field-${f.label}-${f.value}`} className="phone-contact-row">
                    <dt>{f.label}</dt>
                    <dd style={{ whiteSpace: "pre-wrap" }}>{f.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          <section className="phone-contact-section">
            <h2>Conversations ({detail.chats.length})</h2>
            {!detail.chats.length ? (
              <p className="phone-contact-muted">No matching text conversations.</p>
            ) : (
              <ul className="phone-contact-chats">
                {detail.chats.map((chat) => (
                  <li key={chat.id}>
                    <button
                      type="button"
                      className="btn"
                      style={{ width: "100%", textAlign: "left", marginBottom: 4 }}
                      onClick={() => onOpenChat(chat.id)}
                    >
                      <strong>{chat.title}</strong>
                      {chat.subtitle ? (
                        <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>{chat.subtitle}</div>
                      ) : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="phone-contact-section">
            <h2>Message media ({detail.media.length})</h2>
            {!detail.media.length ? (
              <p className="phone-contact-muted">No message attachments for this contact.</p>
            ) : (
              <div className="phone-media-grid">
                {detail.media.map((item) => (
                  <ContactMediaCell
                    key={`${item.chatId}-${item.messageId}-${item.id}`}
                    item={item}
                    onOpen={() =>
                      onOpenChat(item.chatId, {
                        messageId: item.messageId,
                        fileId: item.fileId || undefined,
                      })
                    }
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
}

function ContactMediaCell({
  item,
  onOpen,
}: {
  item: ContactMedia;
  onOpen: () => void;
}) {
  const kind = item.kind || "other";
  const fileId = item.fileId;

  let preview: ReactNode;
  if (fileId && kind === "image") {
    preview = (
      <button type="button" className="phone-attachment-media kind-image" onClick={onOpen} title="Open in chat">
        <img src={clientApi.mediaUrl(fileId, "thumb")} alt={item.fileName || "Attachment"} loading="lazy" />
      </button>
    );
  } else if (fileId && kind === "video") {
    preview = (
      <button type="button" className="phone-attachment-media kind-video" onClick={onOpen} title="Open in chat">
        <img
          src={clientApi.mediaUrl(fileId, "thumb")}
          alt={item.fileName || "Video attachment"}
          loading="lazy"
        />
        <span className="phone-attachment-badge">Video</span>
      </button>
    );
  } else if (fileId && kind === "audio") {
    preview = (
      <div className="phone-attachment-audio">
        <audio controls preload="metadata" src={clientApi.mediaUrl(fileId, "original")}>
          <track kind="captions" />
        </audio>
        <button type="button" className="btn" onClick={onOpen}>
          Open in chat
        </button>
      </div>
    );
  } else if (fileId) {
    preview = (
      <div className="phone-attachment-file">
        <Link to={`/editor/${encodeURIComponent(fileId)}`} className="phone-attachment-name">
          {item.fileName || "Attachment"}
        </Link>
        <button type="button" className="btn" onClick={onOpen}>
          Open in chat
        </button>
      </div>
    );
  } else {
    preview = (
      <button type="button" className="phone-attachment-file missing" onClick={onOpen}>
        <span className="phone-attachment-name">{item.fileName || "Attachment (not indexed)"}</span>
      </button>
    );
  }

  return (
    <div className="phone-media-cell">
      {preview}
      {item.dateMs ? (
        <time className="phone-media-cell-time" dateTime={new Date(item.dateMs).toISOString()}>
          {new Date(item.dateMs).toLocaleString()}
        </time>
      ) : null}
    </div>
  );
}
