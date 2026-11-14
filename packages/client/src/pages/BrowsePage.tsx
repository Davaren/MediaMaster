import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type {
  AlbumSummary,
  ItemSummary,
  MediaKind,
  QueryFilter,
  SmartAlbumSummary,
} from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { FolderList } from "../components/FolderList";
import { MapPanel } from "../components/MapPanel";
import { SearchHub } from "../components/SearchHub";
import { Viewer } from "../components/Viewer";
import { useAssistant } from "../assistantSession";
import { useApp } from "../state";

const PAGE_SIZE = 100;

export function BrowsePage() {
  const { locationId, albumId } = useParams();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { locations, messages, refreshLocations, connected, session } = useApp();
  const activeLocation = locations.find((l) => l.id === locationId);
  const isBackupLocation = activeLocation?.kind === "backup" || !!activeLocation?.locked;
  const { browseFilter, ackBrowseFilter, setSelectedIds } = useAssistant();
  const [items, setItems] = useState<ItemSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [filter, setFilter] = useState<QueryFilter>({ sort: "newest" });
  const [hideLiveCompanions, setHideLiveCompanions] = useState(true);
  const [albums, setAlbums] = useState<AlbumSummary[]>([]);
  const [smartAlbums, setSmartAlbums] = useState<SmartAlbumSummary[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [viewerPlayLive, setViewerPlayLive] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [mapPoints, setMapPoints] = useState<Array<{ id: string; lat: number; lon: number }>>([]);
  const [folderPath, setFolderPath] = useState("");
  const [albumName, setAlbumName] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<
    "xlarge" | "large" | "medium" | "small" | "tiles" | "list" | "details"
  >("medium");
  const [groupBy, setGroupBy] = useState<QueryFilter["group"]>("none");
  const [anchorIndex, setAnchorIndex] = useState<number | null>(null);
  const [dateShiftDays, setDateShiftDays] = useState(0);
  const [showStackMembers, setShowStackMembers] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef<ItemSummary[]>([]);
  const totalRef = useRef(0);
  const queryGen = useRef(0);
  const chainRef = useRef(Promise.resolve());
  const scopeRef = useRef<QueryFilter>({ sort: "newest" });
  const loadMoreRef = useRef<() => void>(() => {});

  const isArchived = location.pathname.includes("/archived");
  const isDeleted = location.pathname.includes("/recently-deleted");

  useEffect(() => {
    const src = searchParams.get("backupSource");
    if (src === "camera" || src === "messages" || src === "music") {
      setFilter((f) => ({
        ...f,
        backupSource: src,
        kind: src === "music" ? "audio" : f.kind,
        offset: 0,
      }));
    }
  }, [searchParams]);

  scopeRef.current = {
    ...filter,
    locationId,
    albumId,
    archived: isArchived ? "only" : undefined,
    recentlyDeleted: isDeleted || undefined,
    hideLiveCompanions,
    showStackMembers,
    limit: undefined,
    offset: undefined,
  };

  useEffect(() => {
    void clientApi
      .profileSettings()
      .then((s) => setHideLiveCompanions(s.hideLiveCompanions !== false))
      .catch(() => setHideLiveCompanions(true));
  }, []);

  function runSerialized(task: () => Promise<void>): Promise<void> {
    const next = chainRef.current.then(task, task);
    chainRef.current = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function load(opts?: { reset?: boolean }) {
    if (opts?.reset) {
      queryGen.current += 1;
      itemsRef.current = [];
      totalRef.current = 0;
      setItems([]);
      setTotal(0);
      setLoading(true);
    }
    const gen = queryGen.current;
    await runSerialized(async () => {
      if (!connected || gen !== queryGen.current) return;
      const limit = Math.max(PAGE_SIZE, itemsRef.current.length);
      try {
        const result = await clientApi.query({
          ...scopeRef.current,
          offset: 0,
          limit,
        });
        if (gen !== queryGen.current) return;
        itemsRef.current = result.items;
        totalRef.current = result.total;
        setItems(result.items);
        setTotal(result.total);
        setMapPoints(result.mapPoints ?? []);
        setErr(null);
        void clientApi.setPriority(result.items.slice(0, 40).map((item) => item.id));
      } catch (e) {
        if (gen !== queryGen.current) return;
        setErr(e instanceof Error ? e.message : "Query failed");
      } finally {
        if (gen === queryGen.current) setLoading(false);
      }
    });
  }

  async function loadMore() {
    const gen = queryGen.current;
    await runSerialized(async () => {
      if (!connected || gen !== queryGen.current) return;
      const loaded = itemsRef.current.length;
      if (loaded === 0 || loaded >= totalRef.current) return;
      setLoadingMore(true);
      try {
        const result = await clientApi.query({
          ...scopeRef.current,
          offset: loaded,
          limit: PAGE_SIZE,
        });
        if (gen !== queryGen.current) return;
        const seen = new Set(itemsRef.current.map((item) => item.id));
        const extra = result.items.filter((item) => !seen.has(item.id));
        if (!extra.length) {
          totalRef.current = itemsRef.current.length;
          setTotal(itemsRef.current.length);
          return;
        }
        const next = [...itemsRef.current, ...extra];
        itemsRef.current = next;
        totalRef.current = result.total;
        setItems(next);
        setTotal(result.total);
        if (result.mapPoints) setMapPoints(result.mapPoints);
        void clientApi.setPriority(extra.slice(0, 40).map((item) => item.id));
      } catch (e) {
        if (gen !== queryGen.current) return;
        setErr(e instanceof Error ? e.message : "Query failed");
      } finally {
        if (gen === queryGen.current) setLoadingMore(false);
      }
    });
  }

  loadMoreRef.current = () => {
    void loadMore();
  };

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
    document.querySelector(".main")?.scrollTo({ top: 0 });
    void load({ reset: true });
    void loadAlbums();
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, filter, locationId, albumId, isArchived, isDeleted, hideLiveCompanions, showStackMembers]);

  useEffect(() => {
    if (viewerIndex == null || items.length >= total) return;
    if (viewerIndex >= items.length - 8) loadMoreRef.current();
  }, [viewerIndex, items.length, total]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || isDeleted) return;
    const root = el.closest(".main");
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRef.current();
      },
      { root: root instanceof HTMLElement ? root : null, rootMargin: "700px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isDeleted, items.length, total]);

  useEffect(() => {
    if (!browseFilter) return;
    setFilter(browseFilter);
    ackBrowseFilter();
  }, [browseFilter, ackBrowseFilter]);

  useEffect(() => {
    setSelectedIds([...selected]);
  }, [selected, setSelectedIds]);

  useEffect(() => {
    void clientApi.saveRestore({
      browseTarget: location.pathname,
      filter: { ...filter, group: groupBy },
      viewMode,
    });
  }, [filter, locationId, albumId, viewMode, groupBy]);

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
        void clientApi.batchItems([...selected], { rating }).then(() => load());
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "a" && selected.size) {
        e.preventDefault();
        void clientApi.batchItems([...selected], { archived: true }).then(() => load());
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
      const added = await clientApi.addLocation(folderPath.trim());
      setFolderPath("");
      const nestedCount = added.nested?.length ?? 0;
      const parts: string[] = [];
      if (added.alreadyMounted) parts.push(messages.folderAlreadyAdded);
      else if (added.kind === "backup") {
        parts.push(
          added.locked
            ? "Phone backup mounted (locked — open Tools to unlock)"
            : "Phone backup mounted",
        );
      }
      if (nestedCount) {
        parts.push(
          `Mounted ${nestedCount} nested phone backup${nestedCount === 1 ? "" : "s"}`,
        );
      }
      setUploadStatus(parts.length ? parts.join(" · ") : null);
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
        {isBackupLocation ? (
          <>
            <select
              aria-label="Backup source"
              value={filter.backupSource ?? "all"}
              onChange={(e) => {
                const value = e.target.value;
                setFilter((f) => ({
                  ...f,
                  backupSource:
                    value === "all"
                      ? undefined
                      : (value as "camera" | "messages" | "music"),
                  kind: value === "music" ? "audio" : f.kind === "audio" && value !== "music" ? undefined : f.kind,
                  offset: 0,
                }));
                const next = new URLSearchParams(searchParams);
                if (value === "all") next.delete("backupSource");
                else next.set("backupSource", value);
                setSearchParams(next);
              }}
            >
              <option value="all">All sources</option>
              <option value="camera">Camera</option>
              <option value="messages">Messages</option>
              <option value="music">Music</option>
            </select>
            <Link className="btn" to={`/browse/locations/${locationId}/phone`}>
              Phone browser
            </Link>
          </>
        ) : null}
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
        <select
          aria-label="View mode"
          value={viewMode}
          onChange={(e) => setViewMode(e.target.value as typeof viewMode)}
        >
          <option value="xlarge">Extra large</option>
          <option value="large">Large</option>
          <option value="medium">Medium</option>
          <option value="small">Small</option>
          <option value="tiles">Tiles</option>
          <option value="list">List</option>
          <option value="details">Details</option>
        </select>
        <select
          aria-label="Group"
          value={groupBy ?? "none"}
          onChange={(e) => setGroupBy(e.target.value as QueryFilter["group"])}
        >
          <option value="none">{messages.groupNone}</option>
          <option value="year">{messages.groupYear}</option>
          <option value="month">{messages.groupMonth}</option>
          <option value="day">{messages.groupDay}</option>
          <option value="type">{messages.groupType}</option>
          <option value="country">Country</option>
          <option value="city">City</option>
        </select>
        <button type="button" className="btn" onClick={() => setShowMap((v) => !v)}>
          {messages.map}
        </button>
        <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <input
            type="checkbox"
            checked={showStackMembers}
            onChange={(e) => setShowStackMembers(e.target.checked)}
          />
          Show stack members
        </label>
        <button
          type="button"
          className="btn"
          disabled={
            selected.size !== 1 || !items.find((i) => selected.has(i.id))?.stackId
          }
          onClick={() => {
            const item = items.find((i) => selected.has(i.id));
            if (!item?.stackId) return;
            void clientApi.getStack(item.stackId).then((r) => {
              if (r.stack.fileIds.length >= 2) {
                navigate(`/compare?ids=${encodeURIComponent(r.stack.fileIds.join(","))}`);
              }
            });
          }}
        >
          Open stack
        </button>
        <span style={{ color: "var(--muted)" }}>
          {items.length > 0 && items.length < total ? `${items.length} of ${total}` : total} items
          {" · "}
          {selected.size} selected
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
          onBounds={(bounds) =>
            setFilter((f) => ({
              ...f,
              mapBounds: bounds || undefined,
              hasGeo: bounds ? true : f.hasGeo,
              offset: 0,
            }))
          }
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
          placeholder="Folder or backup path (e.g. D:\\Photos)"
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
              onClick={() => void clientApi.embedItems([...selected]).then(() => setUploadStatus("Embed finished"))}
            >
              Embed metadata
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const dest = prompt("Destination folder (relative path)", "Sent");
                if (!dest) return;
                const loc = locationId || locations[0]?.id;
                if (!loc) {
                  setErr("Select a location for send/copy");
                  return;
                }
                void clientApi
                  .sendCopyPlan({
                    locationId: loc,
                    fileIds: [...selected],
                    destRelative: dest,
                    mode: "copy",
                  })
                  .then((r) => {
                    if (!confirm(`Copy ${r.plan.items.length} file(s) to ${dest}?`)) return;
                    return clientApi.sendCopyApply(loc, r.plan);
                  })
                  .then((r) => {
                    if (r) setUploadStatus(`Copied ${r.copied ?? r.moved ?? 0}`);
                    return load();
                  })
                  .catch((e: Error) => setErr(e.message));
              }}
            >
              Send / copy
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
            <label style={{ display: "flex", alignItems: "center", gap: 4 }}>
              Shift dates
              <input
                type="number"
                step="1"
                value={dateShiftDays}
                onChange={(e) => setDateShiftDays(Number(e.target.value))}
                style={{ width: 64 }}
                aria-label="Shift dates by days"
              />
              d
            </label>
            <button
              type="button"
              className="btn"
              disabled={!dateShiftDays}
              onClick={() => {
                if (!dateShiftDays) return;
                const shiftMs = dateShiftDays * 86_400_000;
                void clientApi
                  .batchItems([...selected], { dateShiftMs: shiftMs })
                  .then(() => {
                    setUploadStatus(`Shifted dates on ${selected.size} item(s)`);
                    return load();
                  });
              }}
            >
              Apply date shift
            </button>
            <button
              type="button"
              className="btn"
              disabled={
                [...selected].filter((id) => items.find((i) => i.id === id)?.kind === "photo").length < 2
              }
              onClick={() => {
                const photoIds = [...selected].filter(
                  (id) => items.find((i) => i.id === id)?.kind === "photo",
                );
                if (photoIds.length < 2) return;
                navigate(`/compare?ids=${encodeURIComponent(photoIds.join(","))}`);
              }}
            >
              Compare
            </button>
            <button
              type="button"
              className="btn"
              disabled={
                [...selected].filter((id) => items.find((i) => i.id === id)?.kind === "photo").length < 2
              }
              onClick={() => {
                const photoIds = [...selected].filter(
                  (id) => items.find((i) => i.id === id)?.kind === "photo",
                );
                if (photoIds.length < 2) return;
                void clientApi
                  .createStack(photoIds)
                  .then(() => {
                    setUploadStatus(`Stacked ${photoIds.length} photos`);
                    setSelected(new Set());
                    return load();
                  })
                  .catch((e: Error) => setErr(e.message));
              }}
            >
              Stack
            </button>
            <button
              type="button"
              className="btn"
              disabled={![...selected].some((id) => items.find((i) => i.id === id)?.stackId)}
              onClick={() => {
                const stackIds = new Set(
                  [...selected]
                    .map((id) => items.find((i) => i.id === id)?.stackId)
                    .filter((s): s is string => !!s),
                );
                void Promise.all([...stackIds].map((id) => clientApi.dissolveStack(id)))
                  .then(() => {
                    setUploadStatus("Stack dissolved");
                    return load();
                  })
                  .catch((e: Error) => setErr(e.message));
              }}
            >
              Dissolve stack
            </button>
            <button
              type="button"
              className="btn"
              disabled={
                ![...selected].some((id) => {
                  const it = items.find((i) => i.id === id);
                  return it?.kind === "photo" && !it.raw;
                })
              }
              onClick={() => {
                const photos = items.filter((i) => selected.has(i.id) && i.kind === "photo" && !i.raw);
                if (!photos.length) return;
                if (photos.length > 1 && !confirm(`Rotate ${photos.length} photos clockwise?`)) return;
                const shared = photos.some((p) => {
                  const loc = locations.find((l) => l.catalogId === p.catalogId);
                  return (loc?.otherMountCount ?? 0) > 0;
                });
                if (shared && !confirm("Some files are shared with other profiles. Rotate anyway?")) return;
                void Promise.all(
                  photos.map((p) => clientApi.rotateItem(p.id, { catalogId: p.catalogId, degrees: 90 })),
                )
                  .then(() => {
                    setUploadStatus(`Rotated ${photos.length} photo(s)`);
                    return load();
                  })
                  .catch((e: Error) => setErr(e.message));
              }}
            >
              Rotate clockwise
            </button>
            <button
              type="button"
              className="btn"
              disabled={selected.size < 2}
              onClick={() => {
                const ids = [...selected];
                const sourceId =
                  ids.length === 2
                    ? ids[0]!
                    : prompt(`Source item id for metadata (one of: ${ids.slice(0, 3).join(", ")}…)`, ids[0]);
                if (!sourceId || !selected.has(sourceId)) return;
                const source = items.find((i) => i.id === sourceId);
                if (!source) return;
                const targets = ids.filter((id) => id !== sourceId);
                void clientApi
                  .itemDetail(sourceId)
                  .then((d) =>
                    clientApi.batchItems(targets, {
                      caption: d.caption,
                      rating: d.rating,
                      tags: d.tags,
                      notes: d.notes,
                    }),
                  )
                  .then(() => {
                    setUploadStatus(`Copied metadata to ${targets.length} item(s)`);
                    return load();
                  })
                  .catch((e: Error) => setErr(e.message));
              }}
            >
              Copy metadata
            </button>
            <button
              type="button"
              className="btn"
              disabled={![...selected].some((id) => items.find((i) => i.id === id)?.kind === "audio")}
              onClick={() => {
                const audio = items.filter((i) => selected.has(i.id) && i.kind === "audio");
                if (!audio.length) return;
                try {
                  const raw = sessionStorage.getItem("mediamaster.audioQueue");
                  const prev = raw
                    ? (JSON.parse(raw) as { items: Array<{ id: string; name: string }>; index: number })
                    : { items: [], index: 0 };
                  const seen = new Set(prev.items.map((i) => i.id));
                  for (const a of audio) {
                    if (!seen.has(a.id)) {
                      prev.items.push({ id: a.id, name: a.name });
                      seen.add(a.id);
                    }
                  }
                  sessionStorage.setItem("mediamaster.audioQueue", JSON.stringify(prev));
                  setUploadStatus(`Queued ${audio.length} track(s)`);
                } catch {
                  setErr("Could not update audio queue");
                }
              }}
            >
              Enqueue audio
            </button>
            <button type="button" className="btn" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </>
        ) : null}
      </div>
      {uploadStatus ? <p style={{ color: "var(--ok)" }}>{uploadStatus}</p> : null}
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      <FolderList
        locations={locations}
        messages={messages}
        canEdit={session?.role !== "viewer"}
        onChanged={async (removedId) => {
          if (removedId && removedId === locationId) navigate("/browse");
          await refreshLocations();
          await load();
        }}
      />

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

      {loading && !items.length ? <p className="empty">{messages.loading}</p> : null}
      {!loading && !locations.length && !items.length ? (
        <p className="empty">{messages.emptyLibrary}</p>
      ) : null}
      {!loading && albumId && !items.length ? <p className="empty">{messages.emptyAlbum}</p> : null}

      {isDeleted ? <DeletedList onChange={load} /> : (
        <>
          <BrowseGrid
            items={items}
            viewMode={viewMode}
            groupBy={groupBy}
            selected={selected}
            gridRef={gridRef}
            onOpen={(index) => {
              setViewerPlayLive(false);
              setViewerIndex(index);
            }}
            onPlayLive={(index) => {
              setViewerPlayLive(true);
              setViewerIndex(index);
            }}
            onSelect={(index, e) => {
              const item = items[index];
              if (!item) return;
              if (e.shiftKey && anchorIndex != null) {
                const a = Math.min(anchorIndex, index);
                const b = Math.max(anchorIndex, index);
                setSelected(new Set(items.slice(a, b + 1).map((i) => i.id)));
                return;
              }
              if (e.metaKey || e.ctrlKey) {
                setSelected((prev) => {
                  const next = new Set(prev);
                  if (next.has(item.id)) next.delete(item.id);
                  else next.add(item.id);
                  return next;
                });
                setAnchorIndex(index);
                return;
              }
              setSelected(new Set([item.id]));
              setAnchorIndex(index);
              setViewerPlayLive(false);
              setViewerIndex(index);
            }}
          />
          {items.length > 0 && items.length < total ? (
            <div ref={sentinelRef} className="load-more" aria-live="polite">
              {loadingMore ? messages.loading : null}
            </div>
          ) : null}
        </>
      )}

      {viewerIndex !== null && items[viewerIndex] ? (
        <Viewer
          items={items}
          index={viewerIndex}
          onClose={() => {
            setViewerIndex(null);
            setViewerPlayLive(false);
          }}
          onIndex={(i) => {
            setViewerPlayLive(false);
            setViewerIndex(i);
          }}
          onChanged={load}
          canEdit={session?.role !== "viewer"}
          selectionScope={[...selected]}
          playLive={viewerPlayLive}
        />
      ) : null}
    </div>
  );
}

function groupKey(item: ItemSummary, groupBy: QueryFilter["group"]): string {
  const t = item.captureTime ?? item.mtime;
  const d = new Date(t);
  if (groupBy === "year") return String(d.getUTCFullYear());
  if (groupBy === "month") {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  }
  if (groupBy === "day") {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }
  if (groupBy === "type") return item.kind;
  if (groupBy === "country") return item.placeCountry || "Unknown country";
  if (groupBy === "city") return item.placeCity || "Unknown city";
  return "";
}

function BrowseGrid({
  items,
  viewMode,
  groupBy,
  selected,
  gridRef,
  onOpen,
  onPlayLive,
  onSelect,
}: {
  items: ItemSummary[];
  viewMode: string;
  groupBy: QueryFilter["group"];
  selected: Set<string>;
  gridRef: React.RefObject<HTMLDivElement | null>;
  onOpen: (index: number) => void;
  onPlayLive: (index: number) => void;
  onSelect: (index: number, e: React.MouseEvent) => void;
}) {
  const sections: Array<{ title: string; entries: Array<{ item: ItemSummary; index: number }> }> = [];
  if (!groupBy || groupBy === "none") {
    sections.push({ title: "", entries: items.map((item, index) => ({ item, index })) });
  } else {
    const map = new Map<string, Array<{ item: ItemSummary; index: number }>>();
    items.forEach((item, index) => {
      const key = groupKey(item, groupBy);
      const list = map.get(key) || [];
      list.push({ item, index });
      map.set(key, list);
    });
    for (const [title, entries] of map) sections.push({ title, entries });
  }

  return (
    <div ref={gridRef}>
      {sections.map((section) => (
        <div key={section.title || "all"}>
          {section.title ? <h3 className="group-header">{section.title}</h3> : null}
          <div className={`grid view-${viewMode}`}>
            {section.entries.map(({ item, index }) => {
              const isSel = selected.has(item.id);
              if (viewMode === "list" || viewMode === "details") {
                return (
                  <button
                    type="button"
                    className="row-cell"
                    key={item.id}
                    onClick={(e) => onSelect(index, e)}
                    onDoubleClick={() => onOpen(index)}
                    aria-pressed={isSel}
                    style={isSel ? { outline: "2px solid var(--accent)" } : undefined}
                  >
                    {item.hasThumb ? (
                      <img src={clientApi.mediaUrl(item.id, "thumb")} alt="" width={48} height={48} />
                    ) : (
                      <span className="kind-badge">{item.kind}</span>
                    )}
                    <span>
                      {item.rating ? `${item.rating}★ ` : ""}
                      {item.name}
                      {item.liveCompanionId ? " · LIVE" : ""}
                      {item.stackId ? " · Stack" : ""}
                    </span>
                    {item.liveCompanionId ? (
                      <span
                        role="button"
                        tabIndex={0}
                        className="btn"
                        style={{ padding: "0.15rem 0.4rem", fontSize: "0.7rem" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onPlayLive(index);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            onPlayLive(index);
                          }
                        }}
                      >
                        Play
                      </span>
                    ) : null}
                    {viewMode === "details" ? (
                      <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                        {item.width}×{item.height} · {new Date(item.mtime).toLocaleDateString()}
                      </span>
                    ) : null}
                  </button>
                );
              }
              return (
                <button
                  type="button"
                  className="cell"
                  key={item.id}
                  onClick={(e) => onSelect(index, e)}
                  onDoubleClick={() => onOpen(index)}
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
                  {item.stackId ? <span className="live-badge" style={{ left: 4, right: "auto" }}>Stack</span> : null}
                  {item.liveCompanionId ? (
                    <>
                      <span className="live-badge">LIVE</span>
                      <span
                        role="button"
                        tabIndex={0}
                        className="live-play"
                        aria-label={`Play Live Photo ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onPlayLive(index);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            e.stopPropagation();
                            onPlayLive(index);
                          }
                        }}
                      >
                        ▶
                      </span>
                    </>
                  ) : null}
                  {(viewMode === "tiles" || viewMode === "xlarge" || viewMode === "large") && (
                    <span className="label">
                      {item.rating ? `${item.rating}★ ` : ""}
                      {item.name}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ))}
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
