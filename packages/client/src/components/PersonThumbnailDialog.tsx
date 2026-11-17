import { useEffect, useMemo, useState } from "react";
import { clientApi } from "../api";

export type PersonFaceOption = {
  faceId: string;
  fileId: string;
  catalogId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  score: number | null;
  isThumbnail: boolean;
};

type PersonRef = {
  id: string;
  name: string;
  thumbnailFaceId?: string | null;
};

type Props = {
  person: PersonRef;
  onClose: () => void;
  /** Called after the user picks a face — parent confirms crop / saves avatar. */
  onPickFace: (face: PersonFaceOption) => void;
};

export function PersonThumbnailDialog({ person, onClose, onPickFace }: Props) {
  const [faces, setFaces] = useState<PersonFaceOption[]>([]);
  const [thumbnailFaceId, setThumbnailFaceId] = useState<string | null>(
    person.thumbnailFaceId ?? null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const currentRepFaceId = person.thumbnailFaceId ?? thumbnailFaceId;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void clientApi
      .personFaces(person.id)
      .then((summary) => {
        if (cancelled) return;
        setFaces(summary.faces ?? []);
        setThumbnailFaceId(summary.thumbnailFaceId);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [person.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const adjustFace = useMemo(() => {
    if (!currentRepFaceId) return null;
    return faces.find((f) => f.faceId === currentRepFaceId) ?? null;
  }, [currentRepFaceId, faces]);

  return (
    <div
      className="modal-backdrop person-thumbnail-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="person-thumbnail-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="panel person-thumbnail-dialog">
        <h2 id="person-thumbnail-title" className="section-title">
          Choose thumbnail for {person.name}
        </h2>
        <p className="helper-text">
          Pick a face, then confirm the portrait crop before applying.
        </p>

        {adjustFace ? (
          <div className="person-thumbnail-adjust-row">
            <button
              type="button"
              className="btn"
              disabled={loading}
              onClick={() => onPickFace(adjustFace)}
            >
              Adjust framing for current thumbnail
            </button>
          </div>
        ) : null}

        {loading ? (
          <p className="muted">Loading faces…</p>
        ) : faces.length === 0 ? (
          <p className="muted">No face thumbnails available for this person.</p>
        ) : (
          <div className="person-thumbnail-grid" role="listbox" aria-label="Face thumbnails">
            {faces.map((face) => {
              const selected = face.faceId === currentRepFaceId;
              return (
                <button
                  key={face.faceId}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`person-thumbnail-option${selected ? " selected" : ""}`}
                  title={selected ? "Current thumbnail — click to adjust crop" : "Use as thumbnail"}
                  onClick={() => onPickFace(face)}
                >
                  <img
                    className="person-thumbnail-face"
                    src={clientApi.faceCropUrl(face.faceId)}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                  {selected ? <span className="person-thumbnail-check">✓</span> : null}
                </button>
              );
            })}
          </div>
        )}

        {error ? <p className="face-assign-error">{error}</p> : null}

        <div className="toolbar">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
