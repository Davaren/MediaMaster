import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { needsPlaybackTranscode, type ItemDetail, type ItemSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";

function joinAbs(root: string, relative: string): string {
  const base = root.replace(/[/\\]+$/, "");
  const rel = relative.replace(/^[/\\]+/, "").replace(/\//g, "\\");
  if (/^[a-zA-Z]:[\\/]/.test(base) || base.startsWith("\\\\")) {
    return `${base}\\${rel}`;
  }
  return `${base}/${relative.replace(/^[/\\]+/, "")}`;
}

type DesktopBridge = {
  revealInFolder?: (p: string) => Promise<void> | void;
  openExternal?: (p: string) => Promise<void> | void;
};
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
import { stepViewerIndex } from "../slideshow";
import { useApp } from "../state";
import { EnhanceSwapPanel } from "./EnhanceSwapPanel";
import { FaceAssignDialog } from "./FaceAssignDialog";
import { PersonPicker } from "./PersonPicker";
import { VideoPlaybackBar } from "./VideoPlaybackBar";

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

type FaceHandle = "nw" | "ne" | "sw" | "se" | "move";

function clampFaceBox(box: { x: number; y: number; w: number; h: number }) {
  const x = Math.min(1 - 0.02, Math.max(0, box.x));
  const y = Math.min(1 - 0.02, Math.max(0, box.y));
  const w = Math.min(1 - x, Math.max(0.02, box.w));
  const h = Math.min(1 - y, Math.max(0.02, box.h));
  return { x, y, w, h };
}

function applyFaceHandle(
  orig: { x: number; y: number; w: number; h: number },
  handle: FaceHandle,
  dx: number,
  dy: number,
) {
  let { x, y, w, h } = orig;
  if (handle === "move") {
    return clampFaceBox({ x: x + dx, y: y + dy, w, h });
  }
  let x0 = x;
  let y0 = y;
  let x1 = x + w;
  let y1 = y + h;
  if (handle.includes("w")) x0 += dx;
  if (handle.includes("e")) x1 += dx;
  if (handle.includes("n")) y0 += dy;
  if (handle.includes("s")) y1 += dy;
  const nextX = Math.min(x0, x1);
  const nextY = Math.min(y0, y1);
  return clampFaceBox({
    x: nextX,
    y: nextY,
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  });
}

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
  const navigate = useNavigate();
  const item = items[index];
  const desktop = (window as Window & { mediamasterDesktop?: DesktopBridge }).mediamasterDesktop;
  const messageLocationId =
    item?.backupSource === "messages"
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
  const [showEnhance, setShowEnhance] = useState(false);
  const [showEdited, setShowEdited] = useState(true);
  const [showFaces, setShowFaces] = useState(true);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [faces, setFaces] = useState<
    Array<{
      id: string;
      catalogId: string;
      personId: string | null;
      personName: string | null;
      status: string;
      score: number | null;
      x: number;
      y: number;
      w: number;
      h: number;
      origin: string | null;
    }>
  >([]);
  const [markedSafe, setMarkedSafe] = useState(false);
  const [suggestedTags, setSuggestedTags] = useState<Array<{ tag: string; confidence: number | null }>>(
    [],
  );
  const [people, setPeople] = useState<
    Array<{ id: string; name: string; photoCount: number; thumbnailFaceId?: string | null }>
  >([]);
  const [personTags, setPersonTags] = useState<
    Array<{ personId: string; personName: string; createdAt: number }>
  >([]);
  const [taggingPerson, setTaggingPerson] = useState(false);
  const [personTagError, setPersonTagError] = useState<string | null>(null);
  const [selectedFaceId, setSelectedFaceId] = useState<string | null>(null);
  const [assignFaceOpen, setAssignFaceOpen] = useState(false);
  const [dragBox, setDragBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(
    null,
  );
  const [faceBoxDrag, setFaceBoxDrag] = useState<{
    faceId: string;
    handle: FaceHandle;
    startX: number;
    startY: number;
    orig: { x: number; y: number; w: number; h: number };
  } | null>(null);
  const imageWrapRef = useRef<HTMLDivElement | null>(null);
  const faceBoxDragRef = useRef(faceBoxDrag);
  faceBoxDragRef.current = faceBoxDrag;
  const facesRef = useRef(faces);
  facesRef.current = faces;
  const faceMovedRef = useRef(false);
  const [slideshow, setSlideshow] = useState(false);
  const [slideSec, setSlideSec] = useState<(typeof SLIDE_INTERVALS)[number]>(3);
  const [playingLive, setPlayingLive] = useState(playLive);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [videoPhase, setVideoPhase] = useState<"loading" | "ready" | "error">("loading");
  const [showPreparing, setShowPreparing] = useState(false);
  const [analyzeNote, setAnalyzeNote] = useState<string | null>(null);
  const [audioQueue, setAudioQueue] = useState<AudioQueueState>(() => loadAudioQueue());
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const dragging = useRef<{ x: number; y: number } | null>(null);
  // Multi-select only — a single selected id is the normal open path and must not trap slideshow.
  const scopeIds = selectionScope && selectionScope.length > 1 ? selectionScope : null;
  const tagInputRef = useRef<HTMLInputElement | null>(null);
  const indexRef = useRef(index);
  const itemsRef = useRef(items);
  const onIndexRef = useRef(onIndex);
  const scopeIdsRef = useRef(scopeIds);
  indexRef.current = index;
  itemsRef.current = items;
  onIndexRef.current = onIndex;
  scopeIdsRef.current = scopeIds;

  useEffect(() => {
    setPlayingLive(playLive);
  }, [playLive, item?.id]);

  useEffect(() => {
    if (!playingLive || !item?.liveCompanionId) return;
    setVideoPhase("loading");
    setShowPreparing(false);
    const preparing = window.setTimeout(() => setShowPreparing(true), 400);
    return () => window.clearTimeout(preparing);
  }, [playingLive, item?.id, item?.liveCompanionId]);

  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setVideoPhase("loading");
    setShowPreparing(false);
    setShowEnhance(false);
    setAnalyzeNote(null);
    setTagSuggestions([]);
    setMarkedSafe(false);
    if (!item) return;
    const preparing =
      item.kind === "video" ? window.setTimeout(() => setShowPreparing(true), 400) : undefined;
    setSelectedFaceId(null);
    setAssignFaceOpen(false);
    setFaceBoxDrag(null);
    setDragBox(null);
    setTaggingPerson(false);
    setPersonTagError(null);
    void clientApi
      .itemDetail(item.id)
      .then((d) => {
        setDetail(d);
        setCaption(d.caption || "");
        setNotes(d.notes || "");
        setTags((d.tags || []).join(", "));
        setSuggestedTags(d.suggestedTags || []);
        setRating(d.rating);
        const effective = d.dateOverride ?? d.captureTime;
        setDateOverride(effective ? new Date(effective).toISOString().slice(0, 16) : "");
      })
      .catch(() => setDetail(null));
    if (item.kind === "photo") {
      void clientApi
        .itemFaces(item.id)
        .then((r) => setFaces(r.faces))
        .catch(() => setFaces([]));
      void clientApi
        .itemPersonTags(item.id)
        .then((r) => setPersonTags(r.people))
        .catch(() => setPersonTags([]));
      void clientApi
        .people()
        .then((r) => setPeople(r.people))
        .catch(() => setPeople([]));
    } else {
      setFaces([]);
      setPersonTags([]);
    }
    return () => {
      if (preparing !== undefined) window.clearTimeout(preparing);
    };
  }, [item?.id]);

  useEffect(() => {
    if (!slideshow) return;
    const id = window.setInterval(() => {
      const next = stepViewerIndex(itemsRef.current, indexRef.current, scopeIdsRef.current, 1, true);
      if (next !== indexRef.current) onIndexRef.current(next);
    }, slideSec * 1000);
    return () => window.clearInterval(id);
  }, [slideshow, slideSec]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        if (assignFaceOpen) {
          setAssignFaceOpen(false);
          return;
        }
        if (selectedFaceId) {
          setSelectedFaceId(null);
          return;
        }
        persistVideoTime();
        onClose();
      }
      if (e.key === "ArrowRight") onIndex(stepViewerIndex(items, index, scopeIds, 1, false));
      if (e.key === "ArrowLeft") onIndex(stepViewerIndex(items, index, scopeIds, -1, false));
      if (e.key === "+" || e.key === "=") setScale((s) => Math.min(8, s * 1.2));
      if (e.key === "-") setScale((s) => Math.max(0.2, s / 1.2));
      if (e.key === "0") {
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
      if (e.key === " ") {
        e.preventDefault();
        const video = videoRef.current;
        const videoActive =
          item?.kind === "video" || (Boolean(item?.liveCompanionId) && playingLive);
        if (videoActive && video) {
          if (video.paused || video.ended) void video.play().catch(() => undefined);
          else video.pause();
          return;
        }
        setSlideshow((v) => !v);
      }
      if (e.key.toLowerCase() === "i") setShowInfo((v) => !v);
      if (e.key.toLowerCase() === "b" && item?.kind === "photo") setShowFaces((v) => !v);
      if (e.key.toLowerCase() === "t") {
        setShowInfo(true);
        tagInputRef.current?.focus();
      }
      if (
        e.key.toLowerCase() === "a" &&
        (item?.kind === "photo" || item?.kind === "video") &&
        canEdit
      ) {
        setAnalyzeNote("Starting analysis…");
        void clientApi
          .analyzeFiles([item])
          .then(() => setAnalyzeNote("Analysis started"))
          .catch((err: Error) => setAnalyzeNote(err.message));
      }
      if (e.key.toLowerCase() === "e" && item?.kind === "photo") {
        window.location.href = `/editor/${item.id}`;
      }
      if (e.key.toLowerCase() === "f" && item?.liveCompanionId) {
        setPlayingLive((v) => !v);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    index,
    items,
    onClose,
    onIndex,
    item,
    playingLive,
    canEdit,
    scopeIds,
    assignFaceOpen,
    selectedFaceId,
  ]);

  useEffect(() => {
    if (!faceBoxDrag) return;
    function onMove(e: PointerEvent) {
      const drag = faceBoxDragRef.current;
      const wrap = imageWrapRef.current;
      if (!drag || !wrap) return;
      const rect = wrap.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
      const dx = x - drag.startX;
      const dy = y - drag.startY;
      if (drag.handle === "move" && !faceMovedRef.current) {
        if (Math.hypot(dx, dy) < 0.008) return;
        faceMovedRef.current = true;
        setAssignFaceOpen(false);
      } else if (drag.handle !== "move") {
        faceMovedRef.current = true;
      }
      const next = applyFaceHandle(drag.orig, drag.handle, dx, dy);
      setFaces((prev) =>
        prev.map((f) => (f.id === drag.faceId ? { ...f, ...next } : f)),
      );
    }
    function onUp() {
      const drag = faceBoxDragRef.current;
      const moved = faceMovedRef.current;
      setFaceBoxDrag(null);
      if (!drag || !item) return;
      if (!moved) {
        // Treat as a click: open assign dialog without committing a no-op move.
        setSelectedFaceId(drag.faceId);
        setAssignFaceOpen(true);
        return;
      }
      const face = facesRef.current.find((f) => f.id === drag.faceId);
      if (!face) return;
      const next = { x: face.x, y: face.y, w: face.w, h: face.h };
      const unchanged =
        Math.abs(next.x - drag.orig.x) < 1e-6 &&
        Math.abs(next.y - drag.orig.y) < 1e-6 &&
        Math.abs(next.w - drag.orig.w) < 1e-6 &&
        Math.abs(next.h - drag.orig.h) < 1e-6;
      if (unchanged) return;
      void clientApi
        .updateFaceBox({
          faceId: drag.faceId,
          catalogId: face.catalogId || item.catalogId,
          ...next,
        })
        .catch(() => {
          setFaces((prev) =>
            prev.map((f) => (f.id === drag.faceId ? { ...f, ...drag.orig } : f)),
          );
        });
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [faceBoxDrag, item]);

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

  const selectedFace = faces.find((f) => f.id === selectedFaceId) ?? null;

  async function refreshFacesAndPeople() {
    if (!item) return;
    const [facesRes, tagsRes, peopleRes] = await Promise.all([
      clientApi.itemFaces(item.id),
      clientApi.itemPersonTags(item.id),
      clientApi.people(),
    ]);
    setFaces(facesRes.faces);
    setPersonTags(tagsRes.people);
    setPeople(peopleRes.people);
  }

  const peopleOnPhoto = (() => {
    const byId = new Map<
      string,
      { personId: string; personName: string; viaFace: boolean; viaTag: boolean }
    >();
    for (const f of faces) {
      if (f.status !== "assigned" || !f.personId || !f.personName) continue;
      const existing = byId.get(f.personId);
      if (existing) existing.viaFace = true;
      else {
        byId.set(f.personId, {
          personId: f.personId,
          personName: f.personName,
          viaFace: true,
          viaTag: false,
        });
      }
    }
    for (const t of personTags) {
      const existing = byId.get(t.personId);
      if (existing) existing.viaTag = true;
      else {
        byId.set(t.personId, {
          personId: t.personId,
          personName: t.personName,
          viaFace: false,
          viaTag: true,
        });
      }
    }
    return [...byId.values()].sort((a, b) => a.personName.localeCompare(b.personName));
  })();

  const taggedPersonIds = new Set(peopleOnPhoto.map((p) => p.personId));

  async function tagPersonOnThisPhoto(personId: string) {
    if (!item) return;
    setPersonTagError(null);
    try {
      await clientApi.tagPersonOnFile(item.id, personId);
      await refreshFacesAndPeople();
      setTaggingPerson(false);
      onChanged?.();
    } catch (err) {
      setPersonTagError(err instanceof Error ? err.message : String(err));
    }
  }

  async function tagNewPersonOnThisPhoto(name: string) {
    const trimmed = name.trim();
    if (!trimmed || !item) return;
    setPersonTagError(null);
    try {
      const created = await clientApi.createPerson(trimmed);
      await clientApi.tagPersonOnFile(item.id, created.person.id);
      await refreshFacesAndPeople();
      setTaggingPerson(false);
      onChanged?.();
    } catch (err) {
      setPersonTagError(err instanceof Error ? err.message : String(err));
    }
  }

  async function removePersonTag(personId: string) {
    if (!item) return;
    setPersonTagError(null);
    try {
      await clientApi.untagPersonOnFile(item.id, personId);
      await refreshFacesAndPeople();
      onChanged?.();
    } catch (err) {
      setPersonTagError(err instanceof Error ? err.message : String(err));
    }
  }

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
  const showLiveVideo = Boolean(motionSrc && playingLive);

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
        <div className="viewer-top-title">
          {item.name} ({index + 1}/{items.length})
          {slideshow ? ` · slideshow ${slideSec}s` : ""}
          {analyzeNote ? ` · ${analyzeNote}` : ""}
        </div>
        <div className="viewer-top-actions">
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
          {item.kind === "photo" || item.kind === "video" ? (
            <>
              {canEdit ? (
                <button
                  type="button"
                  className="btn"
                  title={
                    item.kind === "video"
                      ? "Scan video frames for faces, tags, and captions"
                      : "Scan this photo for faces, tags, and captions"
                  }
                  onClick={() => {
                    setAnalyzeNote("Starting analysis…");
                    void clientApi
                      .analyzeFiles([item])
                      .then(() => setAnalyzeNote("Analysis started"))
                      .catch((err: Error) => setAnalyzeNote(err.message));
                  }}
                >
                  Analyze
                </button>
              ) : null}
              {item.kind === "photo" ? (
                <>
                  <button
                    type="button"
                    className="btn"
                    title="Find similar photos"
                    onClick={() => {
                      void clientApi
                        .findSimilar(item.id, item.catalogId)
                        .then((r) => {
                          const ids = [item.id, ...r.fileIds.filter((id) => id !== item.id)].slice(
                            0,
                            24,
                          );
                          if (ids.length < 2) {
                            setAnalyzeNote("No similar photos indexed yet");
                            return;
                          }
                          onClose();
                          navigate(`/compare?ids=${encodeURIComponent(ids.join(","))}`);
                        })
                        .catch((err: Error) => setAnalyzeNote(err.message));
                    }}
                  >
                    Similar
                  </button>
                  <button type="button" className="btn" onClick={() => setShowFaces((v) => !v)}>
                    {showFaces ? "Hide faces" : "Faces"}
                  </button>
                  {canEdit ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setAnnotateMode((v) => !v)}
                      aria-pressed={annotateMode}
                    >
                      {annotateMode ? "Stop draw" : "Draw face"}
                    </button>
                  ) : null}
                  {canEdit ? (
                    <button
                      type="button"
                      className="btn"
                      title="Tag someone even when their face is not visible"
                      onClick={() => {
                        setShowInfo(true);
                        setTaggingPerson(true);
                        setPersonTagError(null);
                      }}
                      aria-pressed={taggingPerson}
                    >
                      Tag person
                    </button>
                  ) : null}
                </>
              ) : null}
            </>
          ) : null}
          {item.kind === "photo" || item.kind === "video" ? (
            <button type="button" className="btn" onClick={() => setShowEnhance((v) => !v)}>
              {showEnhance ? "Hide AI" : "Enhance / Swap"}
            </button>
          ) : null}
          <button
            type="button"
            className="btn"
            title="Download original file"
            onClick={() => {
              const variant =
                item.kind === "photo" && showEdited && item.hasEdits ? "edited" : "original";
              clientApi.downloadMedia(item.id, item.name, variant);
            }}
          >
            Download
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => onIndex(stepViewerIndex(items, index, scopeIds, -1, false))}
          >
            Prev
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => onIndex(stepViewerIndex(items, index, scopeIds, 1, false))}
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
        className="viewer-body"
        style={{
          display: "grid",
          gridTemplateColumns: showInfo ? "minmax(0, 1fr) 300px" : "minmax(0, 1fr)",
          gridTemplateRows: showEnhance ? "minmax(0, 1fr) auto" : "minmax(0, 1fr)",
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
            const target = e.target as HTMLElement;
            if (target.closest("audio, .viewer-video-controls, button, input, select, a")) {
              return;
            }
            dragging.current = { x: e.clientX - offset.x, y: e.clientY - offset.y };
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!dragging.current) return;
            setOffset({ x: e.clientX - dragging.current.x, y: e.clientY - dragging.current.y });
          }}
          onPointerUp={() => {
            dragging.current = null;
          }}
        >
          {item.kind === "video" ? (
            <div className="viewer-video-wrap">
              {videoPhase === "error" ? (
                <p style={{ color: "var(--muted)" }}>This video could not be played.</p>
              ) : showPreparing && videoPhase === "loading" ? (
                <p style={{ color: "var(--muted)" }}>Preparing video for playback…</p>
              ) : null}
              <div className="viewer-video-viewport">
                <div
                  className="viewer-video-zoom"
                  style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
                >
                  <video
                    key={item.id}
                    ref={videoRef}
                    src={src}
                    autoPlay
                    playsInline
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
                    onDoubleClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const el = videoRef.current;
                      if (!el) return;
                      if (el.paused || el.ended) void el.play().catch(() => undefined);
                      else el.pause();
                    }}
                  />
                </div>
              </div>
              {videoPhase !== "error" ? (
                <VideoPlaybackBar
                  videoRef={videoRef}
                  mediaKey={item.id}
                  onRateChange={setPlaybackRate}
                />
              ) : null}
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
            <div className="viewer-video-wrap">
              {showPreparing && videoPhase === "loading" ? (
                <p style={{ color: "var(--muted)" }}>Preparing Live Photo…</p>
              ) : null}
              <div className="viewer-video-viewport">
                <div
                  className="viewer-video-zoom"
                  style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
                >
                  <video
                    key={`${item.id}-live`}
                    ref={videoRef}
                    src={motionSrc}
                    autoPlay
                    playsInline
                    onLoadedData={() => setVideoPhase("ready")}
                    onEnded={() => setPlayingLive(false)}
                    onError={() => {
                      if (videoRef.current?.error?.code === 1) return;
                      setVideoPhase("error");
                    }}
                    onDoubleClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const el = videoRef.current;
                      if (!el) return;
                      if (el.paused || el.ended) void el.play().catch(() => undefined);
                      else el.pause();
                    }}
                  />
                </div>
              </div>
              {videoPhase !== "error" ? (
                <VideoPlaybackBar
                  videoRef={videoRef}
                  mediaKey={`${item.id}-live`}
                  showRate={false}
                />
              ) : null}
            </div>
          ) : (
            <div
              ref={imageWrapRef}
              style={{ position: "relative", display: "inline-block", maxWidth: "100%", maxHeight: "100%" }}
              onPointerDown={(e) => {
                if (!annotateMode || !canEdit || item.kind !== "photo") return;
                const rect = imageWrapRef.current?.getBoundingClientRect();
                if (!rect || rect.width < 1 || rect.height < 1) return;
                e.preventDefault();
                e.stopPropagation();
                const x = (e.clientX - rect.left) / rect.width;
                const y = (e.clientY - rect.top) / rect.height;
                setDragBox({ x0: x, y0: y, x1: x, y1: y });
              }}
              onPointerMove={(e) => {
                if (!dragBox || !imageWrapRef.current) return;
                const rect = imageWrapRef.current.getBoundingClientRect();
                const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
                setDragBox({ ...dragBox, x1: x, y1: y });
              }}
              onPointerUp={() => {
                if (!dragBox || !canEdit) {
                  setDragBox(null);
                  return;
                }
                const x = Math.min(dragBox.x0, dragBox.x1);
                const y = Math.min(dragBox.y0, dragBox.y1);
                const w = Math.abs(dragBox.x1 - dragBox.x0);
                const h = Math.abs(dragBox.y1 - dragBox.y0);
                setDragBox(null);
                if (w < 0.02 || h < 0.02) return;
                void clientApi
                  .createManualFace({
                    fileId: item.id,
                    catalogId: item.catalogId,
                    x,
                    y,
                    w,
                    h,
                  })
                  .then(() => clientApi.itemFaces(item.id))
                  .then((r) => setFaces(r.faces))
                  .catch(() => undefined);
              }}
            >
              <img
                src={src}
                alt={item.name}
                style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, display: "block", maxWidth: "100%", maxHeight: "80vh" }}
                draggable={false}
              />
              {showFaces && item.kind === "photo"
                ? faces.map((f, faceIndex) => {
                    const selected = selectedFaceId === f.id;
                    const handles: FaceHandle[] = ["nw", "ne", "sw", "se"];
                    return (
                      <div
                        key={f.id}
                        className={`face-box${selected ? " face-box--selected" : ""}`}
                        title={f.personName || "Unassigned"}
                        style={{
                          position: "absolute",
                          left: `${f.x * 100}%`,
                          top: `${f.y * 100}%`,
                          width: `${f.w * 100}%`,
                          height: `${f.h * 100}%`,
                          border: selected ? "2px solid #5b9cff" : "2px solid #f5c542",
                          background: "transparent",
                          boxSizing: "border-box",
                          zIndex: selected || faceBoxDrag?.faceId === f.id ? 3 : 1,
                        }}
                      >
                        <button
                          type="button"
                          className="face-box-hit"
                          aria-label={`Face ${faceIndex + 1}${f.personName ? `, ${f.personName}` : ", unassigned"}`}
                          aria-pressed={selected}
                          onPointerDown={(e) => {
                            if (annotateMode) return;
                            if ((e.target as HTMLElement).closest(".face-box-handle")) return;
                            e.preventDefault();
                            e.stopPropagation();
                            const rect = imageWrapRef.current?.getBoundingClientRect();
                            if (!rect || rect.width < 1 || rect.height < 1) return;
                            const x = (e.clientX - rect.left) / rect.width;
                            const y = (e.clientY - rect.top) / rect.height;
                            faceMovedRef.current = false;
                            setSelectedFaceId(f.id);
                            if (!canEdit) {
                              setAssignFaceOpen(true);
                              return;
                            }
                            setFaceBoxDrag({
                              faceId: f.id,
                              handle: "move",
                              startX: x,
                              startY: y,
                              orig: { x: f.x, y: f.y, w: f.w, h: f.h },
                            });
                          }}
                        />
                        <span className="face-box-label">
                          {f.personName || (faces.length > 1 ? `Face ${faceIndex + 1}` : "Unassigned")}
                        </span>
                        {canEdit
                          ? handles.map((handle) => (
                              <span
                                key={handle}
                                className={`face-box-handle face-box-handle--${handle}`}
                                onPointerDown={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const rect = imageWrapRef.current?.getBoundingClientRect();
                                  if (!rect || rect.width < 1 || rect.height < 1) return;
                                  const x = (e.clientX - rect.left) / rect.width;
                                  const y = (e.clientY - rect.top) / rect.height;
                                  faceMovedRef.current = false;
                                  setAssignFaceOpen(false);
                                  setSelectedFaceId(f.id);
                                  setFaceBoxDrag({
                                    faceId: f.id,
                                    handle,
                                    startX: x,
                                    startY: y,
                                    orig: { x: f.x, y: f.y, w: f.w, h: f.h },
                                  });
                                }}
                              />
                            ))
                          : null}
                      </div>
                    );
                  })
                : null}
              {showFaces && selectedFace && canEdit && assignFaceOpen ? (
                <FaceAssignDialog
                  faceIds={[selectedFace.id]}
                  representativeFaceId={selectedFace.id}
                  people={people}
                  currentPersonId={
                    selectedFace.status === "suggested" ? undefined : selectedFace.personId
                  }
                  suggestedPersonId={
                    selectedFace.status === "suggested"
                      ? selectedFace.personId ?? undefined
                      : undefined
                  }
                  suggestedPersonName={
                    selectedFace.status === "suggested"
                      ? selectedFace.personName ?? undefined
                      : undefined
                  }
                  matchScore={
                    selectedFace.status === "suggested" ? selectedFace.score ?? undefined : undefined
                  }
                  reviewSkipped={selectedFace.status === "reviewed"}
                  initialName={
                    selectedFace.status !== "suggested"
                      ? selectedFace.personName ?? ""
                      : ""
                  }
                  onDeleteAnnotation={async () => {
                    await clientApi.deleteManualFace({
                      faceId: selectedFace.id,
                      catalogId: selectedFace.catalogId || item.catalogId,
                    });
                  }}
                  onClose={() => {
                    setAssignFaceOpen(false);
                    setSelectedFaceId(null);
                  }}
                  onAssigned={() => {
                    // Dismiss first — waiting on refresh left the dialog open while
                    // face props flipped from "suggested" → "assigned" (visible jump).
                    setAssignFaceOpen(false);
                    setSelectedFaceId(null);
                    void refreshFacesAndPeople().catch(() => undefined);
                  }}
                />
              ) : null}
              {dragBox ? (
                <div
                  style={{
                    position: "absolute",
                    left: `${Math.min(dragBox.x0, dragBox.x1) * 100}%`,
                    top: `${Math.min(dragBox.y0, dragBox.y1) * 100}%`,
                    width: `${Math.abs(dragBox.x1 - dragBox.x0) * 100}%`,
                    height: `${Math.abs(dragBox.y1 - dragBox.y0) * 100}%`,
                    border: "2px dashed #5b9cff",
                    pointerEvents: "none",
                  }}
                />
              ) : null}
            </div>
          )}
          {item.liveCompanionId ? (
            <button
              type="button"
              className={`media-badge live-badge viewer-live-badge${playingLive ? " active" : ""}`}
              aria-label={playingLive ? "Show still photo" : `Play Live Photo ${item.name}`}
              aria-pressed={playingLive}
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
                setPlayingLive((v) => !v);
              }}
            >
              LIVE
            </button>
          ) : null}
        </div>
        {showEnhance && (item.kind === "photo" || item.kind === "video") ? (
          <div
            style={{
              gridColumn: 1,
              margin: "0 0.75rem 0.75rem",
              overflow: "auto",
              maxHeight: "40vh",
            }}
          >
            <EnhanceSwapPanel item={item} onClose={() => setShowEnhance(false)} />
          </div>
        ) : null}
        {showInfo ? (
          <aside
            className="panel"
            style={{
              gridColumn: showInfo ? 2 : undefined,
              gridRow: "1 / -1",
              margin: "0.75rem",
              overflow: "auto",
            }}
          >
            <h2 style={{ fontSize: "1rem", marginTop: 0 }}>{messages.technicalInfo}</h2>
            {messageLocationId ? (
              <p>
                <Link
                  to={`/browse/locations/${messageLocationId}/phone?category=messages${item.messageChatId ? `&chat=${encodeURIComponent(item.messageChatId)}` : ""}${item.messageId ? `&message=${encodeURIComponent(item.messageId)}` : ""}&file=${encodeURIComponent(item.id)}`}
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
            <textarea
              value={caption}
              disabled={!canEdit}
              rows={4}
              onChange={(e) => setCaption(e.target.value)}
            />
            {suggestedTags.length ? (
              <div style={{ marginBottom: "0.5rem" }}>
                <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>Suggested tags</div>
                {suggestedTags.map((t) => (
                  <div key={t.tag} style={{ display: "flex", gap: "0.35rem", alignItems: "center", marginTop: 4 }}>
                    <span>{t.tag}</span>
                    {canEdit ? (
                      <>
                        <button
                          type="button"
                          className="btn"
                          onClick={() =>
                            void clientApi.acceptSceneTag(item.id, t.tag).then(() => {
                              setSuggestedTags((list) => list.filter((x) => x.tag !== t.tag));
                              setTags((prev) =>
                                prev
                                  .split(",")
                                  .map((s) => s.trim())
                                  .filter(Boolean)
                                  .concat(t.tag)
                                  .join(", "),
                              );
                            })
                          }
                        >
                          Accept
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() =>
                            void clientApi
                              .dismissSceneTag(item.id, t.tag, item.catalogId)
                              .then(() => {
                                setSuggestedTags((list) => list.filter((x) => x.tag !== t.tag));
                              })
                          }
                        >
                          Dismiss
                        </button>
                      </>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
            {canEdit && item.nsfw && !markedSafe ? (
              <button
                type="button"
                className="btn"
                style={{ marginBottom: "0.5rem" }}
                onClick={() =>
                  void clientApi.markNsfwSafe(item.id, item.catalogId).then(() => {
                    setMarkedSafe(true);
                    setSuggestedTags((list) =>
                      list.filter((t) => t.tag !== "nsfw" && t.tag !== "nudity"),
                    );
                    onChanged?.();
                  })
                }
              >
                Mark as safe
              </button>
            ) : null}
            {item.kind === "photo" ? (
              <div className="viewer-people-section">
                <label>People</label>
                {peopleOnPhoto.length ? (
                  <div className="viewer-people-chips">
                    {peopleOnPhoto.map((p) => (
                      <span key={p.personId} className="chip viewer-person-chip">
                        <span>
                          {p.personName}
                          {!p.viaFace && p.viaTag ? (
                            <span className="viewer-person-chip-note"> (tagged)</span>
                          ) : null}
                        </span>
                        {canEdit && p.viaTag ? (
                          <button
                            type="button"
                            className="viewer-person-chip-remove"
                            title={
                              p.viaFace
                                ? "Remove photo tag (face assignment kept)"
                                : `Remove ${p.personName}`
                            }
                            aria-label={`Remove tag for ${p.personName}`}
                            onClick={() => void removePersonTag(p.personId)}
                          >
                            ×
                          </button>
                        ) : null}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="viewer-people-empty">No people tagged on this photo.</p>
                )}
                {canEdit ? (
                  taggingPerson ? (
                    <div className="viewer-tag-person">
                      <PersonPicker
                        people={people.filter((p) => !taggedPersonIds.has(p.id))}
                        label="Tag person"
                        autoFocus
                        onSelect={(person) => void tagPersonOnThisPhoto(person.id)}
                        onCreateNew={(name) => void tagNewPersonOnThisPhoto(name)}
                      />
                      {personTagError ? (
                        <p className="face-assign-error">{personTagError}</p>
                      ) : null}
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setTaggingPerson(false);
                          setPersonTagError(null);
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      style={{ marginTop: "0.35rem" }}
                      onClick={() => {
                        setTaggingPerson(true);
                        setPersonTagError(null);
                      }}
                    >
                      Tag person
                    </button>
                  )
                ) : null}
              </div>
            ) : null}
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
              {session?.clientCapabilities.revealInFolder && desktop?.revealInFolder ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const loc = locations.find((l) => l.catalogId === item.catalogId);
                    if (!loc?.path) return;
                    const abs = joinAbs(loc.path, item.relativePath);
                    void desktop.revealInFolder?.(abs);
                  }}
                >
                  Reveal
                </button>
              ) : null}
              {session?.clientCapabilities.openExternal && desktop?.openExternal ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const loc = locations.find((l) => l.catalogId === item.catalogId);
                    if (!loc?.path) return;
                    const abs = joinAbs(loc.path, item.relativePath);
                    void desktop.openExternal?.(abs);
                  }}
                >
                  Open external
                </button>
              ) : null}
            </div>
            {item.liveCompanionId ? (
              <p style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                Live Photo — click the LIVE indicator or press F to play
              </p>
            ) : null}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
