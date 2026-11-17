import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { ItemSummary } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useAssistant } from "../assistantSession";
import { FaceAssignDialog } from "../components/FaceAssignDialog";
import { PersonAvatar } from "../components/PersonAvatar";
import {
  PersonThumbnailDialog,
  type PersonFaceOption,
} from "../components/PersonThumbnailDialog";
import { PreviewLightbox } from "../components/PreviewLightbox";
import { useApp } from "../state";

const PERSON_PHOTO_PREVIEW_LIMIT = 48;

type PersonRow = {
  id: string;
  name: string;
  photoCount: number;
  thumbnailFaceId?: string | null;
  hasAvatar?: boolean;
};

type SimilarFaceHit = {
  faceId: string;
  fileId: string;
  score: number;
  bucket: "unmatched" | "mismatched";
  status: string;
  personId: string | null;
  personName: string | null;
};

type PeopleSort = "name" | "photos";

type Sheet = {
  id: string;
  personId: string;
  label: string;
  era: string | null;
  active: boolean;
  slots: Array<{ id: string; label: string; faceId?: string | null; fileId?: string | null }>;
  createdAt: number;
};

type ReviewFace = {
  id: string;
  fileId: string;
  catalogId: string;
  status: string;
  personId: string | null;
  personName: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  score: number | null;
  source: "onnx" | "stub";
};

type AvatarFaceRef = {
  id: string;
  fileId: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

/** Show a bit more context than a tight face fill so people are easier to recognize. */
const FACE_CROP_PAD = 1.45;

function FaceCrop({
  face,
  size = 72,
  onOpen,
}: {
  face: AvatarFaceRef;
  size?: number;
  onOpen?: () => void;
}) {
  const url = clientApi.mediaUrl(face.fileId, "preview");
  const fw = Math.max(0.05, face.w || 0.3);
  const fh = Math.max(0.05, face.h || 0.4);
  const w = Math.min(1, fw * FACE_CROP_PAD);
  const h = Math.min(1, fh * FACE_CROP_PAD);
  const scale = Math.max(1 / w, 1 / h);
  const cx = face.x + fw / 2;
  const cy = face.y + fh / 2;
  const left = ((0.5 - cx) * scale + 0.5) * 100;
  const top = ((0.5 - cy) * scale + 0.5) * 100;
  return (
    <button
      type="button"
      className="review-face-thumb"
      title="Double-click to view full image"
      aria-label="Face thumbnail — double-click to view full image"
      onDoubleClick={(e) => {
        e.preventDefault();
        onOpen?.();
      }}
      style={{
        width: size,
        height: size,
        overflow: "hidden",
        background: "var(--panel-2, #1a1e28)",
        flexShrink: 0,
        position: "relative",
      }}
    >
      <img
        src={url}
        alt=""
        style={{
          position: "absolute",
          width: `${scale * 100}%`,
          height: `${scale * 100}%`,
          left: `${left}%`,
          top: `${top}%`,
          transform: "translate(-50%, -50%)",
          objectFit: "cover",
          maxWidth: "none",
          pointerEvents: "none",
        }}
      />
    </button>
  );
}

function toAvatarFaceRef(face: ReviewFace | PersonFaceOption): AvatarFaceRef {
  if ("faceId" in face) {
    return {
      id: face.faceId,
      fileId: face.fileId,
      x: face.x,
      y: face.y,
      w: face.w,
      h: face.h,
    };
  }
  return {
    id: face.id,
    fileId: face.fileId,
    x: face.x,
    y: face.y,
    w: face.w,
    h: face.h,
  };
}

export function PeoplePage() {
  const { messages, locations } = useApp();
  const navigate = useNavigate();
  const { requestBrowse } = useAssistant();
  const [people, setPeople] = useState<PersonRow[]>([]);
  const [name, setName] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [peopleSearch, setPeopleSearch] = useState("");
  const [peopleSort, setPeopleSort] = useState<PeopleSort>("photos");
  const [faces, setFaces] = useState<ReviewFace[]>([]);
  const [savingFaceId, setSavingFaceId] = useState<string | null>(null);
  const [settingAvatarFaceId, setSettingAvatarFaceId] = useState<string | null>(null);
  const [thumbnailOpen, setThumbnailOpen] = useState(false);
  const [avatarCrop, setAvatarCrop] = useState<{
    face: AvatarFaceRef;
    personId: string;
    personName: string;
  } | null>(null);
  const [lightboxPersonFaces, setLightboxPersonFaces] = useState<
    Array<{
      id: string;
      fileId: string;
      x: number;
      y: number;
      w: number;
      h: number;
      isThumbnail: boolean;
    }>
  >([]);
  const [lightboxAvatarBusy, setLightboxAvatarBusy] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState("");
  const [showSimilar, setShowSimilar] = useState(false);
  const [similarFaces, setSimilarFaces] = useState<SimilarFaceHit[]>([]);
  const [similarLoading, setSimilarLoading] = useState(false);
  const [similarAssigningId, setSimilarAssigningId] = useState<string | null>(null);
  const [tab, setTab] = useState<"people" | "review" | "sheets">("people");
  const [reviewTab, setReviewTab] = useState<"faces" | "tags">("faces");
  const [reviewFilter, setReviewFilter] = useState("unassigned");
  const [selectedPerson, setSelectedPerson] = useState<string>("");
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [sheetLabel, setSheetLabel] = useState("Reference");
  const [sheetEra, setSheetEra] = useState("");
  const [locationId, setLocationId] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [likenessPreset, setLikenessPreset] = useState<"strict" | "balanced" | "lenient">("balanced");
  const [includeCaptions, setIncludeCaptions] = useState(false);
  const [badge, setBadge] = useState({ faces: 0, tags: 0 });
  const [pendingTags, setPendingTags] = useState<
    Array<{ fileId: string; tag: string; confidence: number | null }>
  >([]);
  const [lightboxFace, setLightboxFace] = useState<ReviewFace | null>(null);
  const [assignFace, setAssignFace] = useState<ReviewFace | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<ItemSummary | null>(null);
  const [personPhotos, setPersonPhotos] = useState<ItemSummary[]>([]);
  const [personPhotoTotal, setPersonPhotoTotal] = useState(0);
  const [personPhotosLoading, setPersonPhotosLoading] = useState(false);
  const [editingPersonId, setEditingPersonId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [savingPersonId, setSavingPersonId] = useState<string | null>(null);

  function applyPeopleList(nextPeople: PersonRow[]) {
    setPeople(nextPeople);
    setSelectedPerson((prev) => {
      if (prev && nextPeople.some((p) => p.id === prev)) return prev;
      return nextPeople[0]?.id ?? "";
    });
  }

  async function loadPeople() {
    const peopleRes = await clientApi.people();
    applyPeopleList(peopleRes.people);
  }

  async function loadSimilarFaces(personId: string) {
    setSimilarLoading(true);
    try {
      const res = await clientApi.personSimilarFaces(personId, { limit: 50 });
      setSimilarFaces(res.faces);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not load similar faces");
      setSimilarFaces([]);
    } finally {
      setSimilarLoading(false);
    }
  }

  async function loadBadge() {
    const badgeRes = await clientApi.reviewBadge();
    setBadge(badgeRes);
  }

  async function loadReviewPayload() {
    const [facesRes, tagsRes, badgeRes] = await Promise.all([
      clientApi.reviewFaces(reviewFilter),
      clientApi.suggestedTags(),
      clientApi.reviewBadge(),
    ]);
    setFaces(facesRes.faces);
    setPendingTags(tagsRes.tags);
    setBadge(badgeRes);
  }

  /** Full refresh: people always; review faces/tags only on Review tab. Badge is separate. */
  async function reload() {
    try {
      if (tab === "review") {
        await Promise.all([loadPeople(), loadReviewPayload()]);
      } else {
        await loadPeople();
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Failed to load people");
    }
  }

  /** After people-tab mutations that change membership/counts without review UI open. */
  async function refreshPeopleQuiet() {
    try {
      await loadPeople();
      void loadBadge().catch(() => undefined);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Failed to load people");
    }
  }

  async function assignReviewFace(faceId: string, personId: string, label: string) {
    setSavingFaceId(faceId);
    try {
      await clientApi.assignFacePerson(faceId, personId);
      setMsg(label);
      const personName = people.find((p) => p.id === personId)?.name ?? null;
      // Drop confirmed faces from review queues immediately so the row doesn't linger
      // while reload() refetches (that was causing the list to jump/flicker).
      setFaces((prev) => {
        if (reviewFilter === "all") {
          return prev.map((f) =>
            f.id === faceId
              ? { ...f, status: "assigned", personId, personName: personName ?? f.personName, score: null }
              : f,
          );
        }
        return prev.filter((f) => f.id !== faceId);
      });
      void loadBadge().catch(() => undefined);
      void reload();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Assign failed");
    } finally {
      setSavingFaceId(null);
    }
  }

  function openAvatarCrop(opts: {
    face: AvatarFaceRef;
    personId: string;
    personName: string;
  }) {
    setThumbnailOpen(false);
    setAvatarCrop(opts);
  }

  async function confirmAvatarCrop() {
    if (!avatarCrop) return;
    const { face, personId, personName } = avatarCrop;
    setSettingAvatarFaceId(face.id);
    try {
      await clientApi.setPersonAvatar(personId, face.id);
      setMsg(`Set cropped face as ${personName}'s avatar`);
      setAvatarCrop(null);
      setPeople((prev) =>
        prev.map((p) =>
          p.id === personId ? { ...p, thumbnailFaceId: face.id, hasAvatar: true } : p,
        ),
      );
      void loadBadge().catch(() => undefined);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not set avatar");
    } finally {
      setSettingAvatarFaceId(null);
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

  const filteredPeople = useMemo(() => {
    const q = peopleSearch.trim().toLowerCase();
    let list = q ? people.filter((p) => p.name.toLowerCase().includes(q)) : [...people];
    if (peopleSort === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else {
      list.sort((a, b) => b.photoCount - a.photoCount || a.name.localeCompare(b.name));
    }
    return list;
  }, [people, peopleSearch, peopleSort]);

  const unnamedCount = useMemo(
    () => people.filter((p) => /^Unnamed(?:\s+\d+)?$/i.test(p.name.trim())).length,
    [people],
  );

  const selectedPersonRow = useMemo(
    () => people.find((p) => p.id === selectedPerson) ?? null,
    [people, selectedPerson],
  );

  async function setAvatarFromLightboxFace(faceId: string) {
    if (!selectedPersonRow || lightboxAvatarBusy) return;
    if (faceId === selectedPersonRow.thumbnailFaceId) return;
    setLightboxAvatarBusy(true);
    try {
      await clientApi.setPersonAvatar(selectedPersonRow.id, faceId);
      setMsg(`Set face as ${selectedPersonRow.name}'s avatar`);
      setPeople((prev) =>
        prev.map((p) =>
          p.id === selectedPersonRow.id
            ? { ...p, thumbnailFaceId: faceId, hasAvatar: true }
            : p,
        ),
      );
      setLightboxPersonFaces((prev) =>
        prev.map((f) => ({ ...f, isThumbnail: f.id === faceId })),
      );
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not set avatar");
    } finally {
      setLightboxAvatarBusy(false);
    }
  }

  function startEditPersonName(person: { id: string; name: string }) {
    setEditingPersonId(person.id);
    setEditingName(person.name);
  }

  function cancelEditPersonName() {
    setEditingPersonId(null);
    setEditingName("");
  }

  async function savePersonName(personId: string) {
    const next = editingName.trim();
    if (!next) {
      setMsg("Name cannot be empty");
      return;
    }
    const current = people.find((p) => p.id === personId)?.name;
    if (current && next === current) {
      cancelEditPersonName();
      return;
    }
    setSavingPersonId(personId);
    try {
      await clientApi.patchPerson(personId, { name: next });
      setMsg(`Renamed to ${next}`);
      cancelEditPersonName();
      setPeople((prev) => prev.map((p) => (p.id === personId ? { ...p, name: next } : p)));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Rename failed");
    } finally {
      setSavingPersonId(null);
    }
  }

  useEffect(() => {
    void reload();
  }, [reviewFilter, tab]);

  // Badge is for the Review tab label / CTA — do not block people list first paint.
  useEffect(() => {
    void loadBadge().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!locationId && locations[0]?.id) setLocationId(locations[0].id);
  }, [locations, locationId]);

  useEffect(() => {
    if (tab === "sheets" && selectedPerson) void loadSheets(selectedPerson);
  }, [tab, selectedPerson]);

  useEffect(() => {
    setThumbnailOpen(false);
    setLightboxPhoto(null);
    setLightboxPersonFaces([]);
    setShowSimilar(false);
    setSimilarFaces([]);
  }, [selectedPerson]);

  useEffect(() => {
    if (!showSimilar || !selectedPerson) return;
    void loadSimilarFaces(selectedPerson);
  }, [showSimilar, selectedPerson]);

  useEffect(() => {
    if (!lightboxPhoto || !selectedPerson) {
      setLightboxPersonFaces([]);
      return;
    }
    let cancelled = false;
    void clientApi
      .itemFaces(lightboxPhoto.id)
      .then((r) => {
        if (cancelled) return;
        setLightboxPersonFaces(
          r.faces
            .filter((f) => f.personId === selectedPerson && f.status === "assigned")
            .map((f) => ({
              id: f.id,
              fileId: f.fileId,
              x: f.x,
              y: f.y,
              w: f.w,
              h: f.h,
              isThumbnail: f.isThumbnail,
            })),
        );
      })
      .catch(() => {
        if (!cancelled) setLightboxPersonFaces([]);
      });
    return () => {
      cancelled = true;
    };
  }, [lightboxPhoto, selectedPerson]);

  useEffect(() => {
    if (tab !== "people" || !selectedPerson) {
      setPersonPhotos([]);
      setPersonPhotoTotal(0);
      return;
    }
    let cancelled = false;
    setPersonPhotosLoading(true);
    void clientApi
      .personPhotos(selectedPerson, {
        sort: "newest",
        limit: PERSON_PHOTO_PREVIEW_LIMIT,
        offset: 0,
      })
      .then((result) => {
        if (cancelled) return;
        setPersonPhotos(result.items);
        setPersonPhotoTotal(result.total);
      })
      .catch((e) => {
        if (cancelled) return;
        setPersonPhotos([]);
        setPersonPhotoTotal(0);
        setMsg(e instanceof Error ? e.message : "Failed to load photos");
      })
      .finally(() => {
        if (!cancelled) setPersonPhotosLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tab, selectedPerson]);

  function browsePersonPhotos(personId: string) {
    requestBrowse({ personIds: [personId], sort: "newest" });
    navigate("/browse");
  }

  const suggestedGroups = useMemo(() => {
    const map = new Map<string, { personId: string; personName: string; faces: ReviewFace[] }>();
    for (const f of faces) {
      if (f.status !== "suggested" || !f.personId) continue;
      const g = map.get(f.personId) ?? {
        personId: f.personId,
        personName: f.personName ?? people.find((p) => p.id === f.personId)?.name ?? "Person",
        faces: [],
      };
      g.faces.push(f);
      map.set(f.personId, g);
    }
    return [...map.values()];
  }, [faces, people]);

  return (
    <div className={`people-page${tab === "people" ? " people-page--split" : ""}`}>
      <div className="page-header">
        <div className="page-header-main">
          <h1 className="page-title">{messages.people}</h1>
          <p className="page-sub">Faces, review queue, and character sheets.</p>
        </div>
        <div className="page-header-actions">
          <div className="segmented" role="tablist" aria-label="People sections">
            <button type="button" className={tab === "people" ? "active" : undefined} onClick={() => setTab("people")}>
              People
            </button>
            <button type="button" className={tab === "review" ? "active" : undefined} onClick={() => setTab("review")}>
              Review
              {badge.faces + badge.tags > 0 ? ` (${badge.faces + badge.tags})` : ""}
            </button>
            <button type="button" className={tab === "sheets" ? "active" : undefined} onClick={() => setTab("sheets")}>
              Sheets
            </button>
          </div>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.85rem" }}>
            <input
              type="checkbox"
              checked={includeCaptions}
              onChange={(e) => setIncludeCaptions(e.target.checked)}
            />
            Captions
          </label>
          <select
            aria-label="Catalog location"
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
          >
            {!locations.length ? <option value="">No locations</option> : null}
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
          <select
            aria-label="Likeness preset"
            value={likenessPreset}
            onChange={(e) => setLikenessPreset(e.target.value as typeof likenessPreset)}
          >
            <option value="strict">Strict</option>
            <option value="balanced">Balanced</option>
            <option value="lenient">Lenient</option>
          </select>
          <button
            type="button"
            className="btn primary"
            disabled={!locationId}
            onClick={() =>
              void clientApi
                .analyze({
                  steps: { faces: true, embeddings: true, tags: true, captions: includeCaptions },
                  locationId,
                  likenessPreset,
                })
                .then((r) => {
                  setMsg(`Analysis started: ${r.task.id}`);
                })
                .catch((e: Error) => setMsg(e.message))
            }
          >
            Analyze location
          </button>
          <button
            type="button"
            className="btn"
            disabled={!locationId}
            onClick={() =>
              void clientApi
                .clusterFaces({ locationId, likenessPreset })
                .then((r) => {
                  setMsg(`Cluster started: ${r.task.id}`);
                  return refreshPeopleQuiet();
                })
                .catch((e: Error) => setMsg(e.message))
            }
          >
            Cluster faces
          </button>
        </div>
      </div>
      {msg ? <p style={{ color: "var(--ok)" }}>{msg}</p> : null}

      {tab === "people" ? (
        <section className="panel full people-panel people-layout">
          <div className="people-list-pane">
            <div className="people-toolbar" role="region" aria-label="People list">
              <label className="people-toolbar-search">
                <span className="sr-only">Search people</span>
                <input
                  type="search"
                  value={peopleSearch}
                  onChange={(e) => setPeopleSearch(e.target.value)}
                  placeholder="Search people…"
                  aria-label="Search people"
                />
              </label>
              <div className="toolbar people-toolbar-controls">
                <select
                  value={peopleSort}
                  onChange={(e) => setPeopleSort(e.target.value as PeopleSort)}
                  aria-label="Sort people"
                >
                  <option value="photos">Photo count</option>
                  <option value="name">Name</option>
                </select>
                <button type="button" className="btn" onClick={() => setShowAdd((v) => !v)}>
                  Add
                </button>
                {unnamedCount > 0 ? (
                  <button
                    type="button"
                    className="btn"
                    title="Delete all cluster placeholders named Unnamed"
                    onClick={() => {
                      if (
                        !confirm(
                          `Delete ${unnamedCount} Unnamed ${unnamedCount === 1 ? "person" : "people"}? Their faces return to Review as unassigned.`,
                        )
                      ) {
                        return;
                      }
                      void clientApi
                        .deleteUnnamedPeople()
                        .then((r) => {
                          setMsg(
                            r.deleted
                              ? `Deleted ${r.deleted} Unnamed ${r.deleted === 1 ? "person" : "people"}`
                              : "No Unnamed people to delete",
                          );
                          if (selectedPersonRow && /^Unnamed(?:\s+\d+)?$/i.test(selectedPersonRow.name.trim())) {
                            setSelectedPerson("");
                          }
                          return refreshPeopleQuiet();
                        })
                        .catch((e: Error) => setMsg(e.message));
                    }}
                  >
                    Purge Unnamed{unnamedCount ? ` (${unnamedCount})` : ""}
                  </button>
                ) : null}
              </div>
            </div>
            <div className="people-list-body">
              {showAdd ? (
                <div className="people-add-row">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Person name"
                    aria-label="New person name"
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        void clientApi.createPerson(name.trim() || "Person").then((r) => {
                          setName("");
                          setShowAdd(false);
                          setPeople((prev) => [
                            ...prev,
                            {
                              id: r.person.id,
                              name: r.person.name,
                              photoCount: 0,
                              thumbnailFaceId: null,
                            },
                          ]);
                          setSelectedPerson(r.person.id);
                        });
                      }
                      if (e.key === "Escape") setShowAdd(false);
                    }}
                  />
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() =>
                      void clientApi.createPerson(name.trim() || "Person").then((r) => {
                        setName("");
                        setShowAdd(false);
                        setPeople((prev) => [
                          ...prev,
                          {
                            id: r.person.id,
                            name: r.person.name,
                            photoCount: 0,
                            thumbnailFaceId: null,
                          },
                        ]);
                        setSelectedPerson(r.person.id);
                      })
                    }
                  >
                    Create
                  </button>
                </div>
              ) : null}
              {!filteredPeople.length ? (
                <div className="empty-state people-empty-state">
                  <h2>No people yet</h2>
                  <p>Add someone manually or run AI analysis to detect faces.</p>
                </div>
              ) : (
                <ul className="people-item-list">
                  {filteredPeople.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        className={`people-item${selectedPerson === p.id ? " active" : ""}`}
                        onClick={() => {
                          setSelectedPerson(p.id);
                          setMergeTargetId("");
                          cancelEditPersonName();
                        }}
                      >
                        <PersonAvatar
                          name={p.name}
                          personId={p.id}
                          faceId={p.thumbnailFaceId}
                          size="md"
                        />
                        <span className="people-item-body">
                          <span className="people-name">{p.name}</span>
                          <span className="people-count">
                            {p.photoCount} face{p.photoCount === 1 ? "" : "s"}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {badge.faces + badge.tags > 0 ? (
                <button
                  type="button"
                  className="people-review-cta"
                  onClick={() => setTab("review")}
                >
                  {badge.faces + badge.tags} item
                  {badge.faces + badge.tags === 1 ? "" : "s"} need review
                </button>
              ) : null}
            </div>
          </div>

          <div className="people-detail-pane-wrap">
            {!selectedPersonRow ? (
              <div className="empty-state people-detail-empty-state">
                <h2>Select a person</h2>
                <p>Choose someone from the list to view their portrait and manage them.</p>
              </div>
            ) : (
              <div className="people-detail-pane">
                <div className="person-detail-header-card">
                  <div className="person-detail-header">
                    <button
                      type="button"
                      className="person-avatar-button"
                      title="Choose thumbnail"
                      aria-label={`Choose thumbnail for ${selectedPersonRow.name}`}
                      disabled={!selectedPersonRow.photoCount}
                      onClick={() => setThumbnailOpen(true)}
                    >
                      <PersonAvatar
                        name={selectedPersonRow.name}
                        personId={selectedPersonRow.id}
                        faceId={selectedPersonRow.thumbnailFaceId}
                        size="lg"
                      />
                    </button>
                    <div className="person-detail-heading">
                      {editingPersonId === selectedPersonRow.id ? (
                        <form
                          className="people-card-rename"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void savePersonName(selectedPersonRow.id);
                          }}
                        >
                          <input
                            className="person-name-input"
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            aria-label={`Edit name for ${selectedPersonRow.name}`}
                            autoFocus
                            disabled={savingPersonId === selectedPersonRow.id}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                e.preventDefault();
                                cancelEditPersonName();
                              }
                            }}
                          />
                          <button
                            type="submit"
                            className="btn primary"
                            disabled={
                              savingPersonId === selectedPersonRow.id || !editingName.trim()
                            }
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={savingPersonId === selectedPersonRow.id}
                            onClick={cancelEditPersonName}
                          >
                            Cancel
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          className="person-name-button"
                          title="Edit name"
                          onClick={() => startEditPersonName(selectedPersonRow)}
                        >
                          <h2>{selectedPersonRow.name}</h2>
                        </button>
                      )}
                      <p className="person-detail-stats">
                        {selectedPersonRow.photoCount} face
                        {selectedPersonRow.photoCount === 1 ? "" : "s"}
                        {personPhotoTotal > 0
                          ? ` · ${personPhotoTotal} photo${personPhotoTotal === 1 ? "" : "s"}`
                          : ""}
                      </p>
                    </div>
                  </div>
                  <div className="toolbar person-detail-toolbar">
                    {selectedPersonRow.photoCount > 0 ? (
                      <button
                        type="button"
                        className="btn primary"
                        onClick={() => browsePersonPhotos(selectedPersonRow.id)}
                      >
                        Browse all photos
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setTab("sheets")}
                    >
                      Character sheets
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={!selectedPersonRow.photoCount}
                      onClick={() => setThumbnailOpen(true)}
                    >
                      Choose thumbnail
                    </button>
                    <button
                      type="button"
                      className="btn"
                      aria-pressed={showSimilar}
                      onClick={() => setShowSimilar((v) => !v)}
                    >
                      {showSimilar ? "Hide similar faces" : "Show similar faces"}
                    </button>
                    {editingPersonId !== selectedPersonRow.id ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => startEditPersonName(selectedPersonRow)}
                      >
                        Edit name
                      </button>
                    ) : null}
                    <select
                      value={mergeTargetId}
                      onChange={(e) => setMergeTargetId(e.target.value)}
                      aria-label={`Merge ${selectedPersonRow.name} into`}
                    >
                      <option value="">Merge into…</option>
                      {people
                        .filter((o) => o.id !== selectedPersonRow.id)
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      className="btn"
                      disabled={!mergeTargetId}
                      onClick={() => {
                        if (!mergeTargetId) return;
                        const target = people.find((o) => o.id === mergeTargetId);
                        if (
                          !confirm(
                            `Merge ${selectedPersonRow.name} into ${target?.name ?? "person"}?`,
                          )
                        ) {
                          return;
                        }
                        const sourceId = selectedPersonRow.id;
                        const sourceCount = selectedPersonRow.photoCount;
                        void clientApi.mergePeople(sourceId, mergeTargetId).then(() => {
                          setMsg(`Merged ${selectedPersonRow.name}`);
                          setMergeTargetId("");
                          setPeople((prev) =>
                            prev
                              .filter((p) => p.id !== sourceId)
                              .map((p) =>
                                p.id === mergeTargetId
                                  ? { ...p, photoCount: p.photoCount + sourceCount }
                                  : p,
                              ),
                          );
                          setSelectedPerson(mergeTargetId);
                          void loadBadge().catch(() => undefined);
                        });
                      }}
                    >
                      Merge
                    </button>
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => {
                        if (!confirm(`Delete ${selectedPersonRow.name}?`)) return;
                        const deletedId = selectedPersonRow.id;
                        void clientApi.deletePerson(deletedId).then(() => {
                          setPeople((prev) => prev.filter((p) => p.id !== deletedId));
                          setSelectedPerson((prev) => (prev === deletedId ? "" : prev));
                          void loadBadge().catch(() => undefined);
                        });
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
                {showSimilar ? (
                  <div className="person-similar-section panel" style={{ marginTop: "0.75rem" }}>
                    <h3 className="section-title" style={{ marginTop: 0 }}>
                      Similar faces
                    </h3>
                    {similarLoading ? (
                      <p className="muted">Scanning…</p>
                    ) : !similarFaces.length ? (
                      <p className="empty">
                        No unmatched or mismatched faces above the likeness threshold. Set an
                        avatar or assign faces first if this person has no match seed yet.
                      </p>
                    ) : (
                      (["unmatched", "mismatched"] as const).map((bucket) => {
                        const rows = similarFaces.filter((f) => f.bucket === bucket);
                        if (!rows.length) return null;
                        return (
                          <div key={bucket} style={{ marginBottom: "0.75rem" }}>
                            <h4 style={{ margin: "0.5rem 0" }}>
                              {bucket === "unmatched" ? "Unmatched" : "Mismatched"} · {rows.length}
                            </h4>
                            <ul className="review-face-list">
                              {rows.map((f) => (
                                <li key={f.faceId} className="review-face-row">
                                  <img
                                    className="review-face-thumb"
                                    src={clientApi.faceCropUrl(f.faceId)}
                                    alt=""
                                    width={56}
                                    height={56}
                                  />
                                  <div className="review-face-meta">
                                    <span>
                                      Score {(f.score * 100).toFixed(0)}%
                                      {f.personName ? ` · ${f.personName}` : ""}
                                      {f.status !== "unassigned" ? ` · ${f.status}` : ""}
                                    </span>
                                  </div>
                                  <div className="review-face-actions">
                                    <button
                                      type="button"
                                      className="btn primary"
                                      disabled={similarAssigningId === f.faceId}
                                      onClick={() => {
                                        setSimilarAssigningId(f.faceId);
                                        void clientApi
                                          .assignFacePerson(f.faceId, selectedPersonRow.id)
                                          .then(() => {
                                            setMsg(`Assigned face to ${selectedPersonRow.name}`);
                                            setSimilarFaces((prev) =>
                                              prev.filter((x) => x.faceId !== f.faceId),
                                            );
                                            setPeople((prev) =>
                                              prev.map((p) =>
                                                p.id === selectedPersonRow.id
                                                  ? { ...p, photoCount: p.photoCount + 1 }
                                                  : p,
                                              ),
                                            );
                                            void loadBadge().catch(() => undefined);
                                          })
                                          .catch((e: Error) => setMsg(e.message))
                                          .finally(() => setSimilarAssigningId(null));
                                      }}
                                    >
                                      {similarAssigningId === f.faceId
                                        ? "Assigning…"
                                        : bucket === "mismatched"
                                          ? "Reassign here"
                                          : "Assign"}
                                    </button>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : null}
                {!selectedPersonRow.photoCount ? (
                  <div className="empty-state">
                    <h2>No faces tagged yet</h2>
                    <p>Tag faces in the library or review unassigned faces.</p>
                    <button type="button" className="btn primary" onClick={() => setTab("review")}>
                      Go to Review
                    </button>
                  </div>
                ) : (
                  <div className="person-photo-section">
                    {personPhotosLoading && !personPhotos.length ? (
                      <p className="muted person-detail-hint">Loading photos…</p>
                    ) : personPhotos.length ? (
                      <>
                        <div className="person-photo-grid" role="list">
                          {personPhotos.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              className="person-photo-thumb"
                              role="listitem"
                              title={item.name}
                              onClick={() => setLightboxPhoto(item)}
                            >
                              <img
                                src={clientApi.mediaUrl(item.id, "thumb")}
                                alt={item.name}
                                loading="lazy"
                              />
                            </button>
                          ))}
                        </div>
                        {personPhotoTotal > personPhotos.length ? (
                          <div className="person-photo-more">
                            <p className="muted person-detail-hint">
                              Showing {personPhotos.length} of {personPhotoTotal}.
                            </p>
                            <button
                              type="button"
                              className="btn"
                              onClick={() => browsePersonPhotos(selectedPersonRow.id)}
                            >
                              Browse all
                            </button>
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p className="muted person-detail-hint">
                        Faces are tagged, but no matching library photos were found yet. Confirm more
                        faces in Review, or open Character sheets for reference builds.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      ) : tab === "review" ? (
        <section className="panel full">
          <div className="toolbar">
            <div className="segmented" role="tablist" aria-label="Review kind">
              <button
                type="button"
                className={reviewTab === "faces" ? "active" : undefined}
                onClick={() => setReviewTab("faces")}
              >
                Faces{badge.faces ? ` (${badge.faces})` : ""}
              </button>
              <button
                type="button"
                className={reviewTab === "tags" ? "active" : undefined}
                onClick={() => setReviewTab("tags")}
              >
                Tags{badge.tags ? ` (${badge.tags})` : ""}
              </button>
            </div>
          </div>
          {reviewTab === "tags" ? (
            !pendingTags.length ? (
              <p className="empty">No suggested scene tags. Run Analyze with tags enabled.</p>
            ) : (
              <ul style={{ listStyle: "none", padding: 0 }}>
                {pendingTags.map((t) => (
                  <li key={`${t.fileId}:${t.tag}`} className="toolbar" style={{ marginBottom: 8 }}>
                    <span>
                      {t.tag}
                      {t.confidence != null ? ` (${Math.round(t.confidence * 100)}%)` : ""}
                    </span>
                    <span className="muted" style={{ fontSize: "0.8rem" }}>
                      {t.fileId.slice(0, 8)}…
                    </span>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() =>
                        void clientApi.acceptSceneTag(t.fileId, t.tag).then(reload)
                      }
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void clientApi.dismissSceneTag(t.fileId, t.tag).then(reload)
                      }
                    >
                      Dismiss
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : (
            <>
          <div className="toolbar">
            <div className="segmented">
            {(["all", "unassigned", "suggested", "uncertain", "reviewed"] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={reviewFilter === f ? "active" : undefined}
                onClick={() => setReviewFilter(f)}
              >
                {f}
              </button>
            ))}
            </div>
            <button
              type="button"
              className="btn"
              onClick={() =>
                void clientApi
                  .autoAssignFaces({ previewOnly: true, likenessPreset })
                  .then((r) => {
                    setMsg(`Auto-assign preview: ${r.task.id}`);
                  })
              }
            >
              Auto-assign preview
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() =>
                void clientApi
                  .autoAssignFaces({ previewOnly: false, likenessPreset })
                  .then((r) => {
                    setMsg(`Auto-assign started: ${r.task.id}`);
                    return reload();
                  })
              }
            >
              Apply auto-assign
            </button>
          </div>

          {reviewFilter === "suggested" || reviewFilter === "all"
            ? suggestedGroups.map((g) => (
                <div key={g.personId} style={{ marginBottom: "1rem" }}>
                  <div className="toolbar">
                    <strong>
                      {g.personName} · {g.faces.length} suggested
                    </strong>
                    <button
                      type="button"
                      className="btn primary"
                      onClick={() => {
                        const ids = g.faces
                          .filter((f) => f.source === "onnx")
                          .map((f) => f.id);
                        void Promise.all(
                          ids.map((id) => clientApi.assignFacePerson(id, g.personId)),
                        ).then(() => {
                          setMsg(`Confirmed ${g.personName}`);
                          const idSet = new Set(ids);
                          setFaces((prev) => {
                            if (reviewFilter === "all") {
                              return prev.map((f) =>
                                idSet.has(f.id)
                                  ? {
                                      ...f,
                                      status: "assigned",
                                      personId: g.personId,
                                      personName: g.personName,
                                      score: null,
                                    }
                                  : f,
                              );
                            }
                            return prev.filter((f) => !idSet.has(f.id));
                          });
                          void loadBadge().catch(() => undefined);
                          return reload();
                        });
                      }}
                    >
                      Confirm all
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        const next = prompt("Rename person", g.personName);
                        if (!next) return;
                        void clientApi.patchPerson(g.personId, { name: next }).then(reload);
                      }}
                    >
                      Rename
                    </button>
                  </div>
                </div>
              ))
            : null}

          {!faces.length ? (
            <p className="empty">No faces in this review filter. Run Analyze to detect faces.</p>
          ) : (
            <ul style={{ listStyle: "none", padding: 0 }}>
              {faces.map((f) => {
                const assignedPersonId = f.personId;
                const stub = f.source === "stub";
                const saving = savingFaceId === f.id;
                const suggested = f.status === "suggested" && Boolean(assignedPersonId);
                const personName =
                  f.personName ?? people.find((p) => p.id === assignedPersonId)?.name ?? "";
                return (
                  <li key={f.id} className="review-face-row">
                    <FaceCrop face={f} onOpen={() => setLightboxFace(f)} />
                    <div className="review-face-meta">
                      <div>
                        {personName || "Unassigned"} · {f.status}
                        {f.score != null ? ` · ${(f.score * 100).toFixed(0)}%` : ""}
                      </div>
                      <div style={{ color: "var(--muted)", fontSize: "0.8rem" }}>
                        {stub ? "No face model — placeholder only" : `file ${f.fileId.slice(0, 8)}`}
                      </div>
                    </div>
                    <div className="review-face-assign">
                      {suggested && assignedPersonId ? (
                        <button
                          type="button"
                          className="btn primary"
                          disabled={stub || saving}
                          onClick={() =>
                            void assignReviewFace(f.id, assignedPersonId, `Confirmed ${personName}`)
                          }
                        >
                          Confirm {personName}
                          {f.score != null ? ` ${Math.round(f.score * 100)}%` : ""}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn"
                        disabled={stub || saving}
                        onClick={() => setAssignFace(f)}
                      >
                        {assignedPersonId && !suggested ? "Edit person" : "Assign…"}
                      </button>
                    </div>
                    <div className="review-face-actions">
                      {assignedPersonId ? (
                        <button
                          type="button"
                          className="btn"
                          disabled={stub || settingAvatarFaceId === f.id}
                          onClick={() =>
                            openAvatarCrop({
                              face: toAvatarFaceRef(f),
                              personId: assignedPersonId,
                              personName: personName || "this person",
                            })
                          }
                        >
                          {settingAvatarFaceId === f.id ? "Setting…" : "Set as avatar"}
                        </button>
                      ) : null}
                      {assignedPersonId ? (
                        <button
                          type="button"
                          className="btn"
                          disabled={saving}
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
                      {f.status !== "reviewed" ? (
                        <button
                          type="button"
                          className="btn"
                          disabled={saving}
                          onClick={() =>
                            void clientApi.markFaceReviewed(f.id).then(() => {
                              setMsg("Marked reviewed");
                              return reload();
                            })
                          }
                        >
                          Mark reviewed
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn"
                          disabled={saving}
                          onClick={() =>
                            void clientApi.includeFaceBack(f.id).then(() => {
                              setMsg("Included back in clustering");
                              return reload();
                            })
                          }
                        >
                          Include back
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
            </>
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
      {lightboxFace ? (
        <PreviewLightbox
          url={clientApi.mediaUrl(lightboxFace.fileId, "preview")}
          title={
            lightboxFace.personName
              ? `${lightboxFace.personName} · face`
              : "Face in photo"
          }
          annotation={{
            x: lightboxFace.x,
            y: lightboxFace.y,
            w: lightboxFace.w,
            h: lightboxFace.h,
            label:
              lightboxFace.personName ||
              (lightboxFace.status === "suggested" ? "Suggested" : "This face"),
          }}
          onClose={() => setLightboxFace(null)}
        />
      ) : null}
      {assignFace ? (
        <FaceAssignDialog
          faceIds={[assignFace.id]}
          representativeFaceId={assignFace.id}
          people={people}
          currentPersonId={
            assignFace.status === "suggested" ? undefined : assignFace.personId
          }
          suggestedPersonId={
            assignFace.status === "suggested" ? assignFace.personId ?? undefined : undefined
          }
          suggestedPersonName={
            assignFace.status === "suggested" ? assignFace.personName ?? undefined : undefined
          }
          matchScore={
            assignFace.status === "suggested" ? assignFace.score ?? undefined : undefined
          }
          reviewSkipped={assignFace.status === "reviewed"}
          initialName={
            assignFace.status !== "suggested" ? assignFace.personName ?? "" : ""
          }
          onClose={() => setAssignFace(null)}
          onAssigned={() => {
            setAssignFace(null);
            setMsg("Face updated");
            void reload();
          }}
        />
      ) : null}
      {lightboxPhoto && selectedPersonRow ? (
        <PreviewLightbox
          url={clientApi.mediaUrl(lightboxPhoto.id, "preview")}
          title={lightboxPhoto.name}
          annotation={
            lightboxPersonFaces.length === 1
              ? {
                  x: lightboxPersonFaces[0]!.x,
                  y: lightboxPersonFaces[0]!.y,
                  w: lightboxPersonFaces[0]!.w,
                  h: lightboxPersonFaces[0]!.h,
                  label: selectedPersonRow.name,
                }
              : null
          }
          actions={
            lightboxPersonFaces.length === 1 ? (
              <button
                type="button"
                className="btn primary"
                disabled={
                  lightboxAvatarBusy ||
                  lightboxPersonFaces[0]!.id === selectedPersonRow.thumbnailFaceId
                }
                onClick={() => void setAvatarFromLightboxFace(lightboxPersonFaces[0]!.id)}
              >
                {lightboxPersonFaces[0]!.id === selectedPersonRow.thumbnailFaceId
                  ? "Current avatar"
                  : lightboxAvatarBusy
                    ? "Setting…"
                    : "Set as avatar"}
              </button>
            ) : lightboxPersonFaces.length > 1 ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setLightboxPhoto(null);
                  setThumbnailOpen(true);
                }}
              >
                Choose thumbnail…
              </button>
            ) : null
          }
          onClose={() => setLightboxPhoto(null)}
        />
      ) : null}
      {thumbnailOpen && selectedPersonRow ? (
        <PersonThumbnailDialog
          person={selectedPersonRow}
          onClose={() => setThumbnailOpen(false)}
          onPickFace={(face) =>
            openAvatarCrop({
              face: toAvatarFaceRef(face),
              personId: selectedPersonRow.id,
              personName: selectedPersonRow.name,
            })
          }
        />
      ) : null}
      {avatarCrop ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Crop person avatar"
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.55)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 80,
          }}
          onClick={() => setAvatarCrop(null)}
        >
          <div
            className="panel"
            style={{ maxWidth: 360, padding: "1rem" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="section-title">Avatar crop</h2>
            <p className="helper-text">
              Uses the detected face box (padded) as {avatarCrop.personName}&apos;s avatar. No new
              media file is written — only the face thumbnail reference.
            </p>
            <div style={{ display: "flex", justifyContent: "center", margin: "0.75rem 0" }}>
              <FaceCrop face={avatarCrop.face} size={160} />
            </div>
            <div className="toolbar">
              <button type="button" className="btn" onClick={() => setAvatarCrop(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={settingAvatarFaceId === avatarCrop.face.id}
                onClick={() => void confirmAvatarCrop()}
              >
                {settingAvatarFaceId === avatarCrop.face.id ? "Saving…" : "Use this crop"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
