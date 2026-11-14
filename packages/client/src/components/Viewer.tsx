import { useEffect, useRef, useState } from "react";
import { needsPlaybackTranscode, type ItemDetail, type ItemSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useApp } from "../state";

type Props = {
  items: ItemSummary[];
  index: number;
  onClose: () => void;
  onIndex: (i: number) => void;
  onChanged?: () => void;
  canEdit?: boolean;
  selectionScope?: string[];
};

const SLIDE_INTERVALS = [2, 3, 5, 10] as const;

export function Viewer({
  items,
  index,
  onClose,
  onIndex,
  onChanged,
  canEdit = true,
  selectionScope,
}: Props) {
  const { messages, session } = useApp();
  const item = items[index];
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [caption, setCaption] = useState("");
  const [notes, setNotes] = useState("");
  const [tags, setTags] = useState("");
  const [rating, setRating] = useState<number | null>(null);
  const [dateOverride, setDateOverride] = useState<string>("");
  const [showInfo, setShowInfo] = useState(true);
  const [showEdited, setShowEdited] = useState(true);
  const [slideshow, setSlideshow] = useState(false);
  const [slideSec, setSlideSec] = useState<(typeof SLIDE_INTERVALS)[number]>(3);
  const [holdingLive, setHoldingLive] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [videoPhase, setVideoPhase] = useState<"loading" | "ready" | "error">("loading");
  const [showPreparing, setShowPreparing] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dragging = useRef<{ x: number; y: number } | null>(null);
  const scopeIds = selectionScope?.length ? selectionScope : null;

  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setVideoPhase("loading");
    setShowPreparing(false);
    if (!item) return;
    const preparing =
      item.kind === "video" ? window.setTimeout(() => setShowPreparing(true), 400) : undefined;
    void clientApi
      .itemDetail(item.id)
      .then((d) => {
        setDetail(d);
        setCaption(d.caption || "");
        setNotes(d.notes || "");
        setTags((d.tags || []).join(", "));
        setRating(d.rating);
        const effective = d.dateOverride ?? d.captureTime;
        setDateOverride(
          effective ? new Date(effective).toISOString().slice(0, 16) : "",
        );
      })
      .catch(() => setDetail(null));
    return () => {
      if (preparing !== undefined) window.clearTimeout(preparing);
    };
  }, [item?.id]);

  useEffect(() => {
    if (!slideshow) return;
    const id = window.setInterval(() => {
      if (scopeIds) {
        const pos = scopeIds.indexOf(items[index]?.id || "");
        const nextId = scopeIds[(pos + 1) % scopeIds.length];
        const next = items.findIndex((i) => i.id === nextId);
        if (next >= 0) onIndex(next);
        return;
      }
      onIndex(Math.min(items.length - 1, index + 1) === index ? 0 : Math.min(items.length - 1, index + 1));
    }, slideSec * 1000);
    return () => window.clearInterval(id);
  }, [slideshow, slideSec, index, items, onIndex, scopeIds]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") onIndex(Math.min(items.length - 1, index + 1));
      if (e.key === "ArrowLeft") onIndex(Math.max(0, index - 1));
      if (e.key === "+" || e.key === "=") setScale((s) => Math.min(8, s * 1.2));
      if (e.key === "-") setScale((s) => Math.max(0.2, s / 1.2));
      if (e.key === "0") {
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
      if (e.key === " ") {
        e.preventDefault();
        setSlideshow((v) => !v);
      }
      if (e.key.toLowerCase() === "i") setShowInfo((v) => !v);
      if (e.key.toLowerCase() === "e" && item?.kind === "photo") {
        window.location.href = `/editor/${item.id}`;
      }
      if (e.key.toLowerCase() === "f") setHoldingLive((v) => !v);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, items.length, onClose, onIndex, item]);

  if (!item) return null;

  const src =
    clientApi.mediaUrl(
      item.id,
      item.kind === "photo" && showEdited && item.hasEdits ? "edited" : "original",
    ) + (item.kind === "video" && needsPlaybackTranscode(item.name) ? "&play=mp4" : "");
  const motionSrc = item.liveCompanionId
    ? clientApi.mediaUrl(item.liveCompanionId, "original")
    : null;

  async function saveOverlay() {
    if (!canEdit) return;
    await clientApi.patchItem(item.id, {
      caption,
      notes,
      rating,
      dateOverride: dateOverride ? new Date(dateOverride).getTime() : null,
      tags: tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    });
    onChanged?.();
  }

  const audioItems = items.filter((i) => i.kind === "audio");

  return (
    <div className="viewer-overlay" role="dialog" aria-label="Viewer">
      <div className="viewer-top">
        <div>
          {item.name} ({index + 1}/{items.length})
          {slideshow ? ` · slideshow ${slideSec}s` : ""}
        </div>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <select
            aria-label="Slideshow interval"
            value={slideSec}
            onChange={(e) => setSlideSec(Number(e.target.value) as (typeof SLIDE_INTERVALS)[number])}
          >
            {SLIDE_INTERVALS.map((s) => (
              <option key={s} value={s}>
                {s}s
              </option>
            ))}
          </select>
          <button type="button" className="btn" onClick={() => setSlideshow((v) => !v)}>
            {slideshow ? "Stop" : "Slideshow"}
          </button>
          {item.hasEdits ? (
            <button type="button" className="btn" onClick={() => setShowEdited((v) => !v)}>
              {showEdited ? "Show original" : "Show edited"}
            </button>
          ) : null}
          <button type="button" className="btn" onClick={() => setShowInfo((v) => !v)}>
            Info
          </button>
          <button type="button" className="btn" onClick={() => onIndex(Math.max(0, index - 1))}>
            Prev
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => onIndex(Math.min(items.length - 1, index + 1))}
          >
            Next
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: showInfo ? "1fr 300px" : "1fr",
          flex: 1,
          minHeight: 0,
        }}
      >
        <div
          className="viewer-stage"
          onWheel={(e) => {
            e.preventDefault();
            setScale((s) => Math.min(8, Math.max(0.2, s * (e.deltaY < 0 ? 1.1 : 0.9))));
          }}
          onPointerDown={(e) => {
            if (motionSrc && item.kind === "photo") setHoldingLive(true);
            dragging.current = { x: e.clientX - offset.x, y: e.clientY - offset.y };
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!dragging.current) return;
            setOffset({ x: e.clientX - dragging.current.x, y: e.clientY - dragging.current.y });
          }}
          onPointerUp={() => {
            dragging.current = null;
            setHoldingLive(false);
          }}
        >
          {item.kind === "video" ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.75rem" }}>
              {videoPhase === "error" ? (
                <p style={{ color: "var(--muted)" }}>This video could not be played.</p>
              ) : showPreparing && videoPhase === "loading" ? (
                <p style={{ color: "var(--muted)" }}>Preparing video for playback…</p>
              ) : null}
              <video
                key={item.id}
                ref={videoRef}
                src={src}
                controls
                autoPlay
                playsInline
                style={{ maxWidth: "100%", maxHeight: "100%" }}
                onLoadedMetadata={() => {
                  if (videoRef.current) videoRef.current.playbackRate = playbackRate;
                }}
                onLoadedData={() => setVideoPhase("ready")}
                onError={() => {
                  if (videoRef.current?.error?.code === 1) return;
                  setVideoPhase("error");
                }}
              />
            </div>
          ) : item.kind === "audio" ? (
            <div>
              <audio src={src} controls autoPlay />
              <div className="toolbar">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const pos = audioItems.findIndex((a) => a.id === item.id);
                    const prev = audioItems[Math.max(0, pos - 1)];
                    if (prev) onIndex(items.findIndex((i) => i.id === prev.id));
                  }}
                >
                  Prev track
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const pos = audioItems.findIndex((a) => a.id === item.id);
                    const next = audioItems[Math.min(audioItems.length - 1, pos + 1)];
                    if (next) onIndex(items.findIndex((i) => i.id === next.id));
                  }}
                >
                  Next track
                </button>
              </div>
            </div>
          ) : holdingLive && motionSrc ? (
            <video src={motionSrc} autoPlay loop muted style={{ maxWidth: "100%", maxHeight: "100%" }} />
          ) : (
            <img
              src={src}
              alt={item.name}
              style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
              draggable={false}
            />
          )}
        </div>
        {showInfo ? (
          <aside className="panel" style={{ margin: "0.75rem", overflow: "auto" }}>
            <h2 style={{ fontSize: "1rem", marginTop: 0 }}>{messages.technicalInfo}</h2>
            {detail ? (
              <pre style={{ fontSize: "0.75rem", whiteSpace: "pre-wrap" }}>
                {JSON.stringify(
                  {
                    path: detail.relativePath,
                    width: detail.width,
                    height: detail.height,
                    duration: detail.duration,
                    mtime: detail.mtime,
                    captureTime: detail.captureTime,
                    camera: detail.camera,
                    sha256: detail.sha256,
                  },
                  null,
                  2,
                )}
              </pre>
            ) : null}
            {item.kind === "video" ? (
              <>
                <label>Playback speed</label>
                <select
                  value={playbackRate}
                  onChange={(e) => {
                    const rate = Number(e.target.value);
                    setPlaybackRate(rate);
                    if (videoRef.current) videoRef.current.playbackRate = rate;
                  }}
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
                    <option key={r} value={r}>
                      {r}x
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            <label>Date taken override</label>
            <input
              type="datetime-local"
              disabled={!canEdit}
              value={dateOverride}
              onChange={(e) => setDateOverride(e.target.value)}
            />
            <label>{messages.rating}</label>
            <select
              value={rating ?? ""}
              disabled={!canEdit}
              onChange={(e) => setRating(e.target.value === "" ? null : Number(e.target.value))}
            >
              <option value="">Unrated</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <label>{messages.caption}</label>
            <input value={caption} disabled={!canEdit} onChange={(e) => setCaption(e.target.value)} />
            <label>{messages.notes}</label>
            <input value={notes} disabled={!canEdit} onChange={(e) => setNotes(e.target.value)} />
            <label>{messages.tags}</label>
            <input
              value={tags}
              disabled={!canEdit}
              onChange={(e) => setTags(e.target.value)}
              placeholder="comma,separated"
            />
            <div className="toolbar" style={{ marginTop: "0.75rem" }}>
              <button
                type="button"
                className="btn primary"
                disabled={!canEdit}
                onClick={() => void saveOverlay()}
              >
                Save
              </button>
              <button
                type="button"
                className="btn"
                disabled={!canEdit}
                onClick={() =>
                  void clientApi.patchItem(item.id, { gpsCleared: true }).then(() => onChanged?.())
                }
              >
                {messages.clearGps}
              </button>
              {item.kind === "photo" ? (
                <a className="btn" href={`/editor/${item.id}`}>
                  Edit
                </a>
              ) : null}
              {session?.clientCapabilities.revealInFolder ? (
                <button type="button" className="btn">
                  Reveal
                </button>
              ) : null}
            </div>
            {item.liveCompanionId ? (
              <p style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                Live Photo — press and hold (or F) for motion
              </p>
            ) : null}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
