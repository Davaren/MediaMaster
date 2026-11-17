import { useEffect, useRef, useState, type ReactNode } from "react";
import { isImagePreviewUrl } from "../imageFrames";

export type PreviewAnnotation = {
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
};

type Props = {
  url: string;
  title?: string;
  onClose: () => void;
  /** Normalized face/region box to highlight on the image (0–1). */
  annotation?: PreviewAnnotation | null;
  /** Extra actions in the top bar (e.g. Set as avatar). */
  actions?: ReactNode;
};

/** Full-screen preview for assistant-generated (or any URL) media. */
export function PreviewLightbox({
  url,
  title = "Preview",
  onClose,
  annotation,
  actions,
}: Props) {
  const isImage = isImagePreviewUrl(url);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ originX: number; originY: number; startX: number; startY: number } | null>(
    null,
  );
  const movedRef = useRef(false);

  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    dragRef.current = null;
    movedRef.current = false;
  }, [url]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        setScale((s) => Math.min(8, s * 1.2));
      }
      if (e.key === "-") {
        e.preventDefault();
        setScale((s) => Math.max(0.2, s / 1.2));
      }
      if (e.key === "0") {
        e.preventDefault();
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const zoomStyle = {
    transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
  };

  return (
    <div className="viewer-overlay preview-lightbox" role="dialog" aria-label={title}>
      <div className="viewer-top">
        <div className="viewer-top-title">{title}</div>
        <div className="viewer-top-actions">
          {actions}
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div
        className="viewer-stage preview-lightbox-stage"
        role="presentation"
        onClick={() => {
          if (movedRef.current) {
            movedRef.current = false;
            return;
          }
          onClose();
        }}
        onWheel={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setScale((s) => Math.min(8, Math.max(0.2, s * (e.deltaY < 0 ? 1.1 : 0.9))));
        }}
        onPointerDown={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("button, input, select, a")) return;
          // At 1x, leave native video controls alone; when zoomed, drag pans the frame.
          if (target.closest("video") && scale <= 1.01) return;
          e.stopPropagation();
          movedRef.current = false;
          dragRef.current = {
            originX: offset.x,
            originY: offset.y,
            startX: e.clientX,
            startY: e.clientY,
          };
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        }}
        onPointerMove={(e) => {
          const drag = dragRef.current;
          if (!drag) return;
          e.stopPropagation();
          const dx = e.clientX - drag.startX;
          const dy = e.clientY - drag.startY;
          if (Math.abs(dx) > 3 || Math.abs(dy) > 3) movedRef.current = true;
          setOffset({ x: drag.originX + dx, y: drag.originY + dy });
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
        onPointerCancel={() => {
          dragRef.current = null;
        }}
      >
        {isImage ? (
          <span
            className="preview-lightbox-media"
            style={zoomStyle}
            onClick={(e) => e.stopPropagation()}
          >
            <img src={url} alt={title} draggable={false} />
            {annotation ? (
              <span
                className="preview-lightbox-annotation"
                style={{
                  left: `${annotation.x * 100}%`,
                  top: `${annotation.y * 100}%`,
                  width: `${annotation.w * 100}%`,
                  height: `${annotation.h * 100}%`,
                }}
              >
                {annotation.label ? (
                  <span className="face-box-label">{annotation.label}</span>
                ) : null}
              </span>
            ) : null}
          </span>
        ) : (
          <div className="viewer-video-wrap preview-lightbox-video" onClick={(e) => e.stopPropagation()}>
            <div className="viewer-video-viewport">
              <div className="viewer-video-zoom" style={zoomStyle}>
                <video src={url} controls autoPlay playsInline />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
