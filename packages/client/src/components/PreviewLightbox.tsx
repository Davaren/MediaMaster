import { useEffect, type ReactNode } from "react";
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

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
      <button
        type="button"
        className="viewer-stage preview-lightbox-stage"
        aria-label="Close preview"
        onClick={onClose}
      >
        {isImage ? (
          <span className="preview-lightbox-media" onClick={(e) => e.stopPropagation()}>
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
          <video
            src={url}
            controls
            autoPlay
            onClick={(e) => e.stopPropagation()}
          />
        )}
      </button>
    </div>
  );
}
