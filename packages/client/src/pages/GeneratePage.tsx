import { useEffect, useMemo, useState } from "react";
import { COMFY_WORKFLOW_PRESETS, type ComfyWorkflowPresetId } from "@mediamaster/shared/browser";
import { clientApi } from "../api";

const SIZES = ["512x512", "720x720", "1024x1024", "832x480"] as const;

function asPresetId(raw: unknown, modality: "image" | "video"): ComfyWorkflowPresetId {
  const id = typeof raw === "string" ? raw.trim() : "";
  const match = COMFY_WORKFLOW_PRESETS.find((p) => p.id === id && p.modality === modality);
  if (match) return match.id;
  return modality === "video" ? "minimax-h3" : "qwen-rapid-aio";
}

export function GeneratePage() {
  const [mode, setMode] = useState<"image" | "video">("image");
  const [prompt, setPrompt] = useState("");
  const [negative, setNegative] = useState("");
  const [size, setSize] = useState<(typeof SIZES)[number]>("1024x1024");
  const [seed, setSeed] = useState("");
  const [durationSeconds, setDurationSeconds] = useState(5);
  const [status, setStatus] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [refs, setRefs] = useState<string[]>([]);
  const [defaultImagePreset, setDefaultImagePreset] =
    useState<ComfyWorkflowPresetId>("qwen-rapid-aio");
  const [defaultVideoPreset, setDefaultVideoPreset] = useState<ComfyWorkflowPresetId>("minimax-h3");
  const presets = useMemo(
    () => COMFY_WORKFLOW_PRESETS.filter((p) => p.modality === mode),
    [mode],
  );
  const [workflowPreset, setWorkflowPreset] = useState<ComfyWorkflowPresetId>("qwen-rapid-aio");

  useEffect(() => {
    void clientApi.profileSettings().then((s) => {
      const image = asPresetId(s.comfyImageModel, "image");
      const video = asPresetId(s.comfyVideoModel, "video");
      setDefaultImagePreset(image);
      setDefaultVideoPreset(video);
      setWorkflowPreset(image);
    });
  }, []);

  function switchMode(next: "image" | "video") {
    setMode(next);
    setWorkflowPreset(next === "video" ? defaultVideoPreset : defaultImagePreset);
    if (next === "video" && size === "1024x1024") setSize("832x480");
  }

  async function run() {
    if (!prompt.trim()) return;
    if (mode === "image" && refs.length > 7) {
      setStatus("At most 7 reference photos are allowed");
      return;
    }
    setStatus("Starting…");
    setPreviewUrl(null);
    try {
      const r = await clientApi.generateMedia({
        mode,
        prompt: prompt.trim(),
        negativePrompt: negative.trim() || undefined,
        size,
        seed: seed ? Number(seed) : undefined,
        workflowPreset,
        durationSeconds: mode === "video" ? durationSeconds : undefined,
        referenceIds: refs.slice(0, mode === "image" ? 7 : 1),
      });
      setTaskId(r.task.id);
      setRecent((list) => [prompt.trim(), ...list.filter((p) => p !== prompt.trim())].slice(0, 12));
      setStatus(r.task.message || "Queued");
      const poll = window.setInterval(() => {
        void clientApi.tasks().then((t) => {
          const job = t.tasks.find((x) => x.id === r.task.id);
          if (!job) return;
          setStatus(`${job.state}${job.message ? `: ${job.message}` : ""}`);
          if (job.state === "done" || job.state === "error" || job.state === "cancelled") {
            window.clearInterval(poll);
            if (job.state === "done" && (job as { previewUrl?: string }).previewUrl) {
              setPreviewUrl((job as { previewUrl?: string }).previewUrl!);
            }
          }
        });
      }, 1000);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Generate failed");
    }
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-header-main">
          <h1 className="page-title">Generate</h1>
          <p className="page-sub">Create images and videos with your configured workflows.</p>
        </div>
        <div className="page-header-actions">
          <div className="segmented">
            <button
              type="button"
              className={mode === "image" ? "active" : undefined}
              onClick={() => switchMode("image")}
            >
              Image
            </button>
            <button
              type="button"
              className={mode === "video" ? "active" : undefined}
              onClick={() => switchMode("video")}
            >
              Video
            </button>
          </div>
        </div>
      </div>

      <div className="generate-layout">
        <div className="panel full">
          <label>Workflow</label>
          <select
            aria-label="Workflow preset"
            value={workflowPreset}
            onChange={(e) => setWorkflowPreset(e.target.value as ComfyWorkflowPresetId)}
          >
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
          <label>Prompt</label>
          <input value={prompt} onChange={(e) => setPrompt(e.target.value)} aria-label="Prompt" />
          <label>Negative prompt</label>
          <input
            value={negative}
            onChange={(e) => setNegative(e.target.value)}
            aria-label="Negative prompt"
          />
          <label>Size</label>
          <select value={size} onChange={(e) => setSize(e.target.value as (typeof SIZES)[number])}>
            {SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          {mode === "video" ? (
            <>
              <label>Duration (seconds)</label>
              <input
                type="number"
                min={1}
                max={15}
                value={durationSeconds}
                onChange={(e) => setDurationSeconds(Number(e.target.value) || 5)}
                aria-label="Video duration seconds"
              />
            </>
          ) : null}
          <label>Seed</label>
          <input value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="random" />
          <label>Reference file ids (comma, up to 7 for local image)</label>
          <input
            value={refs.join(",")}
            onChange={(e) =>
              setRefs(
                e.target.value
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              )
            }
          />
          <div className="toolbar" style={{ marginTop: "0.75rem", marginBottom: 0 }}>
            <button type="button" className="btn primary" onClick={() => void run()}>
              Generate
            </button>
            {taskId ? (
              <button
                type="button"
                className="btn"
                onClick={() => void clientApi.cancelTask(taskId).then(() => setStatus("Cancelled"))}
              >
                Cancel
              </button>
            ) : null}
            {previewUrl ? (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  void clientApi
                    .saveGenerated({ url: previewUrl, prompt })
                    .then((r) =>
                      setStatus(
                        r.fileId
                          ? `Saved to library (${r.relativePath || r.fileId})`
                          : "Saved to library",
                      ),
                    )
                    .catch((e) =>
                      setStatus(e instanceof Error ? e.message : "Save to library failed"),
                    )
                }
              >
                Save to library
              </button>
            ) : null}
          </div>
          {status ? <p className="helper-text">{status}</p> : null}
        </div>

        <div className="generate-preview">
          <h2 className="section-title">Preview</h2>
          {previewUrl ? (
            previewUrl.startsWith("data:video") || previewUrl.includes("video/") ? (
              <video src={previewUrl} controls aria-label="Generated preview" />
            ) : (
              <img src={previewUrl} alt="Generated preview" />
            )
          ) : (
            <p className="helper-text">Generated media will appear here.</p>
          )}
          {recent.length ? (
            <>
              <h2 className="section-title">Recent prompts</h2>
              <div className="chip-nav">
                {recent.map((p) => (
                  <button key={p} type="button" className="chip" onClick={() => setPrompt(p)}>
                    {p}
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
