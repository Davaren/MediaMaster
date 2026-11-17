import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAssistant } from "../assistantSession";
import { clientApi } from "../api";

type Candidate = {
  strategyId: string;
  fidelity: string;
  keptPixelRatio: number;
  width: number;
  height: number;
  fileName: string;
  previewFileName: string;
  label: string;
};

type FileResult = {
  fileId: string;
  status: string;
  probe: {
    healthy: boolean;
    width: number;
    height: number;
    fillRatio: number;
    goodHeight: number;
    goodWidth: number;
  };
  candidates: Candidate[];
  errors: string[];
};

type Manifest = {
  jobId: string;
  recovered: number;
  failed: number;
  skipped: number;
  total: number;
  files: FileResult[];
};

type Step = "scope" | "recover" | "review" | "done";

function fidelityLabel(f: string): string {
  switch (f) {
    case "original":
      return "original pixels";
    case "partial":
      return "partial crop / salvage";
    case "interpolated":
      return "interpolated";
    case "generative":
      return "generative fill";
    case "preview":
      return "embedded / library preview";
    default:
      return f;
  }
}

export function RepairWizardPanel({
  locationId,
  onMessage,
  onError,
}: {
  locationId: string;
  onMessage: (m: string) => void;
  onError: (m: string) => void;
}) {
  const { selectedIds } = useAssistant();
  const [step, setStep] = useState<Step>("scope");
  const [scope, setScope] = useState<"selected" | "location">("selected");
  const [attemptAll, setAttemptAll] = useState(false);
  const [aiFillGreen, setAiFillGreen] = useState(true);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [fileIndex, setFileIndex] = useState(0);
  const [candIndex, setCandIndex] = useState(0);
  const [selections, setSelections] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem("wizard:repair");
      if (!raw) return;
      sessionStorage.removeItem("wizard:repair");
      const parsed = JSON.parse(raw) as { jobId?: string; locationId?: string };
      if (parsed.jobId && (!parsed.locationId || parsed.locationId === locationId)) {
        setJobId(parsed.jobId);
        setTaskId(parsed.jobId);
        setStep("review");
      }
    } catch {
      /* ignore */
    }
  }, [locationId]);

  useEffect(() => {
    if (step !== "review" || !jobId || !locationId) return;
    let cancelled = false;
    void clientApi
      .repairManifest(jobId, locationId)
      .then((r) => {
        if (cancelled) return;
        setManifest(r.manifest);
        const next: Record<string, string> = {};
        for (const f of r.manifest.files) {
          if (f.candidates[0]) next[f.fileId] = f.candidates[0].strategyId;
        }
        setSelections(next);
        setFileIndex(0);
        setCandIndex(0);
      })
      .catch((e: Error) => onError(e.message));
    return () => {
      cancelled = true;
    };
  }, [step, jobId, locationId, onError]);

  const reviewFiles = useMemo(
    () => (manifest?.files ?? []).filter((f) => f.candidates.length > 0),
    [manifest],
  );
  const currentFile = reviewFiles[fileIndex];
  const currentCand = currentFile?.candidates[candIndex];

  const pollUntilDone = useCallback(
    async (id: string) => {
      for (let i = 0; i < 600; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const tasks = await clientApi.tasks().catch(() => ({ tasks: [] as Array<{ id: string; state: string; message?: string }> }));
        const t = tasks.tasks?.find((x) => x.id === id);
        if (!t) continue;
        if (t.state === "done" || t.state === "cancelled" || t.state === "error") {
          try {
            const msg = t.message ? (JSON.parse(t.message) as { jobId?: string }) : {};
            return msg.jobId || id;
          } catch {
            return id;
          }
        }
      }
      throw new Error("Timed out waiting for recovery job");
    },
    [],
  );

  async function startRecover() {
    if (!locationId) return;
    if (scope === "selected" && !selectedIds.length) {
      onError("Select photos in Browse first, or choose Entire location.");
      return;
    }
    setBusy(true);
    setErrCleared();
    try {
      const r = await clientApi.repairRecover({
        locationId,
        fileIds: scope === "selected" ? selectedIds : undefined,
        scopeMode: attemptAll ? "all" : "unhealthy",
        aiFillGreen: scope === "selected" ? aiFillGreen : aiFillGreen,
      });
      setTaskId(r.task.id);
      setStep("recover");
      onMessage(`Recovery started: ${r.task.id}`);
      const finishedJobId = await pollUntilDone(r.task.id);
      setJobId(finishedJobId);
      setStep("review");
      onMessage(`Recovery finished — review candidates`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
      setStep("scope");
    } finally {
      setBusy(false);
    }
  }

  function setErrCleared() {
    /* parent clears via onError only when needed */
  }

  function pickCandidate(fileId: string, strategyId: string) {
    setSelections((s) => ({ ...s, [fileId]: strategyId }));
  }

  async function applySelected() {
    if (!jobId || !locationId) return;
    const sels = Object.entries(selections)
      .filter(([, strategyId]) => strategyId)
      .map(([fileId, strategyId]) => ({ fileId, strategyId }));
    if (!sels.length) {
      onError("Select at least one candidate to apply.");
      return;
    }
    if (!confirm(`Apply ${sels.length} repair candidate(s)? Originals get a .bak first.`)) return;
    setBusy(true);
    try {
      const r = await clientApi.repairApply({ locationId, jobId, selections: sels });
      onMessage(`Apply started: ${r.task.id}`);
      await pollUntilDone(r.task.id);
      setStep("done");
      onMessage(`Applied ${sels.length} repair(s)`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2 className="section-title">Repair / recovery wizard</h2>
      <p className="helper-text">
        Multi-pass recovery writes reviewable candidates first. Apply overwrites the original after a{" "}
        <code>.bak</code> copy. Prefer original-pixel salvage over generative fill when possible.
      </p>

      <div className="segmented" role="tablist" aria-label="Wizard step" style={{ marginBottom: 12 }}>
        <button type="button" className={step === "scope" ? "active" : undefined} disabled>
          1. Scope
        </button>
        <button type="button" className={step === "recover" ? "active" : undefined} disabled>
          2. Recover
        </button>
        <button type="button" className={step === "review" || step === "done" ? "active" : undefined} disabled>
          3. Review
        </button>
      </div>

      {step === "scope" ? (
        <div>
          <fieldset style={{ border: "none", padding: 0, margin: "0 0 12px" }}>
            <legend className="helper-text">Scope</legend>
            <label className="inline">
              <input
                type="radio"
                name="repair-scope"
                checked={scope === "selected"}
                onChange={() => setScope("selected")}
              />
              Selected ({selectedIds.length})
            </label>
            <label className="inline" style={{ marginLeft: 12 }}>
              <input
                type="radio"
                name="repair-scope"
                checked={scope === "location"}
                onChange={() => {
                  setScope("location");
                  setAiFillGreen(false);
                }}
              />
              Entire location
            </label>
          </fieldset>
          <label className="inline">
            <input
              type="checkbox"
              checked={attemptAll}
              onChange={(e) => setAttemptAll(e.target.checked)}
            />
            Attempt all eligible photos (not only unhealthy)
          </label>
          <br />
          <label className="inline">
            <input
              type="checkbox"
              checked={aiFillGreen}
              onChange={(e) => setAiFillGreen(e.target.checked)}
            />
            AI-fill green / missing region
          </label>
          <div className="toolbar" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn primary"
              disabled={!locationId || busy || (scope === "selected" && !selectedIds.length)}
              onClick={() => void startRecover()}
            >
              Start recovery
            </button>
            {selectedIds.length ? (
              <span className="helper-text">{selectedIds.length} selected from Browse</span>
            ) : (
              <span className="helper-text">
                Select photos in <Link to="/browse">Browse</Link> or use Entire location
              </span>
            )}
          </div>
        </div>
      ) : null}

      {step === "recover" ? (
        <div>
          <p className="helper-text">
            Running recovery{taskId ? ` (${taskId})` : ""}…
          </p>
          <Link className="btn" to="/tasks">
            Open Tasks
          </Link>
        </div>
      ) : null}

      {step === "review" && manifest ? (
        <div>
          <p className="helper-text">
            Recovered {manifest.recovered} · skipped {manifest.skipped} · failed {manifest.failed} · total{" "}
            {manifest.total}
          </p>
          {!reviewFiles.length ? (
            <p className="helper-text">No candidates to review.</p>
          ) : (
            <>
              <div className="toolbar">
                <button
                  type="button"
                  className="btn"
                  disabled={fileIndex <= 0}
                  onClick={() => {
                    setFileIndex((i) => Math.max(0, i - 1));
                    setCandIndex(0);
                  }}
                >
                  Prev file
                </button>
                <span className="helper-text">
                  File {fileIndex + 1} / {reviewFiles.length}
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={fileIndex >= reviewFiles.length - 1}
                  onClick={() => {
                    setFileIndex((i) => Math.min(reviewFiles.length - 1, i + 1));
                    setCandIndex(0);
                  }}
                >
                  Next file
                </button>
              </div>
              {currentFile ? (
                <div style={{ marginTop: 12 }}>
                  <p className="helper-text">
                    {currentFile.fileId.slice(0, 8)}… · probe fill{" "}
                    {(currentFile.probe.fillRatio * 100).toFixed(0)}% · good≈
                    {currentFile.probe.goodWidth}×{currentFile.probe.goodHeight}
                  </p>
                  <div className="toolbar">
                    <button
                      type="button"
                      className="btn"
                      disabled={candIndex <= 0}
                      onClick={() => setCandIndex((i) => Math.max(0, i - 1))}
                    >
                      Prev candidate
                    </button>
                    <span className="helper-text">
                      Candidate {candIndex + 1} / {currentFile.candidates.length}
                    </span>
                    <button
                      type="button"
                      className="btn"
                      disabled={candIndex >= currentFile.candidates.length - 1}
                      onClick={() =>
                        setCandIndex((i) => Math.min(currentFile.candidates.length - 1, i + 1))
                      }
                    >
                      Next candidate
                    </button>
                  </div>
                  {currentCand && jobId ? (
                    <div style={{ marginTop: 8 }}>
                      <img
                        alt={currentCand.label}
                        src={clientApi.repairCandidateUrl(currentFile.fileId, {
                          locationId,
                          jobId,
                          strategy: currentCand.strategyId,
                          preview: true,
                        })}
                        style={{
                          maxWidth: "100%",
                          maxHeight: 280,
                          background: "#111",
                          borderRadius: 8,
                        }}
                      />
                      <p className="helper-text">
                        <strong>{currentCand.label}</strong> · {fidelityLabel(currentCand.fidelity)} ·{" "}
                        {currentCand.width}×{currentCand.height} · kept{" "}
                        {(currentCand.keptPixelRatio * 100).toFixed(0)}%
                      </p>
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => pickCandidate(currentFile.fileId, currentCand.strategyId)}
                      >
                        {selections[currentFile.fileId] === currentCand.strategyId
                          ? "Selected for apply"
                          : "Use this candidate"}
                      </button>
                    </div>
                  ) : null}
                  <ul className="helper-text" style={{ marginTop: 8 }}>
                    {currentFile.candidates.map((c, i) => (
                      <li key={c.strategyId}>
                        <button
                          type="button"
                          className="btn"
                          style={{
                            fontWeight:
                              selections[currentFile.fileId] === c.strategyId ? 700 : 400,
                          }}
                          onClick={() => {
                            setCandIndex(i);
                            pickCandidate(currentFile.fileId, c.strategyId);
                          }}
                        >
                          {c.strategyId} ({c.fidelity})
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="toolbar" style={{ marginTop: 16 }}>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => void applySelected()}
                >
                  Apply selected candidates
                </button>
                <button type="button" className="btn" onClick={() => setStep("scope")}>
                  Start over
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      {step === "done" ? (
        <div>
          <p className="helper-text">Repairs applied. Thumbnails will refresh on next enrich.</p>
          <button type="button" className="btn" onClick={() => setStep("scope")}>
            Run another recovery
          </button>
        </div>
      ) : null}
    </section>
  );
}
