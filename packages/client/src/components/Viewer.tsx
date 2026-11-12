import { useEffect, useRef, useState } from "react";
import type { ItemDetail, ItemSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useApp } from "../state";

type Props = {
  items: ItemSummary[];
  index: number;
  onClose: () => void;
  onIndex: (i: number) => void;
  onChanged?: () => void;
  canEdit?: boolean;
};

export function Viewer({ items, index, onClose, onIndex, onChanged, canEdit = true }: Props) {
  const { messages } = useApp();
  const item = items[index];
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [caption, setCaption] = useState("");
  const [notes, setNotes] = useState("");
  const [tags, setTags] = useState("");
  const [rating, setRating] = useState<number | null>(null);
  const dragging = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    if (!item) return;
    void clientApi.itemDetail(item.id).then((d) => {
      setDetail(d);
      setCaption(d.caption || "");
      setNotes(d.notes || "");
      setTags((d.tags || []).join(", "));
      setRating(d.rating);
    }).catch(() => setDetail(null));
  }, [item?.id]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") onIndex(Math.min(items.length - 1, index + 1));
      if (e.key === "ArrowLeft") onIndex(Math.max(0, index - 1));
      if (e.key === "+" || e.key === "=") setScale((s) => Math.min(8, s * 1.2));
      if (e.key === "-") setScale((s) => Math.max(0.2, s / 1.2));
      if (e.key === "0") {
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, items.length, onClose, onIndex]);

  if (!item) return null;

  const src = clientApi.mediaUrl(item.id, "original");

  async function saveOverlay() {
    if (!canEdit) return;
    await clientApi.patchItem(item.id, {
      caption,
      notes,
      rating,
      tags: tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    });
    onChanged?.();
  }

  return (
    <div className="viewer-overlay" role="dialog" aria-label="Viewer">
      <div className="viewer-top">
        <div>
          {item.name} ({index + 1}/{items.length})
        </div>
        <div style={{ display: "flex", gap: "0.5rem" }}>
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
      <div style={{ display: "grid", gridTemplateColumns: "1fr 300px", flex: 1, minHeight: 0 }}>
        <div
          className="viewer-stage"
          onWheel={(e) => {
            e.preventDefault();
            setScale((s) => Math.min(8, Math.max(0.2, s * (e.deltaY < 0 ? 1.1 : 0.9))));
          }}
          onPointerDown={(e) => {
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
            <video src={src} controls autoPlay style={{ maxWidth: "100%", maxHeight: "100%" }} />
          ) : item.kind === "audio" ? (
            <audio src={src} controls autoPlay />
          ) : (
            <img
              src={src}
              alt={item.name}
              style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
              draggable={false}
            />
          )}
        </div>
        <aside className="panel" style={{ margin: "0.75rem", overflow: "auto" }}>
          <h2 style={{ fontSize: "1rem", marginTop: 0 }}>{messages.technicalInfo}</h2>
          {detail ? (
            <pre style={{ fontSize: "0.75rem", whiteSpace: "pre-wrap" }}>
              {JSON.stringify(detail.technical, null, 2)}
            </pre>
          ) : null}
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
            <button type="button" className="btn primary" disabled={!canEdit} onClick={() => void saveOverlay()}>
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
          </div>
        </aside>
      </div>
    </div>
  );
}
