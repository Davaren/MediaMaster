import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { LocationSummary } from "@mediamaster/shared/browser";
import { en } from "@mediamaster/shared/browser";
import { clientApi } from "../api";

type RemoveMode = "detach" | "purge";

export function isPhoneBackupLocation(loc: Pick<LocationSummary, "kind" | "locked">): boolean {
  return loc.kind !== "folder" || loc.locked;
}

function statusBits(loc: LocationSummary, messages: typeof en): string[] {
  const bits: string[] = [];
  if (isPhoneBackupLocation(loc) || loc.kind === "backup") bits.push("backup");
  if (loc.locked) bits.push("locked");
  if (loc.offline) bits.push(messages.offlineLocation);
  if (loc.sharedCatalog) bits.push(`+${loc.otherMountCount} shared`);
  return bits;
}

export function FolderList({
  locations,
  messages,
  canEdit,
  activeLocationId,
  folderPath,
  onFolderPathChange,
  onAddFolder,
  addBusy,
  onSelect,
  onChanged,
}: {
  locations: LocationSummary[];
  messages: typeof en;
  canEdit: boolean;
  activeLocationId?: string;
  folderPath: string;
  onFolderPathChange: (value: string) => void;
  onAddFolder: () => void;
  addBusy?: boolean;
  onSelect?: () => void;
  onChanged: (removedId?: string) => Promise<void>;
}) {
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuId) return;
    function onDoc(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuId(null);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuId(null);
    }
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuId]);

  async function run(id: string, action: () => Promise<void>) {
    setBusyId(id);
    setErr(null);
    setMenuId(null);
    try {
      await action();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Folder update failed");
    } finally {
      setBusyId(null);
    }
  }

  async function changePath(loc: LocationSummary) {
    const next = prompt(messages.changePath, loc.path);
    if (!next || next.trim() === loc.path) return;
    if (loc.sharedCatalog) {
      const warning = messages.sharedCatalogWarning.replace(
        "{count}",
        String(loc.otherMountCount),
      );
      if (!confirm(warning)) return;
    }
    await clientApi.relink(loc.id, next.trim());
    await onChanged();
  }

  async function renameLabel(loc: LocationSummary) {
    const next = prompt(messages.renameLabel, loc.label);
    if (!next) return;
    const label = next.trim();
    if (!label || label === loc.label) return;
    await clientApi.renameLocation(loc.id, label);
    await onChanged();
  }

  async function remove(loc: LocationSummary, mode: RemoveMode) {
    if (loc.sharedCatalog && mode === "detach") {
      const warning = messages.sharedCatalogWarning.replace(
        "{count}",
        String(loc.otherMountCount),
      );
      if (!confirm(`${messages.confirmDetach}\n\n${warning}`)) return;
    } else if (!confirm(mode === "purge" ? messages.confirmPurge : messages.confirmDetach)) {
      return;
    }
    await clientApi.removeLocation(loc.id, mode);
    await onChanged(loc.id);
  }

  function goTo(locId: string) {
    onSelect?.();
    navigate(`/browse/locations/${locId}`);
  }

  return (
    <section className="browse-library-section folder-list" aria-label={messages.folders}>
      <h2>{messages.folders}</h2>

      <div className="folder-add">
        <input
          placeholder="Folder or backup path"
          value={folderPath}
          onChange={(e) => onFolderPathChange(e.target.value)}
          aria-label="Folder path"
          onKeyDown={(e) => {
            if (e.key === "Enter") onAddFolder();
          }}
        />
        <button type="button" className="btn primary" disabled={addBusy} onClick={onAddFolder}>
          {messages.addFolder}
        </button>
      </div>

      {!locations.length ? (
        <p className="folder-empty helper-text">No folders yet. Add a path above to mount one.</p>
      ) : (
        <ul className="folder-rows">
          {locations.map((loc) => {
            const active = activeLocationId === loc.id;
            const busy = busyId === loc.id;
            const bits = statusBits(loc, messages);
            const open = menuId === loc.id;
            return (
              <li
                key={loc.id}
                className={`folder-row${active ? " active" : ""}${busy ? " busy" : ""}`}
              >
                <Link
                  className="folder-main"
                  to={`/browse/locations/${loc.id}`}
                  title={canEdit ? `${loc.path}\n${messages.renameLabelHint}` : loc.path}
                  onClick={
                    canEdit
                      ? (e) => {
                          e.preventDefault();
                          if (clickTimer.current) clearTimeout(clickTimer.current);
                          clickTimer.current = setTimeout(() => {
                            clickTimer.current = null;
                            goTo(loc.id);
                          }, 250);
                        }
                      : () => onSelect?.()
                  }
                  onDoubleClick={
                    canEdit
                      ? (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (clickTimer.current) {
                            clearTimeout(clickTimer.current);
                            clickTimer.current = null;
                          }
                          if (busy) return;
                          void run(loc.id, () => renameLabel(loc));
                        }
                      : undefined
                  }
                >
                  <div className="folder-title-row">
                    <span className="folder-label">{loc.label}</span>
                    <span className="folder-count muted">{loc.fileCount}</span>
                  </div>
                  <div className="folder-path" title={loc.path}>
                    {loc.path}
                  </div>
                  {bits.length ? <div className="folder-status muted">{bits.join(" · ")}</div> : null}
                </Link>

                <div className="folder-side">
                  {isPhoneBackupLocation(loc) ? (
                    <Link
                      className="folder-phone"
                      to={`/browse/locations/${loc.id}/phone`}
                      onClick={() => onSelect?.()}
                    >
                      Phone
                    </Link>
                  ) : null}
                  {canEdit ? (
                    <div className="folder-menu-wrap" ref={open ? menuRef : undefined}>
                      <button
                        type="button"
                        className="btn ghost folder-menu-btn"
                        aria-label={`Actions for ${loc.label}`}
                        aria-expanded={open}
                        aria-haspopup="menu"
                        disabled={busy}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setMenuId(open ? null : loc.id);
                        }}
                      >
                        ⋯
                      </button>
                      {open ? (
                        <div className="folder-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busy}
                            onClick={() => void run(loc.id, () => renameLabel(loc))}
                          >
                            {messages.renameLabel}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busy}
                            onClick={() =>
                              void run(loc.id, async () => {
                                await clientApi.rescan(loc.id);
                                await onChanged();
                              })
                            }
                          >
                            {messages.rescan}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busy}
                            onClick={() =>
                              void run(loc.id, async () => {
                                const r = await clientApi.analyze({
                                  locationId: loc.id,
                                  steps: {
                                    faces: true,
                                    embeddings: true,
                                    tags: true,
                                    // Writes only when a vision provider is configured.
                                    captions: true,
                                  },
                                });
                                window.alert(`Analyze started: ${r.task.id}`);
                              })
                            }
                          >
                            {messages.analyzeLocation}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busy}
                            onClick={() => void run(loc.id, () => changePath(loc))}
                          >
                            {messages.changePath}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            disabled={busy}
                            onClick={() => void run(loc.id, () => remove(loc, "detach"))}
                          >
                            {messages.detach}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="danger"
                            disabled={busy || !!loc.sharedCatalog}
                            title={loc.sharedCatalog ? messages.purgeBlocked : messages.removeEverything}
                            onClick={() => void run(loc.id, () => remove(loc, "purge"))}
                          >
                            {messages.removeEverything}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {err ? <p className="folder-error">{err}</p> : null}
    </section>
  );
}
