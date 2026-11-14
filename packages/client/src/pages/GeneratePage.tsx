import { useState } from "react";
import { clientApi } from "../api";

const SIZES = ["512x512", "720x720", "1024x1024", "832x480"] as const;

export function GeneratePage() {
  const [mode, setMode] = useState<"image" | "video">("image");
  const [prompt, setPrompt] = useState("");
  const [negative, setNegative] = useState("");
  const [size, setSize] = useState<(typeof SIZES)[number]>("1024x1024");
  const [seed, setSeed] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [refs, setRefs] = useState<string[]>([]);

  async function run() {
    if (!prompt.trim()) return;
    setStatus("Starting…");
    setPreviewUrl(null);
    try {
      const r = await clientApi.generateMedia({
        mode,
        prompt: prompt.trim(),
        negativePrompt: negative.trim() || undefined,
        size,
        seed: seed ? Number(seed) : undefined,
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
      <h1 style={{ fontSize: "1.25rem" }}>Generate</h1>
      <div className="toolbar">
        <button
          type="button"
          className={`btn ${mode === "image" ? "primary" : ""}`}
          onClick={() => setMode("image")}
        >
          Image
        </button>
        <button
          type="button"
          className={`btn ${mode === "video" ? "primary" : ""}`}
          onClick={() => setMode("video")}
        >
          Video
        </button>
      </div>
      <div className="panel" style={{ maxWidth: 640 }}>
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
        <div className="toolbar" style={{ marginTop: "0.75rem" }}>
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
                void clientApi.saveGenerated({ url: previewUrl, prompt }).then(() => setStatus("Saved to library"))
              }
            >
              Save to library
            </button>
          ) : null}
        </div>
        {status ? <p style={{ color: "var(--muted)" }}>{status}</p> : null}
        {previewUrl ? (
          <img src={previewUrl} alt="Generated preview" style={{ maxWidth: "100%", marginTop: 8 }} />
        ) : null}
        {recent.length ? (
          <>
            <h2 style={{ fontSize: "0.95rem" }}>Recent prompts</h2>
            <ul>
              {recent.map((p) => (
                <li key={p}>
                  <button type="button" className="btn" onClick={() => setPrompt(p)}>
                    {p}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </div>
  );
}
