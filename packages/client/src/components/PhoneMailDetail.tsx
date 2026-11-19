import { useEffect, useState } from "react";
import { clientApi } from "../api";

type MailDetail = {
  id: string;
  subject: string;
  from?: string | null;
  dateMs?: number | null;
  bodyText: string;
  bodyHtml: string;
};

export function PhoneMailDetail({
  locationId,
  mailId,
  onBack,
}: {
  locationId: string;
  mailId: string;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<MailDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(null);
    void clientApi
      .phoneMail(locationId, mailId)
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
  }, [locationId, mailId]);

  return (
    <div className="phone-note-shell">
      <div className="phone-thread-toolbar">
        <button type="button" className="btn" onClick={onBack}>
          Back to email
        </button>
        <div className="phone-thread-title">
          <strong>{detail?.subject || "Email"}</strong>
        </div>
      </div>
      {error ? <p style={{ color: "var(--danger)", padding: "0 0.75rem" }}>{error}</p> : null}
      {busy && !detail ? <p className="phone-thread-empty">Loading email…</p> : null}
      {detail ? (
        <div style={{ padding: "0.75rem" }}>
          {detail.from ? (
            <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>From: {detail.from}</p>
          ) : null}
          {detail.dateMs ? (
            <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
              {new Date(detail.dateMs).toLocaleString()}
            </p>
          ) : null}
          <div
            className="phone-note-body"
            dangerouslySetInnerHTML={{ __html: detail.bodyHtml || detail.bodyText }}
          />
        </div>
      ) : null}
    </div>
  );
}
