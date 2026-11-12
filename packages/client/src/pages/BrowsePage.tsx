import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import type { ItemSummary, MediaKind } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useApp } from "../state";
import { Viewer } from "../components/Viewer";

export function BrowsePage() {
  const { locationId } = useParams();
  const { locations, messages, refreshLocations, connected } = useApp();
  const [items, setItems] = useState<ItemSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [kind, setKind] = useState<MediaKind | "any">("any");
  const [sort, setSort] = useState<"newest" | "oldest" | "name">("newest");
  const [folderPath, setFolderPath] = useState("");
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  async function load() {
    if (!connected) return;
    try {
      const result = await clientApi.query({
        kind,
        sort,
        locationId,
        limit: 200,
        offset: 0,
      });
      setItems(result.items);
      setTotal(result.total);
      void clientApi.setPriority(result.items.slice(0, 40).map((i) => i.id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Query failed");
    }
  }

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, kind, sort, locationId]);

  async function addFolder() {
    if (!folderPath.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await clientApi.addLocation(folderPath.trim());
      setFolderPath("");
      await refreshLocations();
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Add failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="toolbar">
        <h1 style={{ margin: 0, fontSize: "1.25rem" }}>{messages.browse}</h1>
        <select
          aria-label="Kind filter"
          value={kind}
          onChange={(e) => setKind(e.target.value as MediaKind | "any")}
        >
          <option value="any">{messages.allMedia}</option>
          <option value="photo">{messages.photos}</option>
          <option value="video">{messages.videos}</option>
          <option value="audio">{messages.music}</option>
        </select>
        <select
          aria-label="Sort"
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
        >
          <option value="newest">{messages.sortNewest}</option>
          <option value="oldest">{messages.sortOldest}</option>
          <option value="name">{messages.sortName}</option>
        </select>
        <span style={{ color: "var(--muted)" }}>{total} items</span>
      </div>

      <div className="toolbar">
        <input
          style={{ flex: 1, minWidth: 200, padding: "0.4rem 0.55rem", borderRadius: 6, border: "1px solid var(--border)", background: "var(--bg-elev)", color: "var(--text)" }}
          placeholder="Folder path (e.g. D:\\Photos)"
          value={folderPath}
          onChange={(e) => setFolderPath(e.target.value)}
          aria-label="Folder path"
        />
        <button type="button" className="btn primary" disabled={busy} onClick={() => void addFolder()}>
          {messages.addFolder}
        </button>
      </div>

      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}

      {locations.length > 0 ? (
        <div className="toolbar" style={{ marginBottom: "1rem" }}>
          {locations.map((loc) => (
            <div key={loc.id} className="btn" style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <a href={`/browse/locations/${loc.id}`} style={{ color: "inherit", textDecoration: "none" }}>
                {loc.label} ({loc.fileCount}){loc.sharedCatalog ? ` · shared +${loc.otherMountCount}` : ""}
                {loc.offline ? " · offline" : ""}
              </a>
              <button
                type="button"
                className="btn"
                onClick={() => void clientApi.rescan(loc.id).then(load)}
              >
                Rescan
              </button>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void clientApi.removeLocation(loc.id, "detach").then(refreshLocations).then(load)
                }
              >
                {messages.detach}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  if (confirm(loc.sharedCatalog ? messages.purgeBlocked : "Purge catalog caches?")) {
                    void clientApi
                      .removeLocation(loc.id, "purge")
                      .then(refreshLocations)
                      .then(load)
                      .catch((e: Error) => setErr(e.message));
                  }
                }}
              >
                Purge
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="empty">{messages.emptyLibrary}</p>
      )}

      <div className="grid" ref={gridRef}>
        {items.map((item, index) => (
          <button
            type="button"
            className="cell"
            key={item.id}
            onClick={() => setViewerIndex(index)}
            aria-label={item.name}
          >
            {item.hasThumb ? (
              <img src={clientApi.mediaUrl(item.id, "thumb")} alt="" loading="lazy" />
            ) : (
              <div style={{ padding: "0.5rem", color: "var(--muted)", fontSize: "0.75rem" }}>
                {item.kind}
              </div>
            )}
            <span className="label">{item.name}</span>
          </button>
        ))}
      </div>

      {viewerIndex !== null && items[viewerIndex] ? (
        <Viewer
          items={items}
          index={viewerIndex}
          onClose={() => setViewerIndex(null)}
          onIndex={setViewerIndex}
        />
      ) : null}
    </div>
  );
}
