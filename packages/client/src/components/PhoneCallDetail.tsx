import { useEffect, useState } from "react";
import { clientApi } from "../api";

type CallDetail = {
  id: string;
  title: string;
  number?: string | null;
  dateMs?: number | null;
  durationSec?: number | null;
  direction?: string | null;
  fields: Array<{ label: string; value: string }>;
};

export function PhoneCallDetail({
  locationId,
  callId,
  onBack,
}: {
  locationId: string;
  callId: string;
  onBack: () => void;
}) {
  const [detail, setDetail] = useState<CallDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(null);
    void clientApi
      .phoneCallDetail(locationId, callId)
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
  }, [locationId, callId]);

  return (
    <div className="phone-note-shell">
      <div className="phone-thread-toolbar">
        <button type="button" className="btn" onClick={onBack}>
          Back to calls
        </button>
        <div className="phone-thread-title">
          <strong>{detail?.title || "Call"}</strong>
        </div>
      </div>
      {error ? <p style={{ color: "var(--danger)", padding: "0 0.75rem" }}>{error}</p> : null}
      {busy && !detail ? <p className="phone-thread-empty">Loading call…</p> : null}
      {detail ? (
        <div style={{ padding: "0.75rem" }}>
          {detail.dateMs ? (
            <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
              {new Date(detail.dateMs).toLocaleString()}
            </p>
          ) : null}
          <dl>
            {detail.fields.map((f) => (
              <div key={f.label} style={{ marginBottom: 8 }}>
                <dt style={{ fontSize: "0.75rem", color: "var(--muted)" }}>{f.label}</dt>
                <dd style={{ margin: 0 }}>{f.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </div>
  );
}
