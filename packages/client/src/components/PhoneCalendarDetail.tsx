import { useEffect, useState } from "react";
import { clientApi } from "../api";

type CalendarDetail = {
  id: string;
  title: string;
  startMs?: number | null;
  endMs?: number | null;
  allDay?: boolean;
  location?: string | null;
  notes?: string | null;
  notesHtml?: string | null;
  calendarName?: string | null;
  fields: Array<{ label: string; value: string }>;
};

export function PhoneCalendarDetail({
  locationId,
  eventId,
  onBack,
}: {
  locationId: string;
  eventId: string;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<CalendarDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(null);
    void clientApi
      .phoneCalendarEvent(locationId, eventId)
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
  }, [locationId, eventId]);

  const metaFields =
    detail?.fields.filter((f) => f.label !== "Notes") ?? [];

  return (
    <div className="phone-calendar-shell">
      <div className="phone-thread-toolbar">
        <button type="button" className="btn" onClick={onBack}>
          Back to calendar
        </button>
        <div className="phone-thread-title">
          <strong>{detail?.title || "Event"}</strong>
        </div>
      </div>

      {error ? <p style={{ color: "var(--danger)", padding: "0 0.75rem" }}>{error}</p> : null}
      {busy && !detail ? <p className="phone-thread-empty">Loading event…</p> : null}

      {detail ? (
        <div className="phone-calendar-body">
          <section className="phone-contact-section">
            <h2>Details</h2>
            {!metaFields.length ? (
              <p className="phone-contact-muted">No extra fields in this backup.</p>
            ) : (
              <dl className="phone-contact-fields">
                {metaFields.map((f) => (
                  <div key={`${f.label}-${f.value}`} className="phone-contact-row">
                    <dt>{f.label}</dt>
                    <dd style={{ whiteSpace: "pre-wrap" }}>{f.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          {detail.notes || detail.notesHtml ? (
            <section className="phone-contact-section">
              <h2>Notes</h2>
              {detail.notesHtml ? (
                <article
                  className="phone-note-content phone-calendar-notes"
                  dangerouslySetInnerHTML={{ __html: detail.notesHtml }}
                />
              ) : (
                <p className="phone-calendar-notes-plain">{detail.notes}</p>
              )}
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
