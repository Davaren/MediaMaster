import { useEffect, useState } from "react";
import type { LocationSummary } from "@mediamaster/shared/browser";
import { useApp } from "../state";
import { clientApi } from "../api";

function UnlockBackupPanel({
  locationId,
  locations,
  onMessage,
  onError,
}: {
  locationId: string;
  locations: LocationSummary[];
  onMessage: (m: string) => void;
  onError: (m: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const loc = locations.find((l) => l.id === locationId);
  if (!loc || loc.kind !== "backup") return null;
  return (
    <section className="panel" style={{ marginBottom: "1rem" }}>
      <h2 style={{ fontSize: "1rem" }}>Unlock backup</h2>
      <p style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
        {loc.locked
          ? "This backup is locked. Enter the password to decrypt and index media."
          : "Backup is unlocked. You can re-enter a password if extract needs it."}
      </p>
      <label>Password</label>
      <input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="off"
      />
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Remember password (encrypted on this computer)
      </label>
      <div className="toolbar">
        <button
          type="button"
          className="btn primary"
          disabled={!password.trim()}
          onClick={() =>
            void clientApi
              .unlockBackup(locationId, password, remember)
              .then((r) => {
                if (!r.ok) onError("Password did not unlock this backup");
                else onMessage(r.task ? `Unlocked — scan ${r.task.id}` : "Unlocked");
                setPassword("");
              })
              .catch((e: Error) => onError(e.message))
          }
        >
          Unlock
        </button>
        <button
          type="button"
          className="btn"
          onClick={() =>
            void clientApi
              .bruteUnlock(locationId, false)
              .then((r) => onMessage(`Brute-force started: ${r.task.id}`))
              .catch((e: Error) => onError(e.message))
          }
        >
          Brute-force unlock
        </button>
      </div>
    </section>
  );
}

export function ToolsPage() {
  const { locations } = useApp();
  const [locationId, setLocationId] = useState("");
  useEffect(() => {
    if (!locationId && locations[0]?.id) setLocationId(locations[0].id);
  }, [locations, locationId]);
  const [dupGroups, setDupGroups] = useState<
    Array<{ id: string; kind: string; fileIds: string[]; keeperId: string | null }>
  >([]);
  const [similar, setSimilar] = useState(true);
  const [hamming, setHamming] = useState(8);
  const [keepMode, setKeepMode] = useState<"largest" | "oldest" | "newest">("largest");
  const [dupTab, setDupTab] = useState<"all" | "exact" | "similar">("all");
  const [organizeMode, setOrganizeMode] = useState("year-month");
  const [plan, setPlan] = useState<{ items: Array<{ fromRelative: string; toRelative: string }> } | null>(null);
  const [sendDest, setSendDest] = useState("Sent");
  const [sendMode, setSendMode] = useState<"copy" | "move">("copy");
  const [sendFileIds, setSendFileIds] = useState("");
  const [sendPlan, setSendPlan] = useState<unknown>(null);
  const [emptyFolders, setEmptyFolders] = useState<string[]>([]);
  const [straightenDeg, setStraightenDeg] = useState(0);
  const [straightenIds, setStraightenIds] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const loc = locationId || locations[0]?.id || "";
  const visibleDupes = dupGroups.filter((g) => dupTab === "all" || g.kind === dupTab);

  return (
    <div>
      <h1 style={{ fontSize: "1.25rem" }}>Tools</h1>
      <div className="toolbar">
        <select aria-label="Location" value={loc} onChange={(e) => setLocationId(e.target.value)}>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </div>
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      {msg ? <p style={{ color: "var(--ok)" }}>{msg}</p> : null}

      <UnlockBackupPanel
        locationId={loc}
        locations={locations}
        onMessage={setMsg}
        onError={setErr}
      />

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1rem" }}>Repair scan</h2>
        <p style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
          Re-encode photos in place (.bak first). Runs as a catalogue task.
        </p>
        <button
          type="button"
          className="btn primary"
          disabled={!loc}
          onClick={() =>
            void clientApi
              .repairScan(loc)
              .then((r) => setMsg(`Repair scan started: ${r.task.id}`))
              .catch((e: Error) => setErr(e.message))
          }
        >
          Start repair scan
        </button>
      </section>

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1rem" }}>Straighten job</h2>
        <label>Degrees</label>
        <input type="number" value={straightenDeg} onChange={(e) => setStraightenDeg(Number(e.target.value))} />
        <label>File IDs (comma-separated)</label>
        <input
          value={straightenIds}
          onChange={(e) => setStraightenIds(e.target.value)}
          placeholder="uuid,uuid"
        />
        <button
          type="button"
          className="btn primary"
          disabled={!loc || !straightenIds.trim()}
          onClick={() => {
            const fileIds = straightenIds
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            void clientApi
              .straightenJob({ locationId: loc, degrees: straightenDeg, fileIds })
              .then((r) => setMsg(`Straighten job: ${r.task.id}`))
              .catch((e: Error) => setErr(e.message));
          }}
        >
          Run straighten job
        </button>
      </section>

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1rem" }}>Send / copy selection</h2>
        <label>Destination folder (relative)</label>
        <input value={sendDest} onChange={(e) => setSendDest(e.target.value)} />
        <label>Mode</label>
        <select value={sendMode} onChange={(e) => setSendMode(e.target.value as typeof sendMode)}>
          <option value="copy">Copy</option>
          <option value="move">Move</option>
        </select>
        <label>File IDs (comma-separated)</label>
        <input value={sendFileIds} onChange={(e) => setSendFileIds(e.target.value)} />
        <p style={{ fontSize: "0.8rem", color: "var(--muted)" }}>
          Copies from backups are always copy-only; name collisions get (2) suffix.
        </p>
        <div className="toolbar">
          <button
            type="button"
            className="btn"
            disabled={!loc || !sendFileIds.trim()}
            onClick={() => {
              const fileIds = sendFileIds
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              void clientApi
                .sendCopyPlan({ locationId: loc, fileIds, destRelative: sendDest, mode: sendMode })
                .then((r) => {
                  setSendPlan(r.plan);
                  setMsg(`Send/copy plan: ${r.plan.items.length} item(s)`);
                })
                .catch((e: Error) => setErr(e.message));
            }}
          >
            Preview plan
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!sendPlan}
            onClick={() =>
              void clientApi
                .sendCopyApply(loc, sendPlan!)
                .then((r) => setMsg(`Copied ${r.copied}, moved ${r.moved}`))
                .catch((e: Error) => setErr(e.message))
            }
          >
            Apply
          </button>
        </div>
      </section>

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1rem" }}>Empty folders</h2>
        <div className="toolbar">
          <button
            type="button"
            className="btn"
            disabled={!loc}
            onClick={() =>
              void clientApi
                .listEmptyFolders(loc)
                .then((r) => {
                  setEmptyFolders(r.folders);
                  setMsg(`${r.folders.length} empty folder(s)`);
                })
                .catch((e: Error) => setErr(e.message))
            }
          >
            List empty
          </button>
          <button
            type="button"
            className="btn danger"
            disabled={!loc || !emptyFolders.length}
            onClick={() => {
              if (!confirm(`Remove ${emptyFolders.length} empty folder(s)?`)) return;
              void clientApi
                .removeEmptyFolders(loc, emptyFolders)
                .then((r) => {
                  setMsg(`Removed ${r.removed}`);
                  setEmptyFolders([]);
                })
                .catch((e: Error) => setErr(e.message));
            }}
          >
            Remove listed empty
          </button>
        </div>
        {emptyFolders.length ? (
          <pre style={{ fontSize: "0.75rem", maxHeight: 120, overflow: "auto" }}>{emptyFolders.join("\n")}</pre>
        ) : null}
      </section>

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1rem" }}>Duplicates</h2>
        <label>
          <input type="checkbox" checked={similar} onChange={(e) => setSimilar(e.target.checked)} /> Include visual
          similarity
        </label>
        <label>Hamming threshold (similar)</label>
        <input type="number" min={1} max={32} value={hamming} onChange={(e) => setHamming(Number(e.target.value))} />
        <label>Keep</label>
        <select value={keepMode} onChange={(e) => setKeepMode(e.target.value as typeof keepMode)}>
          <option value="largest">Largest</option>
          <option value="oldest">Oldest</option>
          <option value="newest">Newest</option>
        </select>
        <button
          type="button"
          className="btn primary"
          disabled={!loc}
          onClick={() =>
            void clientApi
              .scanDuplicatesFull({ locationId: loc, similar, threshold: hamming, keepMode })
              .then((r) => {
                setDupGroups(r.groups);
                setMsg(`${r.groups.length} duplicate group(s)`);
              })
              .catch((e: Error) => setErr(e.message))
          }
        >
          Scan duplicates
        </button>
        <div className="toolbar">
          {(["all", "exact", "similar"] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={`btn ${dupTab === t ? "primary" : ""}`}
              onClick={() => setDupTab(t)}
            >
              {t}
            </button>
          ))}
        </div>
        <ul>
          {visibleDupes.map((g) => (
            <li key={g.id}>
              {g.kind}: {g.fileIds.length} files · keeper {g.keeperId?.slice(0, 8)}
              <button
                type="button"
                className="btn danger"
                style={{ marginLeft: 8 }}
                onClick={() => {
                  if (!confirm("Move non-keepers to Recently deleted?")) return;
                  const trashIds = g.fileIds.filter((id) => id !== g.keeperId);
                  void clientApi.trash(trashIds).then(() => setMsg(`Trashed ${trashIds.length}`));
                }}
              >
                Trash extras
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1rem" }}>Organize (by mtime folders)</h2>
        <label>Pattern</label>
        <select value={organizeMode} onChange={(e) => setOrganizeMode(e.target.value)}>
          <option value="year">Year</option>
          <option value="year-month">Year-month</option>
          <option value="year-month-day">Year-month-day</option>
          <option value="type">Type (extension)</option>
        </select>
        <button
          type="button"
          className="btn"
          disabled={!loc}
          onClick={() =>
            void clientApi
              .organizePlan(loc, organizeMode)
              .then((r) => {
                setPlan(r.plan);
                setMsg(`Plan: ${r.plan.items.length} moves`);
                sessionStorage.setItem("wizard:organize", JSON.stringify(r.plan));
              })
              .catch((e: Error) => setErr(e.message))
          }
        >
          Preview plan
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!loc || !plan}
          onClick={() => {
            if (!confirm("Apply organize plan? Shared files will move.")) return;
            void clientApi
              .organizeApply(loc, plan!)
              .then((r) => setMsg(`Moved ${r.moved}; errors ${r.errors.length}`))
              .catch((e: Error) => setErr(e.message));
          }}
        >
          Apply plan
        </button>
        {plan ? (
          <pre style={{ fontSize: "0.75rem", maxHeight: 200, overflow: "auto" }}>
            {plan.items
              .slice(0, 40)
              .map((i) => `${i.fromRelative} → ${i.toRelative}`)
              .join("\n")}
            {plan.items.length > 40 ? `\n… +${plan.items.length - 40} more` : ""}
          </pre>
        ) : null}
      </section>

      <section className="panel">
        <h2 style={{ fontSize: "1rem" }}>Library export</h2>
        <button
          type="button"
          className="btn primary"
          disabled={!loc}
          onClick={() =>
            void clientApi
              .exportLibrary(loc)
              .then((r) => setMsg(`Exported ${r.fileCount} files (${r.deduped} deduped) → ${r.outDir}`))
              .catch((e: Error) => setErr(e.message))
          }
        >
          Export library (index.html + media)
        </button>
      </section>
    </div>
  );
}