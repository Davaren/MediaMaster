import { useEffect, useRef, useState } from "react";
import type { ItemSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";

type Props = {
  items: ItemSummary[];
  index: number;
  onClose: () => void;
  onIndex: (i: number) => void;
};

export function Viewer({ items, index, onClose, onIndex }: Props) {
  const item = items[index];
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragging = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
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

  const src = clientApi.mediaUrl(item.id, item.kind === "photo" ? "original" : "original");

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
    </div>
  );
}
