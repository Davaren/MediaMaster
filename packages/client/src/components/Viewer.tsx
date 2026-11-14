import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { needsPlaybackTranscode, type ItemDetail, type ItemSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import {
  clearAudioQueue,
  enqueueAudio,
  loadAudioQueue,
  loadVideoResume,
  removeFromAudioQueue,
  saveAudioQueue,
  storeVideoResume,
  type AudioQueueState,
} from "../audioQueue";
import { useApp } from "../state";

type Props = {
  items: ItemSummary[];
  index: number;
  onClose: () => void;
  onIndex: (i: number) => void;
  onChanged?: () => void;
  canEdit?: boolean;
  selectionScope?: string[];
  playLive?: boolean;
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
  playLive = false,
}: Props) {
  const { messages, session, locations } = useApp();
  const item = items[index];
  const messageLocationId = item?.messageChatId
    ? locations.find((l) => l.catalogId === item.catalogId)?.id
    : undefined;
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [caption, setCaption] = useState("");
  const [notes, setNotes] = useState("");
  const [tags, setTags] = useState("");
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [tagHighlight, setTagHighlight] = useState(0);
  const [rating, setRating] = useState<number | null>(null);
  const [dateOverride, setDateOverride] = useState<string>("");
  const [showInfo, setShowInfo] = useState(true);
  const [showEdited, setShowEdited] = useState(true);
  const [slideshow, setSlideshow] = useState(false);
  const [slideSec, setSlideSec] = useState<(typeof SLIDE_INTERVALS)[number]>(3);
  const [holdingLive, setHoldingLive] = useState(false);
  const [playingLive, setPlayingLive] = useState(playLive);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [videoPhase, setVideoPhase] = useState<"loading" | "ready" | "error">("loading");
  const [showPreparing, setShowPreparing] = useState(false);
  const [audioQueue, setAudioQueue] = useState<AudioQueueState>(() => loadAudioQueue());
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const dragging = useRef<{ x: number; y: number } | null>(null);
  const scopeIds = selectionScope?.length ? selectionScope : null;
  const tagInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPlayingLive(playLive);
  }, [playLive, item?.id]);

  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setVideoPhase("loading");
    setShowPreparing(false);
    setTagSuggestions([]);
    if (!item) return;
    const preparing =
      item.kind === "video" || (playLive && item.liveCompanionId)
        ? window.setTimeout(() => setShowPreparing(true), 400)
        : undefined;
    void clientApi
      .itemDetail(item.id)
      .then((d) => {
        setDetail(d);
        setCaption(d.caption || "");
        setNotes(d.notes || "");
        setTags((d.tags || []).join(", "));
        setRating(d.rating);
        const effective = d.dateOverride ?? d.captureTime;
        setDateOverride(effective ? new Date(effective).toISOString().slice(0, 16) : "");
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
      if (e.key === "Escape") {
        persistVideoTime();
        onClose();
      }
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
      if (e.key.toLowerCase() === "f") {
        if (item?.liveCompanionId) setPlayingLive((v) => !v);
        else setHoldingLive((v) => !v);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, items.length, onClose, onIndex, item]);

  function persistVideoTime() {
    const el = videoRef.current;
    if (item?.kind === "video" && el && Number.isFinite(el.currentTime)) {
      storeVideoResume(item.id, el.currentTime);
    }
  }

  function updateQueue(next: AudioQueueState) {
    setAudioQueue(next);
    saveAudioQueue(next);
  }

  if (!item) return null;

  const src =
    clientApi.mediaUrl(
      item.id,
      item.kind === "photo" && showEdited && item.hasEdits ? "edited" : "original",
    ) +
    (item.kind === "video" && needsPlaybackTranscode(item.name, item.videoCodec)
      ? "&play=mp4"
      : "");
  const motionSrc = item.liveCompanionId
    ? clientApi.mediaUrl(item.liveCompanionId, "original")
    : null;
  const showLiveVideo = Boolean(motionSrc && (playingLive || holdingLive));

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
  const queueCurrent = audioQueue.items[audioQueue.index];

  function onTagsChange(value: string) {
    setTags(value);
    const parts = value.split(",");
    const prefix = (parts[parts.length - 1] || "").trim();
    if (prefix.length < 1) {
      setTagSuggestions([]);
      return;
    }
    void clientApi.tagSuggest(prefix).then((r) => {
      setTagSuggestions(r.tags.slice(0, 8));
      setTagHighlight(0);
    });
  }

  function insertSuggestion(tag: string) {
    const parts = tags.split(",");
    parts[parts.length - 1] = ` ${tag}`;
    setTags(parts.map((p) => p.trim()).filter(Boolean).join(", ") + ", ");
    setTagSuggestions([]);
    tagInputRef.current?.focus();
  }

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
          {item.liveCompanionId ? (
            <button type="button" className="btn" onClick={() => setPlayingLive((v) => !v)}>
              {playingLive ? "Show photo" : "Play Live"}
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
          <button
            type="button"
            className="btn"
            onClick={() => {
              persistVideoTime();
              onClose();
            }}
          >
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
                  const el = videoRef.current;
                  if (!el) return;
                  el.playbackRate = playbackRate;
                  const resume = loadVideoResume(item.id);
                  if (resume != null && resume < (el.duration || Infinity)) {
                    el.currentTime = resume;
                  }
                }}
                onPause={() => persistVideoTime()}
                onLoadedData={() => setVideoPhase("ready")}
                onError={() => {
                  if (videoRef.current?.error?.code === 1) return;
                  setVideoPhase("error");
                }}
              />
            </div>
          ) : item.kind === "audio" ? (
            <div>
              <audio
                ref={audioRef}
                src={
                  queueCurrent
                    ? clientApi.mediaUrl(queueCurrent.id, "original")
                    : src
                }
                controls
                autoPlay
                onEnded={() => {
                  if (audioQueue.index < audioQueue.items.length - 1) {
                    const next = { ...audioQueue, index: audioQueue.index + 1 };
                    updateQueue(next);
                  }
                }}
              />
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
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const next = enqueueAudio(audioQueue, [{ id: item.id, name: item.name }]);
                    updateQueue(next);
                  }}
                >
                  Enqueue
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!audioQueue.items.length}
                  onClick={() => {
                    if (audioQueue.index < audioQueue.items.length - 1) {
                      updateQueue({ ...audioQueue, index: audioQueue.index + 1 });
                    }
                  }}
                >
                  Queue next
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!audioQueue.items.length}
                  onClick={() => {
                    if (audioQueue.index > 0) {
                      updateQueue({ ...audioQueue, index: audioQueue.index - 1 });
                    }
                  }}
                >
                  Queue prev
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!queueCurrent}
                  onClick={() => {
                    if (!queueCurrent) return;
                    updateQueue(removeFromAudioQueue(audioQueue, queueCurrent.id));
                  }}
                >
                  Remove
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => updateQueue(clearAudioQueue())}
                >
                  Clear queue
                </button>
              </div>
              {audioQueue.items.length ? (
                <ol style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                  {audioQueue.items.map((q, i) => (
                    <li key={q.id} style={{ fontWeight: i === audioQueue.index ? 700 : 400 }}>
                      {q.name}
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          ) : showLiveVideo && motionSrc ? (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.75rem" }}>
              {showPreparing && videoPhase === "loading" ? (
                <p style={{ color: "var(--muted)" }}>Preparing Live Photo…</p>
              ) : null}
              <video
                key={`${item.id}-live-${playingLive ? "play" : "hold"}`}
                ref={videoRef}
                src={motionSrc}
                autoPlay
                loop={holdingLive && !playingLive}
                muted={holdingLive && !playingLive}
                controls={playingLive}
                playsInline
                style={{ maxWidth: "100%", maxHeight: "100%" }}
                onLoadedData={() => setVideoPhase("ready")}
                onError={() => {
                  if (videoRef.current?.error?.code === 1) return;
                  setVideoPhase("error");
                }}
              />
            </div>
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
            {messageLocationId && item?.messageChatId ? (
              <p>
                <Link
                  to={`/browse/locations/${messageLocationId}/phone?category=messages&chat=${encodeURIComponent(item.messageChatId)}`}
                >
                  View in Messages
                </Link>
              </p>
            ) : null}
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
            <div style={{ position: "relative" }}>
              <input
                ref={tagInputRef}
                value={tags}
                disabled={!canEdit}
                onChange={(e) => onTagsChange(e.target.value)}
                onKeyDown={(e) => {
                  if (!tagSuggestions.length) return;
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setTagHighlight((h) => Math.min(tagSuggestions.length - 1, h + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setTagHighlight((h) => Math.max(0, h - 1));
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const pick = tagSuggestions[tagHighlight];
                    if (pick) insertSuggestion(pick);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setTagSuggestions([]);
                  }
                }}
                placeholder="comma,separated"
                aria-autocomplete="list"
                aria-controls="tag-suggest-list"
              />
              {tagSuggestions.length ? (
                <ul
                  id="tag-suggest-list"
                  role="listbox"
                  style={{
                    position: "absolute",
                    zIndex: 2,
                    left: 0,
                    right: 0,
                    margin: 0,
                    padding: 0,
                    listStyle: "none",
                    background: "var(--bg-elev)",
                    border: "1px solid var(--border)",
                  }}
                >
                  {tagSuggestions.map((t, i) => (
                    <li key={t}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={i === tagHighlight}
                        className="btn"
                        style={{
                          width: "100%",
                          textAlign: "left",
                          background: i === tagHighlight ? "var(--accent)" : "transparent",
                        }}
                        onClick={() => insertSuggestion(t)}
                      >
                        {t}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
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
                Live Photo — Play Live, press and hold, or press F
              </p>
            ) : null}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
