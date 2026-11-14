import { useCallback, useEffect, useState } from "react";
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

export function EditorPage() {
  const { itemId } = useParams();
  const [doc, setDoc] = useState<EditDocument>(emptyEditDocument());
  const [showEdited, setShowEdited] = useState(true);
  const [catalogId, setCatalogId] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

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

  const tools: Array<{ title: string; ids: EditToolId[] }> = [
    { title: "Selection", ids: SELECTION_TOOLS },
    { title: "Paint", ids: PAINT_TOOLS },
    { title: "Shapes", ids: SHAPE_TOOLS },
    { title: "Crop", ids: ["crop"] },
  ];

  return (
    <div>
      <div className="toolbar">
        <h1 style={{ margin: 0, fontSize: "1.25rem" }}>Editor</h1>
        <Link className="btn" to="/browse">
          Back
        </Link>
        <button type="button" className="btn" onClick={() => setShowEdited((v) => !v)}>
          {showEdited ? "Show original" : "Show edited"}
        </button>
        <button type="button" className="btn" disabled={doc.historyIndex <= 0} onClick={() => setDoc(undoEdit(doc))}>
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
      </div>
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      {msg ? <p style={{ color: "var(--ok)" }}>{msg}</p> : null}

      <div style={{ display: "grid", gridTemplateColumns: "200px 1fr 300px", gap: "1rem" }}>
        <div className="panel">
          <h2 style={{ fontSize: "0.95rem", marginTop: 0 }}>Tools</h2>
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
          style={{ minHeight: 360, display: "flex", alignItems: "center", justifyContent: "center" }}
        >
          <img src={mediaSrc} alt="Edit preview" style={{ maxWidth: "100%", maxHeight: 480 }} />
        </div>

        <div className="panel" style={{ maxHeight: "80vh", overflow: "auto" }}>
          <h2 style={{ fontSize: "0.95rem", marginTop: 0 }}>Transform</h2>
          <label>Rotate</label>
          <select
            value={doc.rotate}
            onChange={(e) => commit((d) => ({ ...d, rotate: Number(e.target.value) as EditDocument["rotate"] }))}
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
          <button type="button" className="btn" onClick={() => commit((d) => ({ ...d, crop: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 } }))}>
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
              commit((d) => ({ ...d, resizeHeight: e.target.value ? Number(e.target.value) : null }))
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
              commit((d) => ({ ...d, canvasHeight: e.target.value ? Number(e.target.value) : null }))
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
            {ALL_ADJUSTMENTS.filter((a) => !["brightness", "contrast", "saturation", "hue"].includes(a)).map(
              (a) => (
                <button key={a} type="button" className="btn" onClick={() => addLayer("adjustment", a)}>
                  + {a}
                </button>
              ),
            )}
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
                  {layer.type === "adjustment" ? layer.adjustment : layer.type === "effect" ? layer.effect : layer.type}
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
                  onClick={() => commit((d) => ({ ...d, layers: d.layers.filter((_, i) => i !== idx) }))}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>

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
                  .exportEdit(itemId, { catalogId, mode: "overwrite" })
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
                  .exportEdit(itemId, { catalogId, mode: "alongside" })
                  .then((r) => setMsg(`Alongside: ${r.path}`))
              }
            >
              Alongside
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void clientApi.exportEditDownload(itemId, { catalogId }).then((r) => setMsg(`Download: ${r.path}`))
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