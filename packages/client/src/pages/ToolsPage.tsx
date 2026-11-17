import { useEffect, useState } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router-dom";
import type { LocationSummary } from "@mediamaster/shared/browser";
import { EnhanceSwapPanel } from "../components/EnhanceSwapPanel";
import { isPhoneBackupLocation } from "../components/FolderList";
import { useAssistant } from "../assistantSession";
import { useApp } from "../state";
import { clientApi } from "../api";

const TOOLS = [
  { id: "enhance", label: "Enhance" },
  { id: "face-swap", label: "Face swap" },
  { id: "unlock", label: "Unlock" },
  { id: "repair", label: "Repair" },
  { id: "straighten", label: "Straighten" },
  { id: "send", label: "Send / copy" },
  { id: "empty", label: "Empty folders" },
  { id: "analyze", label: "Analyze" },
  { id: "duplicates", label: "Duplicates" },
  { id: "organize", label: "Organize" },
  { id: "export", label: "Export" },
] as const;

type ToolId = (typeof TOOLS)[number]["id"];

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
  if (!loc || !isPhoneBackupLocation(loc)) {
    return (
      <section className="panel">
        <h2 className="section-title">Unlock backup</h2>
        <p className="helper-text">Select a phone backup location to unlock.</p>
      </section>
    );
  }
  return (
    <section className="panel">
      <h2 className="section-title">Unlock backup</h2>
      <p className="helper-text">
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
      <label className="inline">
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
                else onMessage(r.task ? `Unlocked â€” scan ${r.task.id}` : "Unlocked");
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
        <Link className="btn" to={`/browse/locations/${locationId}/phone`}>
          Phone browser
        </Link>
      </div>
    </section>
  );
}

export function ToolsPage() {
  const { locations } = useApp();
  const { selectedIds } = useAssistant();
  const params = useParams();
  const navigate = useNavigate();
  const toolRaw = params.tool || "duplicates";
  const tool: ToolId = TOOLS.some((t) => t.id === toolRaw) ? (toolRaw as ToolId) : "duplicates";
  const selectedPrimaryId = selectedIds[0] || "";

  const [locationId, setLocationId] = useState("");
  useEffect(() => {
    if (!locationId && locations[0]?.id) setLocationId(locations[0].id);
  }, [locations, locationId]);
  useEffect(() => {
    if (toolRaw !== tool) navigate(`/tools/${tool}`, { replace: true });
  }, [toolRaw, tool, navigate]);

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
  const [analyzeCaptions, setAnalyzeCaptions] = useState(false);
  const [analyzeNsfw, setAnalyzeNsfw] = useState(true);
  const [analyzeTags, setAnalyzeTags] = useState(true);
  const [analyzeFaces, setAnalyzeFaces] = useState(true);
  const loc = locationId || locations[0]?.id || "";
  const visibleDupes = dupGroups.filter((g) => dupTab === "all" || g.kind === dupTab);

  return (
    <div>
      <div className="page-header">
        <div className="page-header-main">
          <h1 className="page-title">Tools</h1>
          <p className="page-sub">Enhance, face-swap, repair, organize, and maintain library locations.</p>
        </div>
        <div className="page-header-actions">
          <select aria-label="Location" value={loc} onChange={(e) => setLocationId(e.target.value)}>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      {msg ? <p style={{ color: "var(--ok)" }}>{msg}</p> : null}

      <div className="sectioned-layout">
        <nav className="sectioned-nav" aria-label="Tools">
          {TOOLS.map((t) => (
            <NavLink
              key={t.id}
              to={`/tools/${t.id}`}
              className={({ isActive }) => (isActive ? "active" : undefined)}
            >
              {t.label}
            </NavLink>
          ))}
        </nav>
        <select
          className="sectioned-nav-mobile"
          aria-label="Tool"
          value={tool}
          onChange={(e) => navigate(`/tools/${e.target.value}`)}
        >
          {TOOLS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>

        <div className="sectioned-content">
          {tool === "enhance" ? (
            <section className="panel">
              <h2 className="section-title">Enhance photo</h2>
              <p className="helper-text">
                Edit a library photo with Qwen. Optional second and third photos each have an
                instruction for what to apply (rug, clothing, and so on).
              </p>
              <EnhanceSwapPanel initialTab="enhance" initialPrimaryId={selectedPrimaryId} />
            </section>
          ) : null}

          {tool === "face-swap" ? (
            <section className="panel">
              <h2 className="section-title">Face swap</h2>
              <p className="helper-text">
                Replace a face on a still or every frame of a library video. Provide a target file id
                and a face reference photo id.
              </p>
              <EnhanceSwapPanel initialTab="swap" initialPrimaryId={selectedPrimaryId} />
            </section>
          ) : null}

          {tool === "unlock" ? (
            <UnlockBackupPanel
              locationId={loc}
              locations={locations}
              onMessage={setMsg}
              onError={setErr}
            />
          ) : null}

          {tool === "repair" ? (
            <section className="panel">
              <h2 className="section-title">Repair scan</h2>
              <p className="helper-text">Re-encode photos in place (.bak first). Runs as a catalogue task.</p>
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
          ) : null}

          {tool === "straighten" ? (
            <section className="panel">
              <h2 className="section-title">Straighten job</h2>
              <label>Degrees</label>
              <input
                type="number"
                value={straightenDeg}
                onChange={(e) => setStraightenDeg(Number(e.target.value))}
              />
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
          ) : null}

          {tool === "send" ? (
            <section className="panel">
              <h2 className="section-title">Send / copy selection</h2>
              <label>Destination folder (relative)</label>
              <input value={sendDest} onChange={(e) => setSendDest(e.target.value)} />
              <label>Mode</label>
              <select value={sendMode} onChange={(e) => setSendMode(e.target.value as typeof sendMode)}>
                <option value="copy">Copy</option>
                <option value="move">Move</option>
              </select>
              <label>File IDs (comma-separated)</label>
              <input value={sendFileIds} onChange={(e) => setSendFileIds(e.target.value)} />
              <p className="helper-text">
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
          ) : null}

          {tool === "empty" ? (
            <section className="panel">
              <h2 className="section-title">Empty folders</h2>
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
                <pre style={{ fontSize: "0.75rem", maxHeight: 120, overflow: "auto" }}>
                  {emptyFolders.join("\n")}
                </pre>
              ) : null}
            </section>
          ) : null}

          {tool === "analyze" ? (
            <section className="panel">
              <h2 className="section-title">Analyze location</h2>
              <p className="helper-text">
                Run face detection, embeddings, scene tags, and optional captions/NSFW for the
                selected folder only — not the whole library.
              </p>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={analyzeFaces}
                  onChange={(e) => setAnalyzeFaces(e.target.checked)}
                />{" "}
                Faces &amp; embeddings
              </label>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={analyzeTags}
                  onChange={(e) => setAnalyzeTags(e.target.checked)}
                />{" "}
                Scene tags
              </label>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={analyzeCaptions}
                  onChange={(e) => setAnalyzeCaptions(e.target.checked)}
                />{" "}
                Captions
              </label>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={analyzeNsfw}
                  onChange={(e) => setAnalyzeNsfw(e.target.checked)}
                />{" "}
                NSFW detection
              </label>
              <button
                type="button"
                className="btn primary"
                disabled={!loc || (!analyzeFaces && !analyzeTags && !analyzeCaptions && !analyzeNsfw)}
                onClick={() =>
                  void clientApi
                    .analyze({
                      locationId: loc,
                      steps: {
                        faces: analyzeFaces,
                        embeddings: analyzeFaces,
                        tags: analyzeTags,
                        captions: analyzeCaptions,
                      },
                      nsfw: analyzeNsfw,
                    })
                    .then((r) => setMsg(`Analyze started for selected location: ${r.task.id}`))
                    .catch((e: Error) => setErr(e.message))
                }
              >
                Analyze selected location
              </button>
            </section>
          ) : null}

          {tool === "duplicates" ? (
            <section className="panel">
              <h2 className="section-title">Duplicates</h2>
              <label className="inline">
                <input type="checkbox" checked={similar} onChange={(e) => setSimilar(e.target.checked)} /> Include
                visual similarity
              </label>
              <label>Hamming threshold (similar)</label>
              <input
                type="number"
                min={1}
                max={32}
                value={hamming}
                onChange={(e) => setHamming(Number(e.target.value))}
              />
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
              <div className="segmented" style={{ marginTop: "0.75rem" }}>
                {(["all", "exact", "similar"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    className={dupTab === t ? "active" : undefined}
                    onClick={() => setDupTab(t)}
                  >
                    {t}
                  </button>
                ))}
              </div>
              <ul>
                {visibleDupes.map((g) => (
                  <li key={g.id}>
                    {g.kind}: {g.fileIds.length} files Â· keeper {g.keeperId?.slice(0, 8)}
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
          ) : null}

          {tool === "organize" ? (
            <section className="panel">
              <h2 className="section-title">Organize (by mtime folders)</h2>
              <label>Pattern</label>
              <select value={organizeMode} onChange={(e) => setOrganizeMode(e.target.value)}>
                <option value="year">Year</option>
                <option value="year-month">Year-month</option>
                <option value="year-month-day">Year-month-day</option>
                <option value="type">Type (extension)</option>
              </select>
              <div className="toolbar">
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
              </div>
              {plan ? (
                <pre style={{ fontSize: "0.75rem", maxHeight: 200, overflow: "auto" }}>
                  {plan.items
                    .slice(0, 40)
                    .map((i) => `${i.fromRelative} â†’ ${i.toRelative}`)
                    .join("\n")}
                  {plan.items.length > 40 ? `\nâ€¦ +${plan.items.length - 40} more` : ""}
                </pre>
              ) : null}
            </section>
          ) : null}

          {tool === "export" ? (
            <section className="panel">
              <h2 className="section-title">Library export</h2>
              <button
                type="button"
                className="btn primary"
                disabled={!loc}
                onClick={() =>
                  void clientApi
                    .exportLibrary(loc)
                    .then((r) =>
                      setMsg(`Exported ${r.fileCount} files (${r.deduped} deduped) → ${r.outDir}`),
                    )
                    .catch((e: Error) => setErr(e.message))
                }
              >
                Export library (index.html + media)
              </button>
              {(() => {
                const unlockedBackups = locations.filter(
                  (l) => l.kind === "backup" && !l.locked && !l.offline,
                );
                return (
                  <div style={{ marginTop: "1rem" }}>
                    <h3 className="section-title">Merge backups</h3>
                    <p className="helper-text">
                      Copy-only unified export from two or more unlocked backups. Originals stay in
                      the backup trees.
                    </p>
                    <button
                      type="button"
                      className="btn"
                      disabled={unlockedBackups.length < 2}
                      onClick={() => {
                        if (
                          !confirm(
                            `Merge ${unlockedBackups.length} unlocked backups into one offline package? Originals are not moved.`,
                          )
                        ) {
                          return;
                        }
                        void clientApi
                          .mergeBackupExport(unlockedBackups.map((l) => l.id))
                          .then((r) =>
                            setMsg(
                              `Merged ${r.locationCount} backups → ${r.fileCount} files (${r.deduped} deduped) at ${r.outDir}`,
                            ),
                          )
                          .catch((e: Error) => setErr(e.message));
                      }}
                    >
                      Merge {unlockedBackups.length} unlocked backup
                      {unlockedBackups.length === 1 ? "" : "s"}
                    </button>
                  </div>
                );
              })()}
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
