import { useEffect, useState } from "react";
import type { QueryFilter } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useApp } from "../state";

type Props = {
  filter: QueryFilter;
  onChange: (filter: QueryFilter) => void;
  compact?: boolean;
};

export function SearchHub({ filter, onChange, compact }: Props) {
  const { messages } = useApp();
  const [q, setQ] = useState("");
  const [presets, setPresets] = useState<Array<{ id: string; label: string; filter: QueryFilter }>>(
    [],
  );

  useEffect(() => {
    void clientApi.searchPresets().then((r) => setPresets(r.presets));
  }, []);

  function runSearch() {
    void clientApi.parseSearch(q).then((r) => onChange({ ...filter, ...r.filter, offset: 0 }));
  }

  return (
    <div className={compact ? "browse-search" : "toolbar"} role="search" aria-label={messages.searchHub}>
      <div className="toolbar" style={{ marginBottom: compact ? 0 : undefined, width: "100%" }}>
        <input
          id="search-hub-input"
          className="browse-search-input"
          style={{ flex: 1, minWidth: 160 }}
          placeholder="Search Hub (photos of Name, Name and Name, rank 4+, last year, tag:vacation…)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") runSearch();
          }}
          aria-label={messages.searchHub}
        />
        <button type="button" className="btn primary" onClick={runSearch}>
          {messages.searchHub}
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            setQ("");
            onChange({});
          }}
        >
          Clear
        </button>
      </div>
      {presets.length ? (
        <div className="toolbar" style={{ width: "100%", marginBottom: 0, marginTop: compact ? "0.45rem" : 0 }}>
          {presets.map((p) => (
            <button key={p.id} type="button" className="chip" onClick={() => onChange({ ...p.filter })}>
              {p.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
