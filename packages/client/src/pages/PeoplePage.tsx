import { useEffect, useState } from "react";
import { clientApi } from "../api";
import { useApp } from "../state";

type Sheet = {
  id: string;
  personId: string;
  label: string;
  era: string | null;
  active: boolean;
  slots: Array<{ id: string; label: string; faceId?: string | null; fileId?: string | null }>;
  createdAt: number;
};

export function PeoplePage() {
  const { messages, locations } = useApp();
  const [people, setPeople] = useState<Array<{ id: string; name: string; photoCount: number }>>([]);
  const [name, setName] = useState("");
  const [faces, setFaces] = useState<Array<{ id: string; fileId: string; status: string; personId: string | null }>>([]);
  const [assignPersonByFace, setAssignPersonByFace] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<"people" | "review" | "sheets">("people");
  const [reviewFilter, setReviewFilter] = useState("unassigned");
  const [selectedPerson, setSelectedPerson] = useState<string>("");
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [sheetLabel, setSheetLabel] = useState("Reference");
  const [sheetEra, setSheetEra] = useState("");
  const [locationId, setLocationId] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  async function reload() {
    try {
      setPeople((await clientApi.people()).people);
      setFaces((await clientApi.reviewFaces(reviewFilter)).faces);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Failed to load people");
    }
  }

  async function loadSheets(personId: string) {
    if (!personId) return;
    try {
      const r = await clientApi.characterSheets(personId);
      setSheets(r.sheets);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Failed to load sheets");
    }
  }

  useEffect(() => {
    void reload();
  }, [reviewFilter]);

  useEffect(() => {
    if (!locationId && locations[0]?.id) setLocationId(locations[0].id);
  }, [locations, locationId]);

  useEffect(() => {
    if (selectedPerson) void loadSheets(selectedPerson);
  }, [selectedPerson]);

  return (
    <div>
      <div className="toolbar">
        <h1 style={{ margin: 0, fontSize: "1.25rem" }}>{messages.people}</h1>
        <button type="button" className={`btn ${tab === "people" ? "primary" : ""}`} onClick={() => setTab("people")}>
          People
        </button>
        <button type="button" className={`btn ${tab === "review" ? "primary" : ""}`} onClick={() => setTab("review")}>
          Review
        </button>
        <button type="button" className={`btn ${tab === "sheets" ? "primary" : ""}`} onClick={() => setTab("sheets")}>
          Character sheets
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={() =>
            void clientApi.analyze({ steps: { faces: true, embeddings: true, tags: true } }).then((r) => {
              setMsg(`Analysis started: ${r.task.id}`);
            })
          }
        >
          Analyze library
        </button>
      </div>
      {msg ? <p style={{ color: "var(--ok)" }}>{msg}</p> : null}

      {tab === "people" ? (
        <section className="panel">
          <div className="toolbar">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="New person"
              aria-label="New person name"
            />
            <button
              type="button"
              className="btn primary"
              onClick={() =>
                void clientApi.createPerson(name || "Person").then(() => {
                  setName("");
                  return reload();
                })
              }
            >
              Create person
            </button>
          </div>
          {!people.length ? (
            <p className="empty">No people yet. Run analysis or create a person.</p>
          ) : (
            <ul>
              {people.map((p) => (
                <li key={p.id} className="toolbar">
                  <strong>{p.name}</strong>
                  <span style={{ color: "var(--muted)" }}>{p.photoCount} faces</span>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setSelectedPerson(p.id);
                      setTab("sheets");
                    }}
                  >
                    Sheets
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const next = prompt("Rename person", p.name);
                      if (!next) return;
                      void clientApi.patchPerson(p.id, { name: next }).then(reload);
                    }}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className="btn danger"
                    onClick={() => {
                      if (!confirm(`Delete ${p.name}?`)) return;
                      void clientApi.deletePerson(p.id).then(reload);
                    }}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : tab === "review" ? (
        <section className="panel">
          <div className="toolbar">
            {(["all", "unassigned", "suggested", "uncertain"] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`btn ${reviewFilter === f ? "primary" : ""}`}
                onClick={() => setReviewFilter(f)}
              >
                {f}
              </button>
            ))}
            <button
              type="button"
              className="btn"
              onClick={() =>
                void clientApi.analyze({ autoAssignPreview: true }).then(() => setMsg("Auto-assign preview queued"))
              }
            >
              Auto-assign preview
            </button>
          </div>
          {!faces.length ? (
            <p className="empty">No faces in this review filter. Run Analyze to detect faces.</p>
          ) : (
            <ul>
              {faces.map((f) => {
                const selected =
                  assignPersonByFace[f.id] ?? f.personId ?? people[0]?.id ?? "";
                const assignedPersonId = f.personId;
                return (
                  <li key={f.id} className="toolbar" style={{ flexWrap: "wrap", marginBottom: 8 }}>
                    <span>
                      {f.id.slice(0, 8)} · file {f.fileId.slice(0, 8)} · {f.status}
                      {assignedPersonId
                        ? ` · ${people.find((p) => p.id === assignedPersonId)?.name ?? assignedPersonId.slice(0, 8)}`
                        : ""}
                    </span>
                    <select
                      value={selected}
                      onChange={(e) =>
                        setAssignPersonByFace((prev) => ({ ...prev, [f.id]: e.target.value }))
                      }
                      aria-label={`Assign person for face ${f.id.slice(0, 8)}`}
                    >
                      <option value="">Choose person…</option>
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={!selected}
                      onClick={() =>
                        void clientApi.assignFacePerson(f.id, selected).then(() => {
                          setMsg("Face assigned");
                          return reload();
                        })
                      }
                    >
                      Assign
                    </button>
                    {assignedPersonId ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          void clientApi.rejectFacePerson(f.id, assignedPersonId).then(() => {
                            setMsg("Marked as not this person");
                            return reload();
                          })
                        }
                      >
                        Not this person
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <section className="panel">
          <div className="toolbar">
            <select value={selectedPerson} onChange={(e) => setSelectedPerson(e.target.value)} aria-label="Person">
              <option value="">Select person</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select value={locationId} onChange={(e) => setLocationId(e.target.value)} aria-label="Catalog location">
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
            <input value={sheetLabel} onChange={(e) => setSheetLabel(e.target.value)} placeholder="Sheet label" />
            <input value={sheetEra} onChange={(e) => setSheetEra(e.target.value)} placeholder="Era (e.g. 1990s)" />
            <button
              type="button"
              className="btn primary"
              disabled={!selectedPerson}
              onClick={() =>
                void clientApi
                  .characterSheetAction(selectedPerson, {
                    action: "create",
                    label: sheetLabel,
                    era: sheetEra || null,
                    locationId,
                  })
                  .then(() => loadSheets(selectedPerson))
              }
            >
              New sheet
            </button>
          </div>
          {!selectedPerson ? (
            <p className="empty">Choose a person to manage character reference sheets.</p>
          ) : !sheets.length ? (
            <p className="empty">No character sheets yet.</p>
          ) : (
            <ul>
              {sheets.map((s) => (
                <li key={s.id} style={{ marginBottom: "1rem", borderBottom: "1px solid var(--border)" }}>
                  <div className="toolbar">
                    <strong>
                      {s.label}
                      {s.era ? ` · ${s.era}` : ""}
                      {s.active ? " (active)" : ""}
                    </strong>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void clientApi
                          .characterSheetAction(selectedPerson, {
                            action: "patch",
                            sheetId: s.id,
                            locationId,
                            patch: { active: true },
                          })
                          .then(() => loadSheets(selectedPerson))
                      }
                    >
                      Set active
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void clientApi
                          .characterSheetAction(selectedPerson, {
                            action: "auto-build",
                            sheetId: s.id,
                            locationId,
                          })
                          .then(() => {
                            setMsg("Slots auto-filled from assigned faces");
                            return loadSheets(selectedPerson);
                          })
                      }
                    >
                      Auto-build slots
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() =>
                        void clientApi
                          .characterSheetAction(selectedPerson, {
                            action: "export",
                            sheetId: s.id,
                            locationId,
                          })
                          .then((r) => setMsg(`Exported PNG: ${(r as { path: string }).path}`))
                      }
                    >
                      Export PNG
                    </button>
                  </div>
                  <ul style={{ fontSize: "0.85rem", columns: 2 }}>
                    {s.slots.map((slot) => (
                      <li key={slot.id}>
                        {slot.label}
                        {slot.faceId ? ` · face ${slot.faceId.slice(0, 8)}` : " · empty"}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}