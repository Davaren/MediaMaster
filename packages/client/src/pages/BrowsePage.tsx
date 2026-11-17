import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type {
  AlbumSummary,
  ItemSummary,
  MediaKind,
  QueryFilter,
  SmartAlbumSummary,
} from "@mediamaster/shared/browser";
import { ApiClientError, clientApi } from "../api";
import { FolderList, isPhoneBackupLocation } from "../components/FolderList";
import { MapPanel } from "../components/MapPanel";
import { SearchHub } from "../components/SearchHub";
import { Viewer } from "../components/Viewer";
import { useAssistant } from "../assistantSession";
import { CollectionsBar } from "../components/CollectionsBar";
import { useApp } from "../state";

const PAGE_SIZE = 100;

export function BrowsePage() {
  const { locationId, albumId } = useParams();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { locations, messages, refreshLocations, connected, session } = useApp();
  const activeLocation = locations.find((l) => l.id === locationId);
  const isBackupLocation = !!activeLocation && isPhoneBackupLocation(activeLocation);
  const phoneBackups = locations.filter(isPhoneBackupLocation);
  const {
    browseFilter,
    ackBrowseFilter,
    selectedIds,
    setSelectedIds,
    setSelectedMedia,
    setCurrentLocation,
  } = useAssistant();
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
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
    name: string;
    phase: "starting" | "uploading" | "finishing" | "done";
  } | null>(null);
  const [viewMode, setViewMode] = useState<
    "xlarge" | "large" | "medium" | "small" | "tiles" | "list" | "details"
  >("medium");
  const [groupBy, setGroupBy] = useState<QueryFilter["group"]>("none");
  const [anchorIndex, setAnchorIndex] = useState<number | null>(null);
  const [dateShiftDays, setDateShiftDays] = useState(0);
  const [showStackMembers, setShowStackMembers] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef<ItemSummary[]>([]);
  const totalRef = useRef(0);
  const revisionRef = useRef(0);
  const queryGen = useRef(0);
  const chainRef = useRef(Promise.resolve());
  const scopeRef = useRef<QueryFilter>({ sort: "newest" });
  const loadMoreRef = useRef<() => void>(() => {});

  const isArchived = location.pathname.includes("/archived");
  const isDeleted = location.pathname.includes("/recently-deleted");
  const isSecure = location.pathname.includes("/browse/secure");

  const [secureUpload, setSecureUpload] = useState(false);
  const [vaultStatus, setVaultStatus] = useState<{
    configured: boolean;
    unlocked: boolean;
    catalogId: string | null;
  } | null>(null);
  const [vaultModal, setVaultModal] = useState<"setup" | "unlock" | null>(null);
  const [vaultPassphrase, setVaultPassphrase] = useState("");
  const [vaultConfirm, setVaultConfirm] = useState("");
  const [vaultBusy, setVaultBusy] = useState(false);
  const pendingSecureFiles = useRef<File[] | null>(null);

  async function refreshVaultStatus() {
    try {
      const s = await clientApi.secureVaultStatus();
      setVaultStatus(s);
      return s;
    } catch {
      setVaultStatus(null);
      return null;
    }
  }

  useEffect(() => {
    void refreshVaultStatus();
  }, [session?.profile?.id, isSecure]);

  useEffect(() => {
    if (!isSecure) return;
    // Drop inherited library filters when entering Vault.
    setFilter((f) => ({
      sort: f.sort ?? "newest",
      kind: f.kind,
      text: f.text,
    }));
  }, [isSecure]);

  useEffect(() => {
    const src = searchParams.get("backupSource");
    const messageChatId = searchParams.get("messageChatId") || undefined;
    setFilter((f) => {
      const next: QueryFilter = { ...f, offset: 0 };
      if (src === "camera" || src === "messages" || src === "music") {
        next.backupSource = src;
        if (src === "music") next.kind = "audio";
      }
      if (messageChatId) {
        next.backupSource = "messages";
        next.messageChatId = messageChatId;
      } else {
        next.messageChatId = undefined;
      }
      return next;
    });
  }, [searchParams]);

  scopeRef.current = isSecure
    ? {
        // Secure vault is a separate store — do not inherit library filters
        // (backupSource/messages/etc. would hide every vault item).
        sort: filter.sort ?? "newest",
        kind: filter.kind,
        text: filter.text,
        secureVault: true,
        hideLiveCompanions,
        showStackMembers,
        limit: undefined,
        offset: undefined,
      }
    : {
        ...filter,
        locationId,
        albumId,
        archived: isArchived ? "only" : undefined,
        recentlyDeleted: isDeleted || undefined,
        secureVault: undefined,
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

  async function load(opts?: { reset?: boolean; poll?: boolean }) {
    if (opts?.reset) {
      queryGen.current += 1;
      itemsRef.current = [];
      totalRef.current = 0;
      revisionRef.current = 0;
      setItems([]);
      setTotal(0);
      setLoading(true);
    }
    const gen = queryGen.current;
    await runSerialized(async () => {
      try {
        if (!connected || gen !== queryGen.current) return;
        const limit = Math.max(PAGE_SIZE, itemsRef.current.length);
        const knownRevision =
          opts?.poll && revisionRef.current > 0 ? revisionRef.current : undefined;
        const result = await clientApi.query(
          {
            ...scopeRef.current,
            offset: 0,
            limit,
          },
          knownRevision != null ? { knownRevision } : undefined,
        );
        if (gen !== queryGen.current) return;
        if (result.unchanged) {
          revisionRef.current = result.revision;
          if (result.total !== totalRef.current) {
            totalRef.current = result.total;
            setTotal(result.total);
          }
          setErr(null);
          return;
        }
        if (
          opts?.poll &&
          result.revision === revisionRef.current &&
          result.total === totalRef.current &&
          result.items.length === itemsRef.current.length &&
          result.items.every((item, i) => item.id === itemsRef.current[i]?.id)
        ) {
          setErr(null);
          return;
        }
        itemsRef.current = result.items;
        totalRef.current = result.total;
        revisionRef.current = result.revision;
        setItems(result.items);
        setTotal(result.total);
        setMapPoints(result.mapPoints ?? []);
        setErr(null);
        void clientApi.setPriority(result.items.slice(0, 40).map((item) => item.id));
      } catch (e) {
        if (gen !== queryGen.current) return;
        if (e instanceof ApiClientError && e.code === "vault_locked") {
          setItems([]);
          setTotal(0);
          setErr(null);
          setVaultModal("unlock");
          return;
        }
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
        revisionRef.current = result.revision;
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
    void (async () => {
      if (isSecure) await refreshVaultStatus();
      await load({ reset: true });
    })();
    void loadAlbums();
    const t = setInterval(() => void load({ poll: true }), 15_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, filter, locationId, albumId, isArchived, isDeleted, isSecure, hideLiveCompanions, showStackMembers]);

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
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const keep = new Set(selectedIds);
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (keep.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [selectedIds]);

  useEffect(() => {
    setSelectedIds([...selected]);
    const summaries = items
      .filter((item) => selected.has(item.id))
      .slice(0, 12)
      .map((item) => ({
        id: item.id,
        name: item.name,
        kind: item.kind,
        caption: item.caption,
        captureTime: item.captureTime,
      }));
    // Preserve selection order from the Set iteration when items aren't all loaded yet
    if (summaries.length < selected.size) {
      const known = new Set(summaries.map((s) => s.id));
      for (const id of selected) {
        if (known.has(id) || summaries.length >= 12) continue;
        summaries.push({ id, name: id, kind: "photo", caption: null, captureTime: null });
      }
    }
    setSelectedMedia(summaries);
  }, [selected, items, setSelectedIds, setSelectedMedia]);

  useEffect(() => {
    if (locationId) {
      setCurrentLocation({
        id: locationId,
        label: activeLocation?.label || locationId,
      });
    } else {
      setCurrentLocation(null);
    }
  }, [locationId, activeLocation?.label, setCurrentLocation]);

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

  async function runUpload(selected: File[], secure: boolean) {
    if (!selected.length) return;
    const files = selected.map((f) => ({
      name: f.name,
      relativePath: f.name,
      file: f,
    }));
    const targetLocationId =
      locationId ||
      locations.find((l) => l.kind === "folder" && !l.offline)?.id ||
      locations.find((l) => !l.offline)?.id ||
      locations[0]?.id;
    if (!secure && !targetLocationId) {
      setErr("Add a folder location before uploading");
      return;
    }
    setUploadStatus(null);
    setErr(null);
    setUploadProgress({
      current: 0,
      total: files.length,
      name: files[0]?.name ?? "",
      phase: "starting",
    });
    try {
      const { upload } = await clientApi.startUpload({
        ...(secure ? { secure: true } : { locationId: targetLocationId! }),
        albumId: secure ? null : albumId || null,
        duplicatePolicy: "skip",
        files: files.map((f) => ({ name: f.name, relativePath: f.relativePath })),
      });
      let ok = 0;
      let skipped = 0;
      let failed = 0;
      const failures: string[] = [];
      for (let i = 0; i < files.length; i++) {
        setUploadProgress({
          current: i,
          total: files.length,
          name: files[i].name,
          phase: "uploading",
        });
        const buf = new Uint8Array(await files[i].file.arrayBuffer());
        let binary = "";
        for (let j = 0; j < buf.length; j++) binary += String.fromCharCode(buf[j]);
        const contentBase64 = btoa(binary);
        const { file } = await clientApi.uploadFile(upload.id, {
          index: i,
          relativePath: files[i].relativePath,
          contentBase64,
        });
        if (file.state === "success") ok += 1;
        else if (file.state === "skip") skipped += 1;
        else {
          failed += 1;
          failures.push(`${files[i].name}: ${file.message || file.state}`);
        }
        setUploadProgress({
          current: i + 1,
          total: files.length,
          name: files[i].name,
          phase: "uploading",
        });
      }
      setUploadProgress({
        current: files.length,
        total: files.length,
        name: "",
        phase: "finishing",
      });
      await clientApi.finishUpload(upload.id);
      setUploadProgress({
        current: files.length,
        total: files.length,
        name: "",
        phase: "done",
      });
      const parts = [
        ok ? `${ok} uploaded` : null,
        skipped ? `${skipped} skipped` : null,
        failed ? `${failed} failed` : null,
      ].filter(Boolean);
      setUploadStatus(
        `${secure ? "Vault upload" : "Upload"}: ${parts.join(", ") || "nothing added"}`,
      );
      if (failures.length) {
        setErr(failures.slice(0, 3).join(" · "));
      }
      if (secure) {
        await refreshVaultStatus();
        if (!isSecure) {
          navigate("/browse/secure");
        } else {
          await load({ reset: true });
        }
      } else {
        if (targetLocationId && targetLocationId !== locationId && !albumId) {
          navigate(`/browse/locations/${targetLocationId}`);
        } else {
          await load({ reset: true });
        }
      }
      await loadAlbums();
      window.setTimeout(() => setUploadProgress(null), 1500);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Upload failed");
      setUploadProgress(null);
      setUploadStatus(null);
    }
  }

  async function onUploadFiles(selected: File[]) {
    if (!selected.length) return;
    const wantSecure = secureUpload || isSecure;
    if (wantSecure) {
      // Always re-check with the server — catalogue restarts clear in-memory unlock.
      const status = await refreshVaultStatus();
      if (!status?.configured) {
        pendingSecureFiles.current = selected;
        setVaultModal("setup");
        return;
      }
      if (!status.unlocked) {
        pendingSecureFiles.current = selected;
        setVaultModal("unlock");
        return;
      }
      await runUpload(selected, true);
      return;
    }
    const loc =
      locationId ||
      locations.find((l) => l.kind === "folder" && !l.offline)?.id ||
      locations[0]?.id;
    if (!loc) {
      setErr("Add a folder location before uploading");
      return;
    }
    await runUpload(selected, false);
  }

  async function submitVaultModal() {
    if (!vaultPassphrase) return;
    if (vaultModal === "setup" && vaultPassphrase !== vaultConfirm) {
      setErr("Passphrases do not match");
      return;
    }
    if (vaultPassphrase.length < 4) {
      setErr("Passphrase must be at least 4 characters");
      return;
    }
    setVaultBusy(true);
    setErr(null);
    try {
      if (vaultModal === "setup") {
        await clientApi.secureVaultSetup(vaultPassphrase);
      } else {
        await clientApi.secureVaultUnlock(vaultPassphrase);
      }
      await refreshVaultStatus();
      setVaultModal(null);
      setVaultPassphrase("");
      setVaultConfirm("");
      const pending = pendingSecureFiles.current;
      pendingSecureFiles.current = null;
      if (pending?.length) await runUpload(pending, true);
      else if (isSecure) await load({ reset: true });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Vault action failed");
    } finally {
      setVaultBusy(false);
    }
  }

  const scopeTitle = isDeleted
    ? messages.recentlyDeleted
    : isSecure
      ? messages.secureUploads
      : isArchived
      ? messages.archived
      : albumId
        ? albums.find((a) => a.id === albumId)?.name || messages.albums
        : activeLocation
          ? activeLocation.label
          : messages.browse;

  const itemCountLabel =
    items.length > 0 && items.length < total ? `${items.length} of ${total}` : `${total}`;
  const selectedPhotos = items.filter((item) => selected.has(item.id) && item.kind === "photo");
  const selectedAnalyzable = items.filter(
    (item) => selected.has(item.id) && (item.kind === "photo" || item.kind === "video"),
  );
  const selectionScope = useMemo(() => [...selected], [selected]);

  return (
    <div className="browse-layout">
      {libraryOpen ? (
        <button
          type="button"
          className="browse-library-backdrop"
          aria-label="Close library"
          onClick={() => setLibraryOpen(false)}
        />
      ) : null}
      <aside className={`browse-library${libraryOpen ? " open" : ""}`} aria-label="Library">
        <div className="browse-library-section">
          <h2>Library</h2>
          <div className="chip-nav">
            <Link
              className={`chip${!locationId && !albumId && !isArchived && !isDeleted && !isSecure ? " active" : ""}`}
              to="/browse"
              onClick={() => setLibraryOpen(false)}
            >
              All
            </Link>
            <Link className={`chip${isArchived ? " active" : ""}`} to="/browse/archived" onClick={() => setLibraryOpen(false)}>
              {messages.archived}
            </Link>
            <Link className={`chip${isSecure ? " active" : ""}`} to="/browse/secure" onClick={() => setLibraryOpen(false)}>
              {messages.secureUploads}
            </Link>
            <Link className={`chip${isDeleted ? " active" : ""}`} to="/browse/recently-deleted" onClick={() => setLibraryOpen(false)}>
              {messages.recentlyDeleted}
            </Link>
          </div>
        </div>

        <FolderList
          locations={locations}
          messages={messages}
          canEdit={session?.role !== "viewer"}
          activeLocationId={locationId}
          folderPath={folderPath}
          onFolderPathChange={setFolderPath}
          onAddFolder={() => void addFolder()}
          addBusy={busy}
          onSelect={() => setLibraryOpen(false)}
          onChanged={async (removedId) => {
            if (removedId && removedId === locationId) navigate("/browse");
            await refreshLocations();
            await load();
          }}
        />

        <CollectionsBar albums={albums} />

        <div className="browse-library-section">
          <h2>{messages.albums}</h2>
          <div className="toolbar" style={{ marginBottom: "0.45rem" }}>
            <input
              style={{ flex: 1, minWidth: 0 }}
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
          </div>
          <div className="chip-nav">
            {albums.map((a) => (
              <Link
                key={a.id}
                className={`chip${albumId === a.id ? " active" : ""}`}
                to={`/browse/albums/${a.id}`}
                onClick={() => setLibraryOpen(false)}
              >
                <span>{a.name}</span>
                <span className="muted">{a.itemCount}</span>
              </Link>
            ))}
            {smartAlbums.map((a) => (
              <button
                key={a.id}
                type="button"
                className="chip"
                onClick={() => {
                  setFilter({ ...a.filter });
                  setLibraryOpen(false);
                }}
              >
                Smart: {a.name}
              </button>
            ))}
            <button
              type="button"
              className="btn ghost"
              onClick={() => void clientApi.createSmartAlbum("From search", filter).then(loadAlbums)}
            >
              Save smart album
            </button>
          </div>
        </div>
      </aside>

      <div className="browse-canvas">
        <div className="browse-sticky-header">
          <div className="browse-header-top">
            <div className="page-header-main">
              <div className="toolbar" style={{ marginBottom: 0 }}>
                <button type="button" className="btn ghost browse-library-toggle" onClick={() => setLibraryOpen(true)}>
                  Library
                </button>
                <h1 className="page-title">{scopeTitle}</h1>
              </div>
              <p className="page-sub">
                {itemCountLabel} items · {selected.size} selected
              </p>
            </div>
            <div className="page-header-actions">
              {phoneBackups.length === 1 && !isBackupLocation ? (
                <Link className="btn" to={`/browse/locations/${phoneBackups[0].id}/phone`}>
                  Phone browser
                </Link>
              ) : null}
              {isBackupLocation ? (
                filter.messageChatId ? (
                  <Link
                    className="btn"
                    to={`/browse/locations/${locationId}/phone?category=messages&chat=${encodeURIComponent(filter.messageChatId)}`}
                  >
                    Open chat
                  </Link>
                ) : (
                  <Link className="btn" to={`/browse/locations/${locationId}/phone`}>
                    Phone browser
                  </Link>
                )
              ) : null}
              <label className="btn" style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
                <input
                  type="checkbox"
                  checked={secureUpload || isSecure}
                  disabled={isSecure}
                  onChange={(e) => setSecureUpload(e.target.checked)}
                />
                {messages.secureUpload}
              </label>
              {isSecure && vaultStatus?.unlocked ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void clientApi.secureVaultLock().then(() => refreshVaultStatus()).then(() => {
                      setItems([]);
                      setTotal(0);
                    })
                  }
                >
                  {messages.lockVault}
                </button>
              ) : null}
              {isSecure && vaultStatus && !vaultStatus.unlocked ? (
                <button type="button" className="btn" onClick={() => setVaultModal(vaultStatus.configured ? "unlock" : "setup")}>
                  {vaultStatus.configured ? messages.unlockVault : messages.setupVault}
                </button>
              ) : null}
              <button type="button" className="btn" onClick={() => fileInputRef.current?.click()}>
                {messages.upload}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  // Snapshot before clearing — FileList is live and empties when value is reset.
                  const selected = e.target.files ? Array.from(e.target.files) : [];
                  e.target.value = "";
                  void onUploadFiles(selected);
                }}
              />
            </div>
          </div>

          {isSecure && vaultStatus && !vaultStatus.unlocked ? (
            <p className="page-sub">{messages.vaultLockedHint}</p>
          ) : null}

          {vaultModal ? (
            <div
              role="dialog"
              aria-modal="true"
              aria-label={vaultModal === "setup" ? messages.setupVault : messages.unlockVault}
              style={{
                position: "fixed",
                inset: 0,
                background: "rgba(0,0,0,0.45)",
                display: "grid",
                placeItems: "center",
                zIndex: 80,
              }}
              onClick={() => {
                if (!vaultBusy) {
                  setVaultModal(null);
                  pendingSecureFiles.current = null;
                }
              }}
            >
              <div
                className="panel"
                style={{ minWidth: 320, maxWidth: 420, padding: "1rem" }}
                onClick={(e) => e.stopPropagation()}
              >
                <h2 style={{ marginTop: 0 }}>
                  {vaultModal === "setup" ? messages.setupVault : messages.unlockVault}
                </h2>
                <p className="muted" style={{ marginTop: 0 }}>
                  {vaultModal === "setup" ? messages.vaultSetupHint : messages.vaultLockedHint}
                </p>
                <label>
                  {messages.vaultPassphrase}
                  <input
                    type="password"
                    autoFocus
                    value={vaultPassphrase}
                    onChange={(e) => setVaultPassphrase(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void submitVaultModal();
                    }}
                  />
                </label>
                {vaultModal === "setup" ? (
                  <label>
                    {messages.vaultConfirmPassphrase}
                    <input
                      type="password"
                      value={vaultConfirm}
                      onChange={(e) => setVaultConfirm(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void submitVaultModal();
                      }}
                    />
                  </label>
                ) : null}
                <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.75rem" }}>
                  <button type="button" className="btn primary" disabled={vaultBusy} onClick={() => void submitVaultModal()}>
                    {vaultModal === "setup" ? messages.setupVault : messages.unlockVault}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={vaultBusy}
                    onClick={() => {
                      setVaultModal(null);
                      pendingSecureFiles.current = null;
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {!isDeleted ? (
            <SearchHub
              compact
              filter={filter}
              onChange={(next) => {
                setFilter({ ...next, offset: 0 });
                if (searchParams.has("messageChatId") && !next.messageChatId) {
                  const params = new URLSearchParams(searchParams);
                  params.delete("messageChatId");
                  if (!next.backupSource) params.delete("backupSource");
                  else params.set("backupSource", next.backupSource);
                  setSearchParams(params);
                }
              }}
            />
          ) : null}

          {filter.personIds?.length || filter.peopleAny?.length ? (
            <div className="toolbar" style={{ marginTop: "0.45rem" }}>
              {filter.peopleAny?.map((name) => (
                <span key={`name-${name}`} className="chip active">
                  of {name}
                </span>
              ))}
              {filter.personIds?.length ? (
                <span className="chip active">
                  {filter.personIds.length === 1 ? "selected person" : `${filter.personIds.length} people`}
                </span>
              ) : null}
              <button
                type="button"
                className="btn ghost"
                onClick={() =>
                  setFilter((f) => ({
                    ...f,
                    personIds: undefined,
                    peopleAny: undefined,
                    offset: 0,
                  }))
                }
              >
                Clear people filter
              </button>
            </div>
          ) : null}

          <div className="browse-filters">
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
              <select
                aria-label="Backup source"
                value={filter.backupSource ?? "all"}
                onChange={(e) => {
                  const value = e.target.value;
                  setFilter((f) => ({
                    ...f,
                    backupSource:
                      value === "all" ? undefined : (value as "camera" | "messages" | "music"),
                    messageChatId: undefined,
                    kind:
                      value === "music"
                        ? "audio"
                        : f.kind === "audio" && value !== "music"
                          ? undefined
                          : f.kind,
                    offset: 0,
                  }));
                  const next = new URLSearchParams(searchParams);
                  if (value === "all") next.delete("backupSource");
                  else next.set("backupSource", value);
                  next.delete("messageChatId");
                  setSearchParams(next);
                }}
              >
                <option value="all">All sources</option>
                <option value="camera">Camera</option>
                <option value="messages">Messages</option>
                <option value="music">Music</option>
              </select>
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
            <label className="inline" style={{ display: "flex", alignItems: "center", gap: 4, color: "var(--muted)", fontSize: "0.85rem" }}>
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
              disabled={selected.size !== 1 || !items.find((i) => selected.has(i.id))?.stackId}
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
          </div>
        </div>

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

        {selected.size ? (
          <div className="selection-bar" role="toolbar" aria-label="Selection actions">
            <span className="selection-bar-count">{selected.size} selected</span>
            {session?.role !== "viewer" ? (
              <button
                type="button"
                className="btn primary"
                disabled={!selectedAnalyzable.length}
                title="Scan faces, tags, and captions for the selected photos and videos"
                onClick={() => {
                  if (!selectedAnalyzable.length) {
                    setErr("Select at least one photo or video to analyze");
                    return;
                  }
                  const skipped = selected.size - selectedAnalyzable.length;
                  void clientApi
                    .analyzeFiles(selectedAnalyzable)
                    .then((started) => {
                      const ids = started.map((r) => r.task.id).join(", ");
                      const n = selectedAnalyzable.length;
                      setUploadStatus(
                        `Analyzing ${n} item${n === 1 ? "" : "s"}${
                          skipped > 0
                            ? ` (${skipped} other file${skipped === 1 ? "" : "s"} skipped)`
                            : ""
                        }${ids ? `: ${ids}` : ""}`,
                      );
                    })
                    .catch((e: Error) => setErr(e.message));
                }}
              >
                Analyze{selectedAnalyzable.length > 1 ? ` ${selectedAnalyzable.length}` : ""}
              </button>
            ) : null}
            {session?.role !== "viewer" ? (
              <button
                type="button"
                className="btn"
                disabled={!selectedPhotos.length}
                title="Open repair / recovery wizard for selected photos"
                onClick={() => navigate("/tools/repair")}
              >
                Repair…
              </button>
            ) : null}
            <button type="button" className="btn danger" onClick={() => void trashSelected()}>
              {messages.trash}
            </button>
            <button
              type="button"
              className="btn"
              title="Download selected media"
              onClick={() => {
                const chosen = items.filter((i) => selected.has(i.id));
                chosen.forEach((item, i) => {
                  window.setTimeout(() => {
                    clientApi.downloadMedia(item.id, item.name, "original");
                  }, i * 150);
                });
                setUploadStatus(
                  `Downloading ${chosen.length} item${chosen.length === 1 ? "" : "s"}…`,
                );
              }}
            >
              Download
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
            <button type="button" className="btn ghost" onClick={() => setSelected(new Set())}>
              Clear
            </button>
          </div>
        ) : null}

        {uploadProgress ? (
          <div className="upload-progress" role="status" aria-live="polite">
            <div className="upload-progress-meta">
              <span>
                {uploadProgress.phase === "starting"
                  ? "Starting upload…"
                  : uploadProgress.phase === "finishing"
                    ? "Finishing upload…"
                    : uploadProgress.phase === "done"
                      ? "Upload complete"
                      : `Uploading ${Math.min(uploadProgress.current + 1, uploadProgress.total)}/${uploadProgress.total}`}
                {uploadProgress.phase === "uploading" && uploadProgress.name
                  ? `: ${uploadProgress.name}`
                  : null}
              </span>
              <span className="muted">
                {uploadProgress.total
                  ? `${Math.round((uploadProgress.current / uploadProgress.total) * 100)}%`
                  : "0%"}
              </span>
            </div>
            <div className="upload-progress-track" aria-hidden="true">
              <div
                className="upload-progress-fill"
                style={{
                  width: `${
                    uploadProgress.total
                      ? Math.min(100, Math.round((uploadProgress.current / uploadProgress.total) * 100))
                      : 0
                  }%`,
                }}
              />
            </div>
          </div>
        ) : null}
        {uploadStatus ? <p style={{ color: "var(--ok)" }}>{uploadStatus}</p> : null}
        {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}

        {loading && !items.length ? (
          <div className="empty-state">
            <h2>{messages.loading}</h2>
            <p>Loading your library…</p>
          </div>
        ) : null}
        {!loading && isSecure && !items.length ? (
          <div className="empty-state">
            <h2>
              {vaultStatus && !vaultStatus.unlocked
                ? messages.unlockVault
                : vaultStatus && !vaultStatus.configured
                  ? messages.setupVault
                  : "No Vault items yet"}
            </h2>
            <p>
              {vaultStatus && !vaultStatus.unlocked
                ? messages.vaultLockedHint
                : vaultStatus && !vaultStatus.configured
                  ? messages.vaultSetupHint
                  : "Use Upload on this page to add encrypted files for this profile."}
            </p>
            {vaultStatus && (!vaultStatus.unlocked || !vaultStatus.configured) ? (
              <button
                type="button"
                className="btn primary"
                onClick={() => setVaultModal(vaultStatus.configured ? "unlock" : "setup")}
              >
                {vaultStatus.configured ? messages.unlockVault : messages.setupVault}
              </button>
            ) : null}
          </div>
        ) : null}
        {!loading && !isSecure && !locations.length && !items.length ? (
          <div className="empty-state">
            <h2>{messages.emptyLibrary}</h2>
            <p>Add a folder or phone backup from the library column to get started.</p>
          </div>
        ) : null}
        {!loading && locationId && !activeLocation && !items.length ? (
          <div className="empty-state">
            <h2>Location not in this profile</h2>
            <p>Sign in to the profile that mounted this backup, or open it from Folders.</p>
          </div>
        ) : null}
        {!loading && albumId && !items.length ? (
          <div className="empty-state">
            <h2>{messages.emptyAlbum}</h2>
            <p>This album has no items yet.</p>
          </div>
        ) : null}
        {!loading &&
        locationId &&
        activeLocation &&
        !items.length &&
        filter.backupSource === "messages" ? (
          <div className="empty-state">
            <h2>No message media in the library</h2>
            <p>
              Attachment files tagged as Messages will appear here. Open{" "}
              <Link to={`/browse/locations/${locationId}/phone?category=messages`}>
                Phone → Messages
              </Link>{" "}
              for conversations, or{" "}
              <Link to={`/browse/locations/${locationId}/phone?category=apps`}>Apps</Link> for
              WhatsApp / Telegram / Skype.
            </p>
          </div>
        ) : null}

        {isDeleted ? (
          <DeletedList viewMode={viewMode} onChange={load} />
        ) : (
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
              onOpenMessage={(item) => {
                void (async () => {
                  const locId =
                    locationId ||
                    locations.find((l) => l.catalogId === item.catalogId)?.id ||
                    locations.find((l) => l.kind === "backup")?.id;
                  if (!locId) {
                    setErr("Open a backup location to view this message");
                    return;
                  }
                  let chat = item.messageChatId || undefined;
                  let message = item.messageId || undefined;
                  try {
                    const origin = await clientApi.phoneResolveMessage(locId, item.id);
                    chat = origin.chatId;
                    message = origin.messageId;
                  } catch {
                    /* fall back to stored ids */
                  }
                  const params = new URLSearchParams({ category: "messages" });
                  if (chat) params.set("chat", chat);
                  if (message) params.set("message", message);
                  params.set("file", item.id);
                  navigate(`/browse/locations/${locId}/phone?${params.toString()}`);
                })();
              }}
              onToggleSelect={(index) => {
                const item = items[index];
                if (!item) return;
                setSelected((prev) => {
                  const next = new Set(prev);
                  if (next.has(item.id)) next.delete(item.id);
                  else next.add(item.id);
                  return next;
                });
                setAnchorIndex(index);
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
            selectionScope={selectionScope}
            playLive={viewerPlayLive}
          />
        ) : null}
      </div>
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

function formatDurationSec(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function mediaCornerBadge(
  item: ItemSummary,
  onPlayLive?: (e: React.MouseEvent | React.KeyboardEvent) => void,
): ReactNode {
  if (item.liveCompanionId || item.isLivePrimary) {
    return (
      <span
        role="button"
        tabIndex={0}
        className="media-badge live-badge"
        aria-label={`Play Live Photo ${item.name}`}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          onPlayLive?.(e);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            onPlayLive?.(e);
          }
        }}
      >
        LIVE
      </span>
    );
  }
  if (item.kind === "video") {
    const dur = formatDurationSec(item.duration);
    return <span className="media-badge video-badge">▶{dur ? ` ${dur}` : ""}</span>;
  }
  if (item.kind === "audio") {
    const dur = formatDurationSec(item.duration);
    return <span className="media-badge audio-badge">♪{dur ? ` ${dur}` : ""}</span>;
  }
  return null;
}

function BrowseGrid({
  items,
  viewMode,
  groupBy,
  selected,
  gridRef,
  onOpen,
  onPlayLive,
  onOpenMessage,
  onSelect,
  onToggleSelect,
}: {
  items: ItemSummary[];
  viewMode: string;
  groupBy: QueryFilter["group"];
  selected: Set<string>;
  gridRef: React.RefObject<HTMLDivElement | null>;
  onOpen: (index: number) => void;
  onPlayLive: (index: number) => void;
  onOpenMessage: (item: ItemSummary) => void;
  onSelect: (index: number, e: React.MouseEvent) => void;
  onToggleSelect: (index: number) => void;
}) {
  const selecting = selected.size > 0;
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
    <div ref={gridRef} className={selecting ? "grid-selecting" : undefined}>
      {sections.map((section) => (
        <div key={section.title || "all"}>
          {section.title ? <h3 className="group-header">{section.title}</h3> : null}
          <div className={`grid view-${viewMode}`}>
            {section.entries.map(({ item, index }) => {
              const isSel = selected.has(item.id);
              const fromMessages = item.backupSource === "messages";
              const selectCheck = (
                <span
                  role="checkbox"
                  tabIndex={0}
                  className={`select-check${isSel ? " checked" : ""}`}
                  aria-checked={isSel}
                  aria-label={`Select ${item.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    onToggleSelect(index);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      onToggleSelect(index);
                    }
                  }}
                >
                  {isSel ? "✓" : ""}
                </span>
              );

              if (viewMode === "list" || viewMode === "details") {
                return (
                  <div
                    role="button"
                    tabIndex={0}
                    className={`row-cell${isSel ? " selected" : ""}`}
                    key={item.id}
                    onClick={(e) => onSelect(index, e)}
                    onDoubleClick={() => onOpen(index)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") onOpen(index);
                    }}
                    aria-pressed={isSel}
                  >
                    <span className="row-thumb">
                      {selectCheck}
                      {item.hasThumb || (item.kind === "photo" && !item.raw) ? (
                        <img src={clientApi.mediaUrl(item.id, "thumb")} alt="" width={48} height={48} />
                      ) : (
                        <span className="kind-badge">{item.kind}</span>
                      )}
                    </span>
                    <span>
                      {item.rating ? `${item.rating}★ ` : ""}
                      {item.name}
                      {item.hasEdits ? " ●" : ""}
                      {item.liveCompanionId || item.isLivePrimary ? (
                        <>
                          {" · "}
                          <span
                            role="button"
                            tabIndex={0}
                            className="live-badge-inline"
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
                            LIVE
                          </span>
                        </>
                      ) : null}
                      {fromMessages ? (
                        <>
                          {" · "}
                          <span
                            role="link"
                            tabIndex={0}
                            className="message-link"
                            title="Open in Phone browser"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenMessage(item);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                e.stopPropagation();
                                onOpenMessage(item);
                              }
                            }}
                          >
                            Text
                          </span>
                        </>
                      ) : null}
                      {item.stackId ? " · Stack" : ""}
                      {item.raw ? " · RAW" : ""}
                    </span>
                    {viewMode === "details" ? (
                      <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                        {item.width}×{item.height} · {new Date(item.mtime).toLocaleDateString()}
                      </span>
                    ) : null}
                  </div>
                );
              }
              return (
                <div
                  role="button"
                  tabIndex={0}
                  className={`cell${isSel ? " selected" : ""}`}
                  key={item.id}
                  onClick={(e) => onSelect(index, e)}
                  onDoubleClick={() => onOpen(index)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onOpen(index);
                  }}
                  aria-label={item.name}
                  aria-pressed={isSel}
                >
                  {selectCheck}
                  {item.hasThumb || (item.kind === "photo" && !item.raw) ? (
                    <img src={clientApi.mediaUrl(item.id, "thumb")} alt="" loading="lazy" />
                  ) : (
                    <div style={{ padding: "0.5rem", color: "var(--muted)", fontSize: "0.75rem" }}>
                      {item.kind}
                    </div>
                  )}
                  {mediaCornerBadge(item, () => onPlayLive(index))}
                  {item.stackId ? <span className="stack-badge">Stack</span> : null}
                  {item.raw ? <span className="raw-badge">RAW</span> : null}
                  {fromMessages ? (
                    <span
                      role="link"
                      tabIndex={0}
                      className="message-badge"
                      title={
                        item.messageChatId
                          ? "Open chat in Phone browser"
                          : "Open messages in Phone browser"
                      }
                      aria-label={`Open text conversation for ${item.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                        onOpenMessage(item);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          onOpenMessage(item);
                        }
                      }}
                    >
                      💬
                    </span>
                  ) : null}
                  {(viewMode === "tiles" || viewMode === "xlarge" || viewMode === "large") && (
                    <span className="label">
                      {item.rating ? `${item.rating}★ ` : ""}
                      {item.name}
                      {item.hasEdits ? <span className="edited-badge"> ●</span> : null}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function DeletedList({
  viewMode,
  onChange,
}: {
  viewMode: "xlarge" | "large" | "medium" | "small" | "tiles" | "list" | "details";
  onChange: () => void;
}) {
  const { messages } = useApp();
  const [items, setItems] = useState<Awaited<ReturnType<typeof clientApi.recentlyDeleted>>["items"]>(
    [],
  );
  useEffect(() => {
    void clientApi.recentlyDeleted().then((r) => setItems(r.items));
  }, []);

  async function refresh() {
    const r = await clientApi.recentlyDeleted();
    setItems(r.items);
  }

  function restore(id: string) {
    void clientApi
      .restoreDeleted(id)
      .then(() => {
        onChange();
        return refresh();
      })
      .catch((e: Error) => alert(e.message));
  }

  function permanentlyDelete(id: string) {
    if (!confirm(messages.confirmPermanentDelete)) return;
    void clientApi.permanentDelete(id).then(() => refresh());
  }

  const listMode = viewMode === "list" || viewMode === "details";
  const showNameOnCell = viewMode === "tiles" || viewMode === "xlarge" || viewMode === "large";

  return (
    <div className="panel deleted-list">
      {!items.length ? <p className="empty">Nothing in Recently deleted.</p> : null}
      <div className={`grid view-${viewMode}`}>
        {items.map((it) => {
          const showThumb = it.hasThumb || (it.kind === "photo" && !it.raw) || it.kind == null;
          const thumb = showThumb ? (
            <img
              src={clientApi.mediaUrl(it.fileId, "thumb")}
              alt=""
              loading="lazy"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          ) : (
            <span className="kind-badge">{it.kind ?? "file"}</span>
          );
          const actions = (
            <span className="deleted-actions">
              <button type="button" className="btn" onClick={() => restore(it.id)}>
                {messages.restore}
              </button>
              <button type="button" className="btn danger" onClick={() => permanentlyDelete(it.id)}>
                {messages.permanentDelete}
              </button>
            </span>
          );

          if (listMode) {
            return (
              <div key={it.id} className="row-cell deleted-row-cell">
                <span className="row-thumb">{thumb}</span>
                <span className="deleted-meta">
                  {it.name}
                  <span className="muted">
                    {" "}
                    · trashed {new Date(it.trashedAt).toLocaleString()}
                    {viewMode === "details" && it.kind ? ` · ${it.kind}` : ""}
                  </span>
                </span>
                {actions}
              </div>
            );
          }

          return (
            <div key={it.id} className="deleted-tile">
              <div className="cell deleted-thumb">
                {thumb}
                {showNameOnCell ? <span className="label">{it.name}</span> : null}
              </div>
              {actions}
            </div>
          );
        })}
      </div>
    </div>
  );
}
