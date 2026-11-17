import { useEffect, useState } from "react";
import { clientApi } from "../api";

type NoteDetail = {
  id: string;
  title: string;
  text: string;
  html: string;
  format: "apple-notes" | "html" | "markdown" | "plain";
  createdMs?: number | null;
  modifiedMs?: number | null;
  folder?: string | null;
};

export function PhoneNoteDetail({
  locationId,
  noteId,
  onBack,
}: {
  locationId: string;
  noteId: string;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<NoteDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(null);
    void clientApi
      .phoneNote(locationId, noteId)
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
  }, [locationId, noteId]);

  return (
    <div className="phone-note-shell">
      <div className="phone-thread-toolbar">
        <button type="button" className="btn" onClick={onBack}>
          Back to notes
        </button>
        <div className="phone-thread-title">
          <strong>{detail?.title || "Note"}</strong>
        </div>
      </div>

      {error ? <p style={{ color: "var(--danger)", padding: "0 0.75rem" }}>{error}</p> : null}
      {busy && !detail ? <p className="phone-thread-empty">Loading note…</p> : null}

      {detail ? (
        <div className="phone-note-body">
          {(detail.modifiedMs || detail.createdMs || detail.folder) && (
            <div className="phone-note-meta">
              {detail.folder ? <span>{detail.folder}</span> : null}
              {detail.modifiedMs ? (
                <time dateTime={new Date(detail.modifiedMs).toISOString()}>
                  Modified {new Date(detail.modifiedMs).toLocaleString()}
                </time>
              ) : detail.createdMs ? (
                <time dateTime={new Date(detail.createdMs).toISOString()}>
                  Created {new Date(detail.createdMs).toLocaleString()}
                </time>
              ) : null}
            </div>
          )}
          {detail.html ? (
            <article
              className="phone-note-content"
              // HTML is produced server-side from escaped note text / sanitized markup.
              dangerouslySetInnerHTML={{ __html: detail.html }}
            />
          ) : (
            <pre className="phone-note-plain">{detail.text || "Empty note."}</pre>
          )}
        </div>
      ) : null}
    </div>
  );
}
