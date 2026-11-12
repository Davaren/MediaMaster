import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { emptyEditDocument, type EditDocument } from "@mediamaster/shared/browser";
import { clientApi } from "../api";

export function EditorPage() {
  const { itemId } = useParams();
  const [doc, setDoc] = useState<EditDocument>(emptyEditDocument());
  const [showEdited, setShowEdited] = useState(true);
  const [catalogId, setCatalogId] = useState<string>("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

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
      </div>
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      {msg ? <p style={{ color: "var(--ok)" }}>{msg}</p> : null}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 280px", gap: "1rem" }}>
        <div
          className="panel"
          style={{ minHeight: 360, display: "flex", alignItems: "center", justifyContent: "center" }}
        >
          <img src={mediaSrc} alt="Edit preview" style={{ maxWidth: "100%", maxHeight: 480 }} />
        </div>
        <div className="panel">
          <label>Rotate</label>
          <select
            value={doc.rotate}
            onChange={(e) => setDoc({ ...doc, rotate: Number(e.target.value) as EditDocument["rotate"] })}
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
            onChange={(e) => setDoc({ ...doc, straightenDeg: Number(e.target.value) })}
          />
          <label>
            <input
              type="checkbox"
              checked={doc.flipH}
              onChange={(e) => setDoc({ ...doc, flipH: e.target.checked })}
            />{" "}
            Flip H
          </label>
          <label>
            <input
              type="checkbox"
              checked={doc.flipV}
              onChange={(e) => setDoc({ ...doc, flipV: e.target.checked })}
            />{" "}
            Flip V
          </label>
          <label>Brightness (-1…1)</label>
          <input
            type="number"
            step="0.05"
            value={doc.adjustments.brightness}
            onChange={(e) =>
              setDoc({
                ...doc,
                adjustments: { ...doc.adjustments, brightness: Number(e.target.value) },
              })
            }
          />
          <label>Contrast</label>
          <input
            type="number"
            step="0.05"
            value={doc.adjustments.contrast}
            onChange={(e) =>
              setDoc({
                ...doc,
                adjustments: { ...doc.adjustments, contrast: Number(e.target.value) },
              })
            }
          />
          <label>Saturation</label>
          <input
            type="number"
            step="0.05"
            value={doc.adjustments.saturation}
            onChange={(e) =>
              setDoc({
                ...doc,
                adjustments: { ...doc.adjustments, saturation: Number(e.target.value) },
              })
            }
          />
          <div className="toolbar" style={{ marginTop: "0.75rem" }}>
            <button
              type="button"
              className="btn primary"
              onClick={() =>
                void clientApi
                  .saveEdit(itemId, doc)
                  .then(() => setMsg("Saved edit project"))
                  .catch((e: Error) => setErr(e.message))
              }
            >
              Save
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void clientApi.revertEdit(itemId).then(() => {
                  setDoc(emptyEditDocument());
                  setMsg("Reverted");
                })
              }
            >
              Revert
            </button>
          </div>
          <div className="toolbar">
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (!confirm("Overwrite original? A .bak will be written first.")) return;
                void clientApi
                  .exportEdit(itemId, { catalogId, mode: "overwrite" })
                  .then(() => setMsg("Exported (overwrite)"))
                  .catch((e: Error) => setErr(e.message));
              }}
            >
              Export overwrite
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void clientApi
                  .exportEdit(itemId, { catalogId, mode: "alongside" })
                  .then((r) => setMsg(`Exported alongside: ${r.path}`))
                  .catch((e: Error) => setErr(e.message))
              }
            >
              Export alongside
            </button>
          </div>
          <div className="toolbar">
            <button
              type="button"
              className="btn"
              onClick={() =>
                void clientApi
                  .rotateItem(itemId, { catalogId, degrees: 90 })
                  .then(() => setMsg("Rotated file 90°"))
              }
            >
              Rotate file 90°
            </button>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void clientApi
                  .repairItem(itemId, { catalogId })
                  .then((r) => setMsg(r.ok ? "Repaired" : r.message || "Repair failed"))
              }
            >
              Repair
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
