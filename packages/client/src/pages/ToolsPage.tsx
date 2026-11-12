import { useEffect, useState } from "react";
import { useApp } from "../state";
import { clientApi } from "../api";

export function ToolsPage() {
  const { locations } = useApp();
  const [locationId, setLocationId] = useState("");
  useEffect(() => {
    if (!locationId && locations[0]?.id) setLocationId(locations[0].id);
  }, [locations, locationId]);
  const [dupGroups, setDupGroups] = useState<
    Array<{ id: string; kind: string; fileIds: string[]; keeperId: string | null }>
  >([]);
  const [plan, setPlan] = useState<{ items: Array<{ fromRelative: string; toRelative: string }> } | null>(
    null,
  );
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const loc = locationId || locations[0]?.id || "";

  return (
    <div>
      <h1 style={{ fontSize: "1.25rem" }}>Tools</h1>
      <div className="toolbar">
        <select
          aria-label="Location"
          value={loc}
          onChange={(e) => setLocationId(e.target.value)}
        >
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
      </div>
      {err ? <p style={{ color: "var(--danger)" }}>{err}</p> : null}
      {msg ? <p style={{ color: "var(--ok)" }}>{msg}</p> : null}

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1rem" }}>Duplicates</h2>
        <button
          type="button"
          className="btn primary"
          disabled={!loc}
          onClick={() =>
            void clientApi
              .scanDuplicates(loc)
              .then((r) => {
                setDupGroups(r.groups);
                setMsg(`${r.groups.length} exact duplicate group(s)`);
              })
              .catch((e: Error) => setErr(e.message))
          }
        >
          Scan exact duplicates
        </button>
        <ul>
          {dupGroups.map((g) => (
            <li key={g.id}>
              {g.kind}: {g.fileIds.length} files · keeper {g.keeperId?.slice(0, 8)}
              <button
                type="button"
                className="btn danger"
                style={{ marginLeft: 8 }}
                onClick={() => {
                  if (!confirm("Move non-keepers to Recently deleted?")) return;
                  const trashIds = g.fileIds.filter((id) => id !== g.keeperId);
                  void clientApi.trash(trashIds).then(() => setMsg(`Trashed ${trashIds.length}`));
                }}
              >
                Trash extras
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1rem" }}>Organize (by mtime folders)</h2>
        <button
          type="button"
          className="btn"
          disabled={!loc}
          onClick={() =>
            void clientApi
              .organizePlan(loc, "year-month")
              .then((r) => {
                setPlan(r.plan);
                setMsg(`Plan: ${r.plan.items.length} moves`);
              })
              .catch((e: Error) => setErr(e.message))
          }
        >
          Preview year-month plan
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!loc || !plan}
          onClick={() => {
            if (!confirm("Apply organize plan? Shared files will move.")) return;
            void clientApi
              .organizeApply(loc, plan!)
              .then((r) => setMsg(`Moved ${r.moved}; errors ${r.errors.length}`))
              .catch((e: Error) => setErr(e.message));
          }}
        >
          Apply plan
        </button>
        {plan ? (
          <pre style={{ fontSize: "0.75rem", maxHeight: 200, overflow: "auto" }}>
            {plan.items
              .slice(0, 40)
              .map((i) => `${i.fromRelative} → ${i.toRelative}`)
              .join("\n")}
            {plan.items.length > 40 ? `\n… +${plan.items.length - 40} more` : ""}
          </pre>
        ) : null}
      </section>

      <section className="panel">
        <h2 style={{ fontSize: "1rem" }}>Library export</h2>
        <button
          type="button"
          className="btn primary"
          disabled={!loc}
          onClick={() =>
            void clientApi
              .exportLibrary(loc)
              .then((r) =>
                setMsg(
                  `Exported ${r.fileCount} files (${r.deduped} deduped) → ${r.outDir}`,
                ),
              )
              .catch((e: Error) => setErr(e.message))
          }
        >
          Export library (index.html + media)
        </button>
      </section>
    </div>
  );
}
