import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { clientApi } from "../api";
import { PersonAvatar } from "./PersonAvatar";
import { PersonPicker, type PickerPerson } from "./PersonPicker";

export type PersonMatchCandidate = {
  personId: string;
  personName: string;
  score: number;
  certain: boolean;
  margin?: number;
};

export type FaceAssignDialogProps = {
  faceIds: string[];
  representativeFaceId?: string;
  sampleFaceIds?: string[];
  faceCount?: number;
  photoCount?: number;
  suggestedPersonId?: string;
  suggestedPersonName?: string;
  matchScore?: number;
  initialName?: string;
  currentPersonId?: string | null;
  reviewSkipped?: boolean;
  people: PickerPerson[];
  initialTopMatches?: PersonMatchCandidate[];
  matchesPrefetchLoading?: boolean;
  showSkip?: boolean;
  /** When set, shows a control to permanently remove a manual face annotation. */
  onDeleteAnnotation?: () => Promise<void>;
  onAssigned: () => void;
  onClose: () => void;
  onSkip?: () => void;
};

export function FaceAssignDialog({
  faceIds,
  representativeFaceId,
  sampleFaceIds,
  faceCount,
  photoCount,
  suggestedPersonId: suggestedPersonIdProp,
  suggestedPersonName: suggestedPersonNameProp,
  matchScore: matchScoreProp,
  initialName = "",
  currentPersonId,
  reviewSkipped,
  people,
  initialTopMatches,
  matchesPrefetchLoading = false,
  showSkip,
  onDeleteAnnotation,
  onAssigned,
  onClose,
  onSkip,
}: FaceAssignDialogProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [peopleList, setPeopleList] = useState(people);
  const [topMatches, setTopMatches] = useState<PersonMatchCandidate[]>(initialTopMatches ?? []);
  const [matchesLoading, setMatchesLoading] = useState(
    Boolean(matchesPrefetchLoading) ||
      (!currentPersonId &&
        faceIds.length === 1 &&
        initialTopMatches === undefined &&
        suggestedPersonIdProp === undefined),
  );

  useEffect(() => {
    setPeopleList(people);
  }, [people]);

  useEffect(() => {
    if (initialTopMatches !== undefined) {
      setTopMatches(initialTopMatches);
      setMatchesLoading(false);
      return;
    }
    if (matchesPrefetchLoading) {
      setMatchesLoading(true);
    }
  }, [initialTopMatches, matchesPrefetchLoading]);

  // Parents often pass `faceIds={[id]}` — stabilize so we don't refetch on every render.
  const faceIdsKey = faceIds.join("\0");
  const primaryFaceId = faceIds.length === 1 ? faceIds[0]! : undefined;

  useEffect(() => {
    if (currentPersonId || !primaryFaceId) {
      setTopMatches([]);
      setMatchesLoading(false);
      return;
    }
    if (
      initialTopMatches !== undefined ||
      matchesPrefetchLoading ||
      suggestedPersonIdProp !== undefined
    ) {
      return;
    }
    let cancelled = false;
    setMatchesLoading(true);
    void clientApi
      .faceMatchSuggestions(primaryFaceId)
      .then((res) => {
        if (!cancelled) {
          setTopMatches(res.matches);
          setMatchesLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTopMatches([]);
          setMatchesLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    currentPersonId,
    faceIdsKey,
    primaryFaceId,
    initialTopMatches,
    matchesPrefetchLoading,
    suggestedPersonIdProp,
  ]);

  const currentPerson = currentPersonId
    ? peopleList.find((p) => p.id === currentPersonId)
    : undefined;
  const thumbs = useMemo(
    () =>
      sampleFaceIds?.length
        ? sampleFaceIds
        : representativeFaceId
          ? [representativeFaceId]
          : faceIds.slice(0, 5),
    [sampleFaceIds, representativeFaceId, faceIds],
  );

  const countLabel =
    faceCount != null && photoCount != null
      ? `${faceCount} face${faceCount === 1 ? "" : "s"} in ${photoCount} photo${photoCount === 1 ? "" : "s"}`
      : faceIds.length === 1
        ? "1 face on this photo"
        : `${faceIds.length} faces`;

  const bestMatch = topMatches[0];
  const suggestedPersonId = suggestedPersonIdProp ?? bestMatch?.personId;
  const suggestedPersonName = suggestedPersonNameProp ?? bestMatch?.personName;
  const matchScore = matchScoreProp ?? bestMatch?.score;
  const pickerInitialQuery = currentPerson?.name ?? initialName;
  const matchesReady =
    Boolean(currentPersonId) ||
    faceIds.length !== 1 ||
    suggestedPersonIdProp !== undefined ||
    !matchesLoading;
  const pickerAutoFocus = matchesReady && !suggestedPersonId;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const runAssign = async (fn: () => Promise<void>) => {
    setSaving(true);
    setError(null);
    try {
      await fn();
      onAssigned();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const assignToPerson = (personId: string) =>
    runAssign(async () => {
      for (const faceId of faceIds) {
        await clientApi.assignFacePerson(faceId, personId);
      }
    });

  const assignNewPerson = (name: string) =>
    runAssign(async () => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const created = await clientApi.createPerson(trimmed);
      for (const faceId of faceIds) {
        await clientApi.assignFacePerson(faceId, created.person.id);
      }
      setPeopleList((list) => [
        ...list,
        {
          id: created.person.id,
          name: created.person.name,
          photoCount: faceIds.length,
          thumbnailFaceId: faceIds[0] ?? null,
        },
      ]);
    });

  const renamePerson = (name: string) => {
    if (!currentPersonId) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === currentPerson?.name) {
      onClose();
      return;
    }
    return runAssign(async () => {
      await clientApi.patchPerson(currentPersonId, { name: trimmed });
    });
  };

  const clearAssignment = () =>
    runAssign(async () => {
      for (const faceId of faceIds) {
        await clientApi.unassignFacePerson(faceId);
      }
    });

  const returnToReview = () =>
    runAssign(async () => {
      for (const faceId of faceIds) {
        await clientApi.includeFaceBack(faceId);
      }
    });

  const deleteAnnotation = () => {
    if (!onDeleteAnnotation) return;
    return runAssign(async () => {
      await onDeleteAnnotation();
    });
  };

  return createPortal(
    <div
      className="editor-dialog-backdrop"
      onClick={onClose}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="editor-dialog face-assign-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="face-assign-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="face-assign-title">Assign face{faceIds.length === 1 ? "" : "s"}</h3>
        <p className="face-assign-context">{countLabel}</p>

        {reviewSkipped && !currentPersonId ? (
          <p className="face-assign-skipped-notice">Skipped from review</p>
        ) : null}

        <div className="face-assign-thumbs">
          {thumbs.map((id) => (
            <PersonAvatar key={id} name="?" faceId={id} size="lg" />
          ))}
        </div>

        {matchesLoading && !currentPersonId && faceIds.length === 1 ? (
          <p className="face-assign-context">Finding matches…</p>
        ) : null}

        {suggestedPersonId && suggestedPersonName && !currentPersonId ? (
          <div className="face-assign-suggestion">
            <div className="face-assign-suggestion-copy">
              <span className="face-assign-suggestion-label">Best match</span>
              <strong>{suggestedPersonName}</strong>
              {matchScore != null ? (
                <span className="face-assign-suggestion-score">
                  {Math.round(matchScore * 100)}% confidence
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="btn primary"
              disabled={saving}
              onClick={() => void assignToPerson(suggestedPersonId)}
            >
              Confirm
            </button>
          </div>
        ) : null}

        <div className="face-assign-field">
          <PersonPicker
            resetKey={faceIds[0]}
            people={peopleList}
            suggestedId={suggestedPersonId}
            selectedId={currentPersonId}
            initialQuery={pickerInitialQuery}
            renameFromName={currentPerson?.name}
            autoFocus={pickerAutoFocus}
            disabled={saving}
            label={currentPersonId ? "Person" : "Assign to"}
            onSelect={(person) => void assignToPerson(person.id)}
            onCreateNew={(name) => void assignNewPerson(name)}
            onRename={currentPersonId ? (name) => void renamePerson(name) : undefined}
          />
        </div>

        {topMatches.length > 0 && !currentPersonId ? (
          <div className="face-review-matches">
            <span className="review-section-label">Other matches</span>
            <div className="face-review-match-chips">
              {topMatches.map((m, i) => (
                <button
                  key={m.personId}
                  type="button"
                  className={`tag-chip tag-chip--suggested${m.certain ? "" : " tag-chip--uncertain"}`}
                  disabled={saving}
                  onClick={() => void assignToPerson(m.personId)}
                >
                  {m.personName} {Math.round(m.score * 100)}%
                  {i === 0 && m.margin !== undefined
                    ? ` (+${Math.round(m.margin * 100)}%)`
                    : ""}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {error ? <p className="face-assign-error">{error}</p> : null}

        <div className="editor-dialog-actions face-assign-footer">
          {showSkip && onSkip ? (
            <button type="button" className="btn" disabled={saving} onClick={onSkip}>
              Skip
            </button>
          ) : null}
          {reviewSkipped && !currentPersonId ? (
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={() => void returnToReview()}
            >
              Return to review
            </button>
          ) : null}
          {currentPersonId ? (
            <button
              type="button"
              className="btn"
              disabled={saving}
              onClick={() => void clearAssignment()}
            >
              Clear assignment
            </button>
          ) : null}
          {onDeleteAnnotation ? (
            <button
              type="button"
              className="btn danger"
              disabled={saving}
              onClick={() => void deleteAnnotation()}
            >
              Delete annotation
            </button>
          ) : null}
          <button type="button" className="btn" disabled={saving} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
