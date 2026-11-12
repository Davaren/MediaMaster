import { useEffect, useState } from "react";
import type { QueryFilter } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useApp } from "../state";

type Props = {
  filter: QueryFilter;
  onChange: (filter: QueryFilter) => void;
};

export function SearchHub({ filter, onChange }: Props) {
  const { messages } = useApp();
  const [q, setQ] = useState("");
  const [presets, setPresets] = useState<Array<{ id: string; label: string; filter: QueryFilter }>>(
    [],
  );

  useEffect(() => {
    void clientApi.searchPresets().then((r) => setPresets(r.presets));
  }, []);

  return (
    <div className="toolbar" role="search" aria-label={messages.searchHub}>
      <input
        style={{
          flex: 1,
          minWidth: 180,
          padding: "0.4rem 0.55rem",
          borderRadius: 6,
          border: "1px solid var(--border)",
          background: "var(--bg-elev)",
          color: "var(--text)",
        }}
        placeholder="Search Hub (photos, rating:>=4, tag:vacation, christmas…)"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            void clientApi.parseSearch(q).then((r) => onChange({ ...filter, ...r.filter, offset: 0 }));
          }
        }}
        aria-label={messages.searchHub}
      />
      <button
        type="button"
        className="btn primary"
        onClick={() =>
          void clientApi.parseSearch(q).then((r) => onChange({ ...filter, ...r.filter, offset: 0 }))
        }
      >
        {messages.searchHub}
      </button>
      <button type="button" className="btn" onClick={() => { setQ(""); onChange({}); }}>
        Clear
      </button>
      <div className="toolbar" style={{ width: "100%", marginTop: 0 }}>
        {presets.map((p) => (
          <button
            key={p.id}
            type="button"
            className="btn"
            onClick={() => onChange({ ...p.filter })}
          >
            {p.label}
          </button>
        ))}
      </div>
    </div>
  );
}
