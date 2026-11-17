import { useEffect, useMemo, useState } from "react";
import type { ItemSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";

type FaceRow = {
  id: string;
  fileId: string;
  personId: string | null;
  personName: string | null;
  isThumbnail: boolean;
};

type SourceSlot = {
  fileId: string;
  instruction: string;
};

type Props = {
  /** When opened from the viewer, seeds primary and faces from this item. */
  item?: ItemSummary;
  /** Preferred tab when the panel mounts (Tools menu). */
  initialTab?: "enhance" | "swap";
  /** Seed primary when opened without a viewer item (e.g. Browse selection). */
  initialPrimaryId?: string;
  onClose?: () => void;
};

export function EnhanceSwapPanel({ item, initialTab, initialPrimaryId, onClose }: Props) {
  const defaultTab =
    initialTab || (item?.kind === "video" ? "swap" : "enhance");
  const [tab, setTab] = useState<"enhance" | "swap">(defaultTab);
  const [primaryId, setPrimaryId] = useState(item?.id || initialPrimaryId || "");
  const [targetKind, setTargetKind] = useState<"photo" | "video">(
    item?.kind === "video" ? "video" : "photo",
  );
  const [prompt, setPrompt] = useState("");
  const [sources, setSources] = useState<[SourceSlot, SourceSlot]>([
    { fileId: "", instruction: "" },
    { fileId: "", instruction: "" },
  ]);
  const [faces, setFaces] = useState<FaceRow[]>([]);
  const [faceFileId, setFaceFileId] = useState("");
  const [faceId, setFaceId] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!item) return;
    setPrimaryId(item.id);
    setTargetKind(item.kind === "video" ? "video" : "photo");
    setTab(initialTab || (item.kind === "video" ? "swap" : "enhance"));
    setPreviewUrl(null);
    setStatus(null);
  }, [item?.id, item?.kind, initialTab]);

  useEffect(() => {
    const id = primaryId.trim();
    if (!id) {
      setFaces([]);
      return;
    }
    let cancelled = false;
    void clientApi
      .item(id)
      .then((summary) => {
        if (cancelled) return;
        setTargetKind(summary.kind === "video" ? "video" : "photo");
        if (summary.kind === "video") setTab("swap");
      })
      .catch(() => {
        /* keep typed id; kind stays as last known */
      });
    void clientApi
      .itemFaces(id)
      .then((r) => {
        if (!cancelled) setFaces(r.faces);
      })
      .catch(() => {
        if (!cancelled) setFaces([]);
      });
    return () => {
      cancelled = true;
    };
  }, [primaryId]);

  const peopleLabel = useMemo(() => {
    if (!primaryId.trim()) return "Enter a library file id for the primary photo or video.";
    if (!faces.length) return "No faces detected on this file yet.";
    return faces.map((f) => f.personName || "Unknown face").join(", ");
  }, [faces, primaryId]);

  async function run() {
    const primary = primaryId.trim() || item?.id || "";
    if (!primary) {
      setStatus("Enter a primary library file id.");
      return;
    }
    setBusy(true);
    setPreviewUrl(null);
    setStatus("Starting…");
    try {
      const body =
        tab === "enhance"
          ? {
              action: "enhance" as const,
              mode: "image" as const,
              primaryFileId: primary,
              prompt: prompt.trim() || undefined,
              sources: sources
                .filter((s) => s.fileId.trim() && s.instruction.trim())
                .map((s) => ({ fileId: s.fileId.trim(), instruction: s.instruction.trim() })),
            }
          : {
              action: "swap" as const,
              mode: targetKind === "video" ? ("video" as const) : ("image" as const),
              primaryFileId: primary,
              faceFileId: faceFileId.trim(),
              faceId: faceId.trim() || undefined,
              prompt: prompt.trim() || "Face swap",
            };
      if (tab === "swap" && !body.faceFileId) {
        setStatus("Pick a face reference photo id.");
        setBusy(false);
        return;
      }
      const started = await clientApi.generateMedia(body);
      setTaskId(started.task.id);
      setStatus(started.task.message || "Queued");
      const poll = window.setInterval(() => {
        void clientApi.tasks().then((t) => {
          const job = t.tasks.find((x) => x.id === started.task.id) as
            | (typeof t.tasks)[number] & { previewUrl?: string }
            | undefined;
          if (!job) return;
          setStatus(`${job.state}${job.message ? `: ${job.message}` : ""}`);
          if (job.state === "done" || job.state === "error" || job.state === "cancelled") {
            window.clearInterval(poll);
            setBusy(false);
            if (job.state === "done" && job.previewUrl) setPreviewUrl(job.previewUrl);
          }
        });
      }, 1000);
    } catch (e) {
      setBusy(false);
      setStatus(e instanceof Error ? e.message : "Job failed");
    }
  }

  function downloadPreview() {
    if (!previewUrl) return;
    const a = document.createElement("a");
    a.href = previewUrl;
    a.download = tab === "swap" && targetKind === "video" ? "face-swap.mp4" : "enhance.png";
    a.click();
  }

  return (
    <div className={item ? "panel" : undefined} style={{ marginTop: item ? "0.75rem" : 0, maxWidth: 520 }}>
      <div className="toolbar" style={{ marginBottom: "0.5rem" }}>
        {targetKind === "photo" ? (
          <button
            type="button"
            className={`btn ${tab === "enhance" ? "primary" : ""}`}
            onClick={() => setTab("enhance")}
          >
            Enhance
          </button>
        ) : null}
        <button
          type="button"
          className={`btn ${tab === "swap" ? "primary" : ""}`}
          onClick={() => setTab("swap")}
        >
          Face swap
        </button>
        {onClose ? (
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        ) : null}
      </div>
      <p style={{ color: "var(--muted)", fontSize: "0.85rem" }}>{peopleLabel}</p>
      <label>Primary file id</label>
      <input
        value={primaryId}
        onChange={(e) => setPrimaryId(e.target.value)}
        aria-label="Primary file id"
        placeholder="Library file id"
      />
      {tab === "enhance" ? (
        <>
          <label>Prompt (optional)</label>
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Restore detail, keep framing…"
            aria-label="Enhance prompt"
          />
          {[0, 1].map((i) => (
            <div key={i} style={{ marginTop: "0.5rem" }}>
              <label>Source {i + 1} file id (optional)</label>
              <input
                value={sources[i].fileId}
                onChange={(e) => {
                  const next = [...sources] as [SourceSlot, SourceSlot];
                  next[i] = { ...next[i], fileId: e.target.value };
                  setSources(next);
                }}
                aria-label={`Source ${i + 1} file id`}
              />
              <label>What to apply from source {i + 1}</label>
              <input
                value={sources[i].instruction}
                onChange={(e) => {
                  const next = [...sources] as [SourceSlot, SourceSlot];
                  next[i] = { ...next[i], instruction: e.target.value };
                  setSources(next);
                }}
                placeholder={
                  i === 0
                    ? "add the rug from this photo to the room"
                    : "change the person's clothing to the clothing in this photo"
                }
                aria-label={`Source ${i + 1} instruction`}
              />
            </div>
          ))}
        </>
      ) : (
        <>
          <label>Face reference file id</label>
          <input
            value={faceFileId}
            onChange={(e) => setFaceFileId(e.target.value)}
            aria-label="Face reference file id"
          />
          <label>Face detection id (optional crop)</label>
          <input
            value={faceId}
            onChange={(e) => setFaceId(e.target.value)}
            placeholder="from People / face review"
            aria-label="Face detection id"
          />
          {faces.filter((f) => f.personId).length ? (
            <p style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
              Tip: pick another photo of {faces.find((f) => f.personName)?.personName || "this person"}{" "}
              as the face reference.
            </p>
          ) : null}
        </>
      )}
      <div className="toolbar" style={{ marginTop: "0.75rem" }}>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void run()}>
          {tab === "enhance" ? "Enhance" : "Swap face"}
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
          <button type="button" className="btn" onClick={downloadPreview}>
            Download
          </button>
        ) : null}
      </div>
      {status ? <p style={{ color: "var(--muted)" }}>{status}</p> : null}
      {previewUrl ? (
        previewUrl.startsWith("data:video") || previewUrl.includes("video/") ? (
          <video src={previewUrl} controls style={{ maxWidth: "100%", marginTop: 8 }} />
        ) : (
          <img src={previewUrl} alt="Result preview" style={{ maxWidth: "100%", marginTop: 8 }} />
        )
      ) : null}
    </div>
  );
}
