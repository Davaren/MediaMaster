import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { clientApi } from "../api";

/**
 * Side-by-side compare for two or more photos. Synced zoom; Left/Right swap focus pane.
 * Escape returns to browse. No new media bytes.
 */
export function ComparePage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const ids = useMemo(
    () =>
      (params.get("ids") || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    [params],
  );
  const [focus, setFocus] = useState(0);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragging = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setFocus(0);
    setScale(1);
    setOffset({ x: 0, y: 0 });
  }, [ids.join(",")]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        e.preventDefault();
        navigate(-1);
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setFocus((f) => (f - 1 + ids.length) % ids.length);
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        setFocus((f) => (f + 1) % ids.length);
      }
      if (e.key === "+" || e.key === "=") setScale((s) => Math.min(8, s * 1.2));
      if (e.key === "-") setScale((s) => Math.max(0.2, s / 1.2));
      if (e.key === "0") {
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ids.length, navigate]);

  if (ids.length < 2) {
    return (
      <div className="empty-state">
        <h2>Compare</h2>
        <p>Select at least two photos to compare.</p>
        <Link className="btn" to="/browse">
          Back to browse
        </Link>
      </div>
    );
  }

  const panes = ids.slice(0, 4);

  return (
    <div className="compare-page" role="dialog" aria-label="Compare photos">
      <div className="page-header">
        <div className="page-header-main">
          <h1 className="page-title">Compare</h1>
          <p className="page-sub">
            Focus pane {focus + 1}/{panes.length} · zoom {scale.toFixed(1)}x · ←/→ swap · Esc back
          </p>
        </div>
        <div className="page-header-actions">
          <button type="button" className="btn" onClick={() => setScale((s) => Math.min(8, s * 1.2))}>
            Zoom in
          </button>
          <button type="button" className="btn" onClick={() => setScale((s) => Math.max(0.2, s / 1.2))}>
            Zoom out
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setScale(1);
              setOffset({ x: 0, y: 0 });
            }}
          >
            Reset
          </button>
          <button type="button" className="btn" onClick={() => navigate(-1)}>
            Close
          </button>
        </div>
      </div>
      <div
        className="compare-grid"
        style={{
          display: "grid",
          gridTemplateColumns: panes.length === 2 ? "1fr 1fr" : "1fr 1fr",
          gridTemplateRows: panes.length > 2 ? "1fr 1fr" : "1fr",
          gap: 4,
          height: "calc(100vh - 8rem)",
          minHeight: 320,
        }}
      >
        {panes.map((id, i) => (
          <div
            key={id}
            role="button"
            tabIndex={0}
            aria-label={`Compare pane ${i + 1}${i === focus ? " (focused)" : ""}`}
            aria-pressed={i === focus}
            onClick={() => setFocus(i)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setFocus(i);
              }
            }}
            onWheel={(e) => {
              e.preventDefault();
              setScale((s) => Math.min(8, Math.max(0.2, s * (e.deltaY < 0 ? 1.1 : 0.9))));
            }}
            onPointerDown={(e) => {
              setFocus(i);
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
            style={{
              overflow: "hidden",
              background: "var(--bg-elev)",
              border: i === focus ? "2px solid var(--accent)" : "2px solid var(--border)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "grab",
            }}
          >
            <img
              src={clientApi.mediaUrl(id, "original")}
              alt={`Compare ${id}`}
              draggable={false}
              style={{
                maxWidth: "100%",
                maxHeight: "100%",
                transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
                transformOrigin: "center center",
                pointerEvents: "none",
              }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
