import { useEffect, useState } from "react";
import type { AlbumSummary, CollectionSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";

type Props = {
  albums: AlbumSummary[];
  onChanged?: () => void;
};

export function CollectionsBar({ albums, onChanged }: Props) {
  const [collections, setCollections] = useState<CollectionSummary[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  async function reload() {
    const r = await clientApi.collections();
    setCollections(r.collections);
  }

  useEffect(() => {
    void reload().catch(() => undefined);
  }, []);

  const selected = collections.find((c) => c.id === selectedId) ?? null;

  return (
    <div className="browse-library-section">
      <h2>Collections</h2>
      <div className="toolbar" style={{ marginBottom: "0.45rem" }}>
        <input
          style={{ flex: 1, minWidth: 0 }}
          placeholder="New collection"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label="New collection name"
        />
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void clientApi
              .createCollection(name.trim() || "Collection")
              .then(() => {
                setName("");
                return reload();
              })
              .then(() => onChanged?.())
              .finally(() => setBusy(false));
          }}
        >
          Create
        </button>
      </div>
      <div className="chip-nav">
        {collections.map((c) => (
          <button
            key={c.id}
            type="button"
            className={`chip${selectedId === c.id ? " active" : ""}`}
            onClick={() => setSelectedId(c.id === selectedId ? null : c.id)}
          >
            <span>{c.name}</span>
            <span className="muted">{c.albumIds.length}</span>
          </button>
        ))}
      </div>
      {selected ? (
        <div style={{ marginTop: "0.55rem" }}>
          <div className="toolbar" style={{ marginBottom: "0.35rem" }}>
            <strong style={{ fontSize: "0.85rem" }}>{selected.name}</strong>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (!confirm(`Delete collection “${selected.name}”? Albums stay.`)) return;
                void clientApi.deleteCollection(selected.id).then(() => {
                  setSelectedId(null);
                  return reload();
                });
              }}
            >
              Delete
            </button>
          </div>
          <p className="helper-text" style={{ marginTop: 0 }}>
            Assign albums to this collection:
          </p>
          <div className="chip-nav">
            {albums.map((a) => {
              const on = selected.albumIds.includes(a.id);
              return (
                <button
                  key={a.id}
                  type="button"
                  className={`chip${on ? " active" : ""}`}
                  onClick={() => {
                    const albumIds = on
                      ? selected.albumIds.filter((id) => id !== a.id)
                      : [...selected.albumIds, a.id];
                    void clientApi.patchCollection(selected.id, { albumIds }).then(reload);
                  }}
                >
                  {a.name}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
