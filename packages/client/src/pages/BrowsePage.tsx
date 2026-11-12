import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type {
  AlbumSummary,
  ItemSummary,
  MediaKind,
  QueryFilter,
  SmartAlbumSummary,
} from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { MapPanel } from "../components/MapPanel";
import { SearchHub } from "../components/SearchHub";
import { Viewer } from "../components/Viewer";
import { useApp } from "../state";

export function BrowsePage() {
  const { locationId, albumId } = useParams();
  const { locations, messages, refreshLocations, connected, session } = useApp();
  const [items, setItems] = useState<ItemSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState<QueryFilter>({ sort: "newest" });
  const [albums, setAlbums] = useState<AlbumSummary[]>([]);
  const [smartAlbums, setSmartAlbums] = useState<SmartAlbumSummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [showMap, setShowMap] = useState(false);
  const [mapPoints, setMapPoints] = useState<Array<{ id: string; lat: number; lon: number }>>([]);
  const [folderPath, setFolderPath] = useState("");
  const [albumName, setAlbumName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const isArchived = location.pathname.includes("/archived");
  const isDeleted = location.pathname.includes("/recently-deleted");

  async function load() {
    if (!connected) return;
    try {
      const next: QueryFilter = {
        ...filter,
        locationId,
        albumId,
        archived: isArchived ? "only" : undefined,
        recentlyDeleted: isDeleted || undefined,
      };
      const result = await clientApi.query(next);
      setItems(result.items);
      setTotal(result.total);
      setMapPoints(result.mapPoints ?? []);
      void clientApi.setPriority(result.items.slice(0, 40).map((i) => i.id));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Query failed");
    }
  }

  async function loadAlbums() {
    try {
      const [a, s] = await Promise.all([clientApi.albums(), clientApi.smartAlbums()]);
      setAlbums(a.albums);
      setSmartAlbums(s.smartAlbums);
    } catch {
      /* ignore */
    }
  }

  useEffect(() => {
    void load();
    void loadAlbums();
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, filter, locationId, albumId, isArchived, isDeleted]);

  useEffect(() => {
    void clientApi.saveRestore({
      browseTarget: location.pathname,
      filter,
      viewMode: "grid",
    });
  }, [filter, locationId, albumId]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "a" && !e.shiftKey) {
        e.preventDefault();
        setSelected(new Set(items.map((i) => i.id)));
      }
      if (mod && e.key.toLowerCase() === "i") {
        e.preventDefault();
        setSelected((prev) => {
          const next = new Set<string>();
          for (const it of items) if (!prev.has(it.id)) next.add(it.id);
          return next;
        });
      }
      if (e.key === "Enter" && selected.size === 1) {
        const id = [...selected][0];
        const idx = items.findIndex((i) => i.id === id);
        if (idx >= 0) setViewerIndex(idx);
      }
      if (e.key === "Delete" && selected.size) {
        e.preventDefault();
        void trashSelected();
      }
      if (/^[0-5]$/.test(e.key) && selected.size) {
        const rating = e.key === "0" ? null : Number(e.key);
        void clientApi.batchItems([...selected], { rating }).then(load);
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "a" && selected.size) {
        e.preventDefault();
        void clientApi.batchItems([...selected], { archived: true }).then(load);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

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

  async function trashSelected() {
    if (!selected.size) return;
    if (!confirm(messages.confirmTrash)) return;
    try {
      await clientApi.trash([...selected]);
      setSelected(new Set());
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Trash failed");
    }
  }

  async function onUploadFiles(fileList: FileList | null) {
    if (!fileList?.length) return;
    const loc = locations[0];
    if (!loc) {
      setErr("Add a folder location before uploading");
      return;
    }
    setUploadStatus("Starting upload…");
    try {
      const files = [...fileList].map((f) => ({
        name: f.name,
        relativePath: f.name,
        file: f,
      }));
      const { upload } = await clientApi.startUpload({
        locationId: loc.id,
        albumId: albumId || null,
        duplicatePolicy: "skip",
        files: files.map((f) => ({ name: f.name, relativePath: f.relativePath })),
      });
      for (let i = 0; i < files.length; i++) {
        setUploadStatus(`Uploading ${i + 1}/${files.length}: ${files[i].name}`);
        const buf = new Uint8Array(await files[i].file.arrayBuffer());
        let binary = "";
        for (let j = 0; j < buf.length; j++) binary += String.fromCharCode(buf[j]);
        const contentBase64 = btoa(binary);
        await clientApi.uploadFile(upload.id, {
          index: i,
          relativePath: files[i].relativePath,
          contentBase64,
        });
      }
      await clientApi.finishUpload(upload.id);
      setUploadStatus("Upload complete");
      await load();
      await loadAlbums();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Upload failed");
      setUploadStatus(null);
    }
  }

  return (
    <div>
      <div className="toolbar">
        <h1 style={{ margin: 0, fontSize: "1.25rem" }}>
          {isDeleted ? messages.recentlyDeleted : isArchived ? messages.archived : messages.browse}
        </h1>
        <select
          aria-label="Kind filter"
          value={filter.kind ?? "any"}
          onChange={(e) =>
            setFilter((f) => ({
              ...f,
              kind: e.target.value === "any" ? undefined : (e.target.value as MediaKind),
            }))
          }
        >
          <option value="any">{messages.allMedia}</option>
          <option value="photo">{messages.photos}</option>
          <option value="video">{messages.videos}</option>
          <option value="audio">{messages.music}</option>
        </select>
        <select
          aria-label="Sort"
          value={filter.sort ?? "newest"}
          onChange={(e) => setFilter((f) => ({ ...f, sort: e.target.value as QueryFilter["sort"] }))}
        >
          <option value="newest">{messages.sortNewest}</option>
          <option value="oldest">{messages.sortOldest}</option>
          <option value="name">{messages.sortName}</option>
          <option value="rating-desc">Rating</option>
        </select>
        <button type="button" className="btn" onClick={() => setShowMap((v) => !v)}>
          {messages.map}
        </button>
        <span style={{ color: "var(--muted)" }}>
          {total} items · {selected.size} selected
        </span>
      </div>

      {!isDeleted ? <SearchHub filter={filter} onChange={setFilter} /> : null}
      {showMap ? (
        <MapPanel
          points={mapPoints}
          onSelect={(id) => {
            const idx = items.findIndex((i) => i.id === id);
            if (idx >= 0) setViewerIndex(idx);
          }}
        />
      ) : null}

      <div className="toolbar">
        <input
          style={{
            flex: 1,
            minWidth: 160,
            padding: "0.4rem 0.55rem",
            borderRadius: 6,
            border: "1px solid var(--border)",
            background: "var(--bg-elev)",
            color: "var(--text)",
          }}
          placeholder="Folder path (e.g. D:\\Photos)"
          value={folderPath}
          onChange={(e) => setFolderPath(e.target.value)}
          aria-label="Folder path"
        />
        <button type="button" className="btn primary" disabled={busy} onClick={() => void addFolder()}>
          {messages.addFolder}
        </button>
        <button type="button" className="btn" onClick={() => fileInputRef.current?.click()}>
          {messages.upload}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => void onUploadFiles(e.target.files)}
        />
        {selected.size ? (
          <>
            <button type="button" className="btn danger" onClick={() => void trashSelected()}>
              {messages.trash}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const name = prompt("Album name", albumName || "Album");
                if (!name) return;
                void clientApi.createAlbum(name).then(async (r) => {
                  await clientApi.patchAlbum(r.album.id, {
                    add: items
                      .filter((i) => selected.has(i.id))
                      .map((i) => ({ fileId: i.id, catalogId: i.catalogId })),
                  });
                  await loadAlbums();
                });
              }}
            >
              Add to album
            </button>
          </>
        ) : null}
      </div>
      {uploadStatus ? <p style={{ color: "var(--ok)" }}>{uploadStatus}</p> : null}
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}

      <div className="toolbar">
        <Link className="btn" to="/browse">
          All
        </Link>
        <Link className="btn" to="/browse/archived">
          {messages.archived}
        </Link>
        <Link className="btn" to="/browse/recently-deleted">
          {messages.recentlyDeleted}
        </Link>
        {locations.map((loc) => (
          <Link key={loc.id} className="btn" to={`/browse/locations/${loc.id}`}>
            {loc.label} ({loc.fileCount})
            {loc.sharedCatalog ? ` · +${loc.otherMountCount}` : ""}
          </Link>
        ))}
      </div>

      <div className="toolbar">
        <strong>{messages.albums}</strong>
        <input
          placeholder="New album"
          value={albumName}
          onChange={(e) => setAlbumName(e.target.value)}
          aria-label="New album name"
        />
        <button
          type="button"
          className="btn"
          onClick={() =>
            void clientApi.createAlbum(albumName || "Album").then(() => {
              setAlbumName("");
              return loadAlbums();
            })
          }
        >
          {messages.createAlbum}
        </button>
        {albums.map((a) => (
          <Link key={a.id} className="btn" to={`/browse/albums/${a.id}`}>
            {a.name} ({a.itemCount})
          </Link>
        ))}
        {smartAlbums.map((a) => (
          <button
            key={a.id}
            type="button"
            className="btn"
            onClick={() => setFilter({ ...a.filter })}
          >
            Smart: {a.name}
          </button>
        ))}
        <button
          type="button"
          className="btn"
          onClick={() =>
            void clientApi.createSmartAlbum("From search", filter).then(loadAlbums)
          }
        >
          Save smart album
        </button>
      </div>

      {!locations.length && !items.length ? (
        <p className="empty">{messages.emptyLibrary}</p>
      ) : null}
      {albumId && !items.length ? <p className="empty">{messages.emptyAlbum}</p> : null}

      {isDeleted ? <DeletedList onChange={load} /> : (
        <div className="grid" ref={gridRef}>
          {items.map((item, index) => {
            const isSel = selected.has(item.id);
            return (
              <button
                type="button"
                className="cell"
                key={item.id}
                onClick={(e) => {
                  if (e.shiftKey || e.metaKey || e.ctrlKey) {
                    setSelected((prev) => {
                      const next = new Set(prev);
                      if (next.has(item.id)) next.delete(item.id);
                      else next.add(item.id);
                      return next;
                    });
                  } else {
                    setViewerIndex(index);
                  }
                }}
                aria-label={item.name}
                aria-pressed={isSel}
                style={isSel ? { outline: "2px solid var(--accent)" } : undefined}
              >
                {item.hasThumb ? (
                  <img src={clientApi.mediaUrl(item.id, "thumb")} alt="" loading="lazy" />
                ) : (
                  <div style={{ padding: "0.5rem", color: "var(--muted)", fontSize: "0.75rem" }}>
                    {item.kind}
                  </div>
                )}
                <span className="label">
                  {item.rating ? `${item.rating}★ ` : ""}
                  {item.name}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {viewerIndex !== null && items[viewerIndex] ? (
        <Viewer
          items={items}
          index={viewerIndex}
          onClose={() => setViewerIndex(null)}
          onIndex={setViewerIndex}
          onChanged={load}
          canEdit={session?.role !== "viewer"}
        />
      ) : null}
    </div>
  );
}

function DeletedList({ onChange }: { onChange: () => void }) {
  const { messages } = useApp();
  const [items, setItems] = useState<Awaited<ReturnType<typeof clientApi.recentlyDeleted>>["items"]>(
    [],
  );
  useEffect(() => {
    void clientApi.recentlyDeleted().then((r) => setItems(r.items));
  }, []);
  return (
    <div className="panel">
      {!items.length ? <p className="empty">Nothing in Recently deleted.</p> : null}
      {items.map((it) => (
        <div key={it.id} className="toolbar">
          <span>
            {it.name} · trashed {new Date(it.trashedAt).toLocaleString()}
          </span>
          <button
            type="button"
            className="btn"
            onClick={() =>
              void clientApi.restoreDeleted(it.id).then(() => {
                onChange();
                return clientApi.recentlyDeleted().then((r) => setItems(r.items));
              }).catch((e: Error) => alert(e.message))
            }
          >
            {messages.restore}
          </button>
          <button
            type="button"
            className="btn danger"
            onClick={() => {
              if (!confirm(messages.confirmPermanentDelete)) return;
              void clientApi.permanentDelete(it.id).then(() =>
                clientApi.recentlyDeleted().then((r) => setItems(r.items)),
              );
            }}
          >
            {messages.permanentDelete}
          </button>
        </div>
      ))}
    </div>
  );
}
