import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  ALL_ADJUSTMENTS,
  ALL_EFFECTS,
  CROP_ASPECTS,
  PAINT_TOOLS,
  SELECTION_TOOLS,
  SHAPE_TOOLS,
  cropAspectRatio,
  emptyEditDocument,
  pushEditHistory,
  redoEdit,
  undoEdit,
  type AdjustmentId,
  type CropAspect,
  type EditDocument,
  type EditLayer,
  type EditToolId,
  type EffectId,
} from "@mediamaster/shared/browser";
import { clientApi } from "../api";

type DragState = {
  tool: EditToolId;
  startX: number;
  startY: number;
  points: Array<{ x: number; y: number }>;
};

function normFromEvent(
  e: React.PointerEvent,
  el: HTMLElement,
): { x: number; y: number } {
  const rect = el.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width))),
    y: Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height))),
  };
}

function paintStrokeDataUrl(
  points: Array<{ x: number; y: number }>,
  erase: boolean,
  color: string,
): string {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, 512, 512);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = erase ? 24 : 12;
  ctx.strokeStyle = erase ? "rgba(0,0,0,1)" : color;
  ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
  if (points.length) {
    ctx.beginPath();
    ctx.moveTo(points[0]!.x * 512, points[0]!.y * 512);
    for (const p of points.slice(1)) ctx.lineTo(p.x * 512, p.y * 512);
    ctx.stroke();
  }
  return canvas.toDataURL("image/png");
}

function selectionMaskDataUrl(
  tool: "rect" | "ellipse",
  a: { x: number; y: number },
  b: { x: number; y: number },
): string {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, 512, 512);
  ctx.fillStyle = "rgba(255,220,0,0.35)";
  ctx.strokeStyle = "rgba(255,200,0,0.9)";
  ctx.lineWidth = 2;
  const x = Math.min(a.x, b.x) * 512;
  const y = Math.min(a.y, b.y) * 512;
  const w = Math.abs(b.x - a.x) * 512;
  const h = Math.abs(b.y - a.y) * 512;
  if (tool === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  }
  return canvas.toDataURL("image/png");
}

export function EditorPage() {
  const { itemId } = useParams();
  const [doc, setDoc] = useState<EditDocument>(emptyEditDocument());
  const [showEdited, setShowEdited] = useState(true);
  const [catalogId, setCatalogId] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [exportFormat, setExportFormat] = useState<"jpeg" | "png" | "webp">("jpeg");
  const [exportQuality, setExportQuality] = useState(92);
  const [strokeColor, setStrokeColor] = useState("#ff4444");
  const [fillColor, setFillColor] = useState("rgba(255,68,68,0.25)");
  const [textValue, setTextValue] = useState("Text");
  const dragRef = useRef<DragState | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const commit = useCallback((fn: (d: EditDocument) => EditDocument) => {
    setDoc((prev) => pushEditHistory(fn(prev)));
  }, []);

  useEffect(() => {
    if (!itemId) return;
    void clientApi
      .itemDetail(itemId)
      .then((d) => {
        setCatalogId(d.catalogId);
        return clientApi.getEdit(itemId);
      })
      .then((e) => setDoc(e.document))
      .catch((e: Error) => setErr(e.message));
  }, [itemId]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        setDoc((d) => undoEdit(d));
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))
      ) {
        e.preventDefault();
        setDoc((d) => redoEdit(d));
      } else if (e.key === "?" || (e.shiftKey && e.key === "/")) {
        e.preventDefault();
        setShowShortcuts((v) => !v);
      } else if (e.key === "s" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        if (itemId) void clientApi.saveEdit(itemId, doc).then(() => setMsg("Saved edit project"));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc, itemId]);

  if (!itemId) {
    return (
      <p className="empty">
        Open the editor from an existing photo (Assumption Q39 — no blank canvas).{" "}
        <Link to="/browse">Browse</Link>
      </p>
    );
  }

  const mediaSrc = clientApi.mediaUrl(itemId, showEdited ? "edited" : "original");

  function addLayer(kind: "adjustment" | "effect", id: AdjustmentId | EffectId) {
    commit((d) => ({
      ...d,
      layers: [
        ...d.layers,
        kind === "adjustment"
          ? {
              id: crypto.randomUUID(),
              type: "adjustment",
              visible: true,
              opacity: 1,
              adjustment: id as AdjustmentId,
              amount: 0.5,
              params:
                id === "levels"
                  ? { black: 0.05, white: 0.95 }
                  : id === "curves"
                    ? { mid: 0.55 }
                    : undefined,
            }
          : {
              id: crypto.randomUUID(),
              type: "effect",
              visible: true,
              opacity: 1,
              effect: id as EffectId,
              amount: 0.5,
            },
      ],
    }));
  }

  function applyCropAspect(aspect: CropAspect) {
    commit((d) => {
      const ratio = cropAspectRatio(aspect);
      let crop = d.crop ?? { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
      if (ratio) {
        const h = Math.min(crop.height, crop.width / ratio);
        const w = h * ratio;
        crop = { ...crop, width: w, height: h };
      }
      return { ...d, cropAspect: aspect, crop };
    });
  }

  async function persist() {
    if (!itemId) return;
    await clientApi.saveEdit(itemId, doc);
    setMsg("Saved edit project (original untouched until export)");
  }

  function finishDrag(end: { x: number; y: number }) {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    const tool = drag.tool;
    const a = { x: drag.startX, y: drag.startY };
    const b = end;

    if (tool === "rect" || tool === "ellipse") {
      const dataUrl = selectionMaskDataUrl(tool, a, b);
      commit((d) => ({
        ...d,
        layers: [
          ...d.layers,
          {
            id: crypto.randomUUID(),
            type: "raster",
            visible: true,
            opacity: 1,
            blend: "normal",
            dataUrl,
          },
        ],
      }));
      return;
    }

    if (tool === "brush" || tool === "pencil" || tool === "eraser") {
      const pts = [...drag.points, b];
      const dataUrl = paintStrokeDataUrl(pts, tool === "eraser", strokeColor);
      commit((d) => ({
        ...d,
        layers: [
          ...d.layers,
          {
            id: crypto.randomUUID(),
            type: "raster",
            visible: true,
            opacity: 1,
            blend: "normal",
            dataUrl,
          },
        ],
      }));
      return;
    }

    if (tool.startsWith("shape-") || tool === "text") {
      const shape =
        tool === "shape-rect"
          ? "rect"
          : tool === "shape-ellipse"
            ? "ellipse"
            : tool === "shape-line"
              ? "line"
              : tool === "shape-freeform"
                ? "freeform"
                : "text";
      commit((d) => ({
        ...d,
        layers: [
          ...d.layers,
          {
            id: crypto.randomUUID(),
            type: "shape",
            visible: true,
            opacity: 1,
            shape,
            stroke: strokeColor,
            fill: shape === "line" ? "transparent" : fillColor,
            points: shape === "text" ? [a] : shape === "freeform" ? [...drag.points, b] : [a, b],
            text: shape === "text" ? textValue : undefined,
          },
        ],
      }));
    }
  }

  const tools: Array<{ title: string; ids: EditToolId[] }> = [
    { title: "Selection", ids: SELECTION_TOOLS },
    { title: "Paint", ids: PAINT_TOOLS },
    { title: "Shapes", ids: SHAPE_TOOLS },
    { title: "Crop", ids: ["crop"] },
  ];

  const exportOpts = { catalogId, format: exportFormat, quality: exportQuality };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-main">
          <h1 className="page-title">Editor</h1>
          <p className="page-sub">Nondestructive edits for the selected media.</p>
        </div>
        <div className="page-header-actions">
          <Link className="btn" to="/browse">
            Back
          </Link>
          <button type="button" className="btn" onClick={() => setShowEdited((v) => !v)}>
            {showEdited ? "Show original" : "Show edited"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={doc.historyIndex <= 0}
            onClick={() => setDoc(undoEdit(doc))}
          >
            Undo
          </button>
          <button
            type="button"
            className="btn"
            disabled={doc.historyIndex >= doc.history.length - 1}
            onClick={() => setDoc(redoEdit(doc))}
          >
            Redo
          </button>
          <button type="button" className="btn" onClick={() => setShowShortcuts((v) => !v)}>
            Shortcuts
          </button>
        </div>
      </div>
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      {msg ? <p style={{ color: "var(--ok)" }}>{msg}</p> : null}
      {showShortcuts ? (
        <div className="panel full" style={{ marginBottom: "1rem" }}>
          <h2 className="section-title">Editor shortcuts</h2>
          <ul style={{ fontSize: "0.9rem", margin: 0 }}>
            <li>Ctrl/Cmd+Z — Undo</li>
            <li>Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z — Redo</li>
            <li>Ctrl/Cmd+S — Save project</li>
            <li>? — Toggle this help</li>
            <li>Drag on preview — selection / paint / shapes (active tool)</li>
          </ul>
          <p className="helper-text">
            Oil, glow, and red-eye remain follow-ups when sharp cannot approximate them.
          </p>
        </div>
      ) : null}

      <div
        className="editor-layout"
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(180px, 220px) minmax(0, 1fr) minmax(240px, 320px)",
          gap: "1rem",
        }}
      >
        <div className="panel full">
          <h2 className="section-title">Tools</h2>
          {tools.map((group) => (
            <div key={group.title} style={{ marginBottom: "0.75rem" }}>
              <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>{group.title}</div>
              <div className="toolbar" style={{ flexWrap: "wrap" }}>
                {group.ids.map((id) => (
                  <button
                    key={id}
                    type="button"
                    className={`btn ${doc.activeTool === id ? "primary" : ""}`}
                    onClick={() => commit((d) => ({ ...d, activeTool: id }))}
                  >
                    {id}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <label>Stroke</label>
          <input type="color" value={strokeColor} onChange={(e) => setStrokeColor(e.target.value)} />
          <label>Fill</label>
          <input
            type="color"
            value={fillColor.startsWith("#") ? fillColor : "#ff4444"}
            onChange={(e) => setFillColor(e.target.value)}
          />
          <label>Text</label>
          <input value={textValue} onChange={(e) => setTextValue(e.target.value)} aria-label="Shape text" />
          <h3 style={{ fontSize: "0.85rem" }}>Crop aspect</h3>
          <div className="toolbar" style={{ flexWrap: "wrap" }}>
            {CROP_ASPECTS.map((a) => (
              <button
                key={a}
                type="button"
                className={`btn ${doc.cropAspect === a ? "primary" : ""}`}
                onClick={() => applyCropAspect(a)}
              >
                {a}
              </button>
            ))}
          </div>
        </div>

        <div
          className="panel"
          ref={overlayRef}
          style={{
            minHeight: 360,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            position: "relative",
            touchAction: "none",
            cursor: doc.activeTool === "move" ? "default" : "crosshair",
          }}
          onPointerDown={(e) => {
            if (doc.activeTool === "move" || doc.activeTool === "crop" || doc.activeTool === "picker")
              return;
            const el = e.currentTarget;
            const p = normFromEvent(e, el);
            dragRef.current = {
              tool: doc.activeTool,
              startX: p.x,
              startY: p.y,
              points: [p],
            };
            el.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const drag = dragRef.current;
            if (!drag) return;
            const p = normFromEvent(e, e.currentTarget);
            drag.points.push(p);
          }}
          onPointerUp={(e) => {
            if (!dragRef.current) return;
            finishDrag(normFromEvent(e, e.currentTarget));
          }}
        >
          <img
            src={mediaSrc}
            alt="Edit preview"
            draggable={false}
            style={{ maxWidth: "100%", maxHeight: 480, pointerEvents: "none" }}
          />
        </div>

        <div className="panel" style={{ maxHeight: "80vh", overflow: "auto" }}>
          <h2 style={{ fontSize: "0.95rem", marginTop: 0 }}>Transform</h2>
          <label>Rotate</label>
          <select
            value={doc.rotate}
            onChange={(e) =>
              commit((d) => ({ ...d, rotate: Number(e.target.value) as EditDocument["rotate"] }))
            }
          >
            {[0, 90, 180, 270].map((n) => (
              <option key={n} value={n}>
                {n}°
              </option>
            ))}
          </select>
          <label>Straighten (deg)</label>
          <input
            type="number"
            value={doc.straightenDeg}
            onChange={(e) => commit((d) => ({ ...d, straightenDeg: Number(e.target.value) }))}
          />
          <label>
            <input
              type="checkbox"
              checked={doc.flipH}
              onChange={(e) => commit((d) => ({ ...d, flipH: e.target.checked }))}
            />{" "}
            Flip H
          </label>
          <label>
            <input
              type="checkbox"
              checked={doc.flipV}
              onChange={(e) => commit((d) => ({ ...d, flipV: e.target.checked }))}
            />{" "}
            Flip V
          </label>
          <label>Crop (norm)</label>
          <button
            type="button"
            className="btn"
            onClick={() =>
              commit((d) => ({ ...d, crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 } }))
            }
          >
            Enable crop
          </button>
          <button type="button" className="btn" onClick={() => commit((d) => ({ ...d, crop: null }))}>
            Clear crop
          </button>
          <label>Resize W×H</label>
          <button type="button" className="btn primary" onClick={() => void persist()}>
            Save project
          </button>
          <input
            type="number"
            placeholder="width"
            value={doc.resizeWidth ?? ""}
            onChange={(e) =>
              commit((d) => ({ ...d, resizeWidth: e.target.value ? Number(e.target.value) : null }))
            }
          />
          <input
            type="number"
            placeholder="height"
            value={doc.resizeHeight ?? ""}
            onChange={(e) =>
              commit((d) => ({
                ...d,
                resizeHeight: e.target.value ? Number(e.target.value) : null,
              }))
            }
          />
          <label>Canvas W×H</label>
          <input
            type="number"
            value={doc.canvasWidth ?? ""}
            onChange={(e) =>
              commit((d) => ({ ...d, canvasWidth: e.target.value ? Number(e.target.value) : null }))
            }
          />
          <input
            type="number"
            value={doc.canvasHeight ?? ""}
            onChange={(e) =>
              commit((d) => ({
                ...d,
                canvasHeight: e.target.value ? Number(e.target.value) : null,
              }))
            }
          />

          <h3 style={{ fontSize: "0.9rem" }}>Adjustments</h3>
          {(["brightness", "contrast", "saturation", "hue"] as const).map((key) => (
            <div key={key}>
              <label>{key}</label>
              <input
                type="range"
                min={-1}
                max={1}
                step={0.05}
                value={doc.adjustments[key]}
                onChange={(e) =>
                  commit((d) => ({
                    ...d,
                    adjustments: { ...d.adjustments, [key]: Number(e.target.value) },
                  }))
                }
              />
            </div>
          ))}
          <div className="toolbar" style={{ flexWrap: "wrap" }}>
            {ALL_ADJUSTMENTS.filter(
              (a) => !["brightness", "contrast", "saturation", "hue"].includes(a),
            ).map((a) => (
              <button key={a} type="button" className="btn" onClick={() => addLayer("adjustment", a)}>
                + {a}
              </button>
            ))}
          </div>

          <h3 style={{ fontSize: "0.9rem" }}>Effects</h3>
          <div className="toolbar" style={{ flexWrap: "wrap" }}>
            {ALL_EFFECTS.slice(0, 12).map((e) => (
              <button key={e} type="button" className="btn" onClick={() => addLayer("effect", e)}>
                + {e}
              </button>
            ))}
          </div>

          <h3 style={{ fontSize: "0.9rem" }}>Layers ({doc.layers.length})</h3>
          <ul style={{ fontSize: "0.8rem" }}>
            {doc.layers.map((layer: EditLayer, idx) => (
              <li key={layer.id} className="toolbar">
                <label>
                  <input
                    type="checkbox"
                    checked={layer.visible}
                    onChange={(e) =>
                      commit((d) => {
                        const layers = [...d.layers];
                        layers[idx] = { ...layer, visible: e.target.checked };
                        return { ...d, layers };
                      })
                    }
                  />{" "}
                  {layer.type === "adjustment"
                    ? layer.adjustment
                    : layer.type === "effect"
                      ? layer.effect
                      : layer.type === "shape"
                        ? `shape:${layer.shape}`
                        : layer.type}
                </label>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={layer.opacity}
                  onChange={(e) =>
                    commit((d) => {
                      const layers = [...d.layers];
                      layers[idx] = { ...layer, opacity: Number(e.target.value) };
                      return { ...d, layers };
                    })
                  }
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    commit((d) => ({ ...d, layers: d.layers.filter((_, i) => i !== idx) }))
                  }
                >
                  ×
                </button>
              </li>
            ))}
          </ul>

          <h3 style={{ fontSize: "0.9rem" }}>Export</h3>
          <label>Format</label>
          <select
            value={exportFormat}
            onChange={(e) => setExportFormat(e.target.value as "jpeg" | "png" | "webp")}
            aria-label="Export format"
          >
            <option value="jpeg">JPG</option>
            <option value="png">PNG</option>
            <option value="webp">WebP</option>
          </select>
          <label>Quality</label>
          <input
            type="range"
            min={40}
            max={100}
            value={exportQuality}
            onChange={(e) => setExportQuality(Number(e.target.value))}
            aria-label="Export quality"
          />

          <div className="toolbar" style={{ marginTop: "0.75rem", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn"
              onClick={() => void clientApi.revertEdit(itemId).then(() => setDoc(emptyEditDocument()))}
            >
              Revert
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (!confirm("Overwrite original? A .bak will be written first.")) return;
                void clientApi
                  .exportEdit(itemId, { ...exportOpts, mode: "overwrite" })
                  .then(() => setMsg("Exported (overwrite)"));
              }}
            >
              Overwrite
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void clientApi
                  .exportEdit(itemId, { ...exportOpts, mode: "alongside" })
                  .then((r) => setMsg(`Alongside: ${r.path}`))
              }
            >
              Alongside
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void clientApi
                  .exportEdit(itemId, { ...exportOpts, mode: "download" })
                  .then((r) => setMsg(`Download: ${r.path}`))
              }
            >
              Download export
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
