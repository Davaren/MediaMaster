import { useState } from "react";
import { Link } from "react-router-dom";
import type { LocationSummary } from "@mediamaster/shared/browser";
import { en } from "@mediamaster/shared/browser";
import { clientApi } from "../api";

type RemoveMode = "detach" | "purge";

export function FolderList({
  locations,
  messages,
  canEdit,
  onChanged,
}: {
  locations: LocationSummary[];
  messages: typeof en;
  canEdit: boolean;
  onChanged: (removedId?: string) => Promise<void>;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function run(id: string, action: () => Promise<void>) {
    setBusyId(id);
    setErr(null);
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

  if (!locations.length) return null;

  return (
    <section className="folder-list" aria-label={messages.folders}>
      <h2>{messages.folders}</h2>
      {locations.map((loc) => (
        <div className="folder-row" key={loc.id}>
          <div className="folder-meta">
            <Link to={`/browse/locations/${loc.id}`}>
              {loc.label} ({loc.fileCount})
              {loc.kind === "backup" ? " · backup" : ""}
              {loc.locked ? " · locked" : ""}
            </Link>
            {loc.kind === "backup" ? (
              <div>
                <Link to={`/browse/locations/${loc.id}/phone`}>Phone browser</Link>
              </div>
            ) : null}
            <div className="path">{loc.path}</div>
            {loc.offline ? <div className="note">{messages.offlineLocation}</div> : null}
            {loc.sharedCatalog ? (
              <div className="note">
                {messages.sharedCatalogWarning.replace("{count}", String(loc.otherMountCount))}
              </div>
            ) : null}
          </div>
          {canEdit ? (
            <div className="folder-actions">
              <button
                type="button"
                className="btn"
                disabled={busyId === loc.id}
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
                className="btn"
                disabled={busyId === loc.id}
                onClick={() => void run(loc.id, () => changePath(loc))}
              >
                {messages.changePath}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busyId === loc.id}
                onClick={() => void run(loc.id, () => remove(loc, "detach"))}
              >
                {messages.detach}
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={busyId === loc.id || loc.sharedCatalog}
                title={loc.sharedCatalog ? messages.purgeBlocked : messages.removeEverything}
                onClick={() => void run(loc.id, () => remove(loc, "purge"))}
              >
                {messages.removeEverything}
              </button>
            </div>
          ) : null}
        </div>
      ))}
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
    </section>
  );
}
