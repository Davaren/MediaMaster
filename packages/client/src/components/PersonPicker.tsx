import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { PersonAvatar } from "./PersonAvatar";

export type PickerPerson = {
  id: string;
  name: string;
  photoCount: number;
  thumbnailFaceId?: string | null;
};

type PickerRow =
  | { kind: "person"; person: PickerPerson }
  | { kind: "create"; name: string }
  | { kind: "rename"; name: string; fromName: string };

type Props = {
  people: PickerPerson[];
  selectedId?: string | null;
  suggestedId?: string;
  initialQuery?: string;
  resetKey?: string;
  renameFromName?: string;
  onSelect: (person: PickerPerson) => void;
  onCreateNew?: (name: string) => void;
  onRename?: (name: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  label?: string;
  /** Called when the user focuses or edits the search field. */
  onInteractionStart?: () => void;
};

function normalizeName(value: string): string {
  return value.trim().toLowerCase();
}

export function PersonPicker({
  people,
  selectedId,
  suggestedId,
  initialQuery = "",
  resetKey,
  renameFromName,
  onSelect,
  onCreateNew,
  onRename,
  autoFocus,
  disabled,
  label = "Assign to",
  onInteractionStart,
}: Props) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [open, setOpen] = useState(autoFocus ?? false);
  const lastResetKeyRef = useRef(resetKey);

  useEffect(() => {
    if (resetKey === undefined) return;
    if (resetKey !== lastResetKeyRef.current) {
      lastResetKeyRef.current = resetKey;
      setQuery(initialQuery);
    }
  }, [resetKey, initialQuery]);

  const trimmedQuery = query.trim();

  const filteredPeople = useMemo(() => {
    const q = normalizeName(query);
    const list = q ? people.filter((p) => normalizeName(p.name).includes(q)) : [...people];
    if (suggestedId) {
      const suggested = list.find((p) => p.id === suggestedId);
      if (suggested) return [suggested, ...list.filter((p) => p.id !== suggestedId)];
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }, [people, query, suggestedId]);

  const rows = useMemo((): PickerRow[] => {
    const result: PickerRow[] = filteredPeople.map((person) => ({ kind: "person", person }));
    if (!trimmedQuery || !onCreateNew) return result;

    const exactMatch = people.some((p) => normalizeName(p.name) === normalizeName(trimmedQuery));
    const renaming = Boolean(
      renameFromName && normalizeName(trimmedQuery) !== normalizeName(renameFromName),
    );

    if (renaming && onRename && renameFromName) {
      result.push({ kind: "rename", name: trimmedQuery, fromName: renameFromName });
    }
    if ((filteredPeople.length === 0 || renaming) && !exactMatch) {
      result.push({ kind: "create", name: trimmedQuery });
    }
    return result;
  }, [filteredPeople, trimmedQuery, onCreateNew, onRename, renameFromName, people]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [query]);

  useEffect(() => {
    setHighlightIdx((i) => Math.min(i, Math.max(0, rows.length - 1)));
  }, [rows.length]);

  function activateRow(row: PickerRow) {
    if (row.kind === "person") onSelect(row.person);
    else if (row.kind === "rename") onRename?.(row.name);
    else onCreateNew?.(row.name);
    setOpen(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setHighlightIdx((i) => Math.min(i + 1, Math.max(0, rows.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      setHighlightIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      const row = rows[highlightIdx];
      if (!row) return;
      e.preventDefault();
      activateRow(row);
    } else if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
    }
  }

  const showDropdown = open && !disabled;

  return (
    <div className={`person-picker${disabled ? " person-picker--disabled" : ""}`}>
      <label className="person-picker-label" htmlFor={listId}>
        {label}
      </label>
      <div className="person-picker-input-wrap">
        <span className="person-picker-input-icon" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
            <path d="M11 11l3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </span>
        <input
          ref={inputRef}
          id={listId}
          type="search"
          className="person-picker-search"
          placeholder="Search or add a person…"
          value={query}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          role="combobox"
          aria-expanded={showDropdown}
          aria-controls={`${listId}-listbox`}
          aria-autocomplete="list"
          onChange={(e) => {
            onInteractionStart?.();
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => {
            onInteractionStart?.();
            setOpen(true);
          }}
          onBlur={() => {
            window.setTimeout(() => setOpen(false), 120);
          }}
          onKeyDown={handleKeyDown}
          autoFocus={autoFocus}
        />
      </div>
      {showDropdown ? (
        <ul id={`${listId}-listbox`} className="person-picker-list" role="listbox" aria-label="People">
          {rows.length === 0 ? (
            <li className="person-picker-empty" role="presentation">
              {people.length === 0
                ? "No people yet — type a name to add one."
                : "No matches — type a name to add a new person."}
            </li>
          ) : (
            rows.map((row, idx) => {
              if (row.kind === "create") {
                return (
                  <li key={`create-${row.name}`} role="option" aria-selected={idx === highlightIdx}>
                    <button
                      type="button"
                      className={`person-picker-row person-picker-row--create${idx === highlightIdx ? " highlighted" : ""}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        activateRow(row);
                      }}
                    >
                      <span className="person-picker-create-icon" aria-hidden="true">
                        +
                      </span>
                      <span className="person-picker-name">
                        Add <strong>{row.name}</strong> as new person
                      </span>
                    </button>
                  </li>
                );
              }
              if (row.kind === "rename") {
                return (
                  <li key={`rename-${row.name}`} role="option" aria-selected={idx === highlightIdx}>
                    <button
                      type="button"
                      className={`person-picker-row person-picker-row--rename${idx === highlightIdx ? " highlighted" : ""}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        activateRow(row);
                      }}
                    >
                      <span className="person-picker-create-icon" aria-hidden="true">
                        ✎
                      </span>
                      <span className="person-picker-name">
                        Rename <strong>{row.fromName}</strong> to <strong>{row.name}</strong>
                      </span>
                    </button>
                  </li>
                );
              }
              const { person } = row;
              return (
                <li key={person.id} role="option" aria-selected={idx === highlightIdx}>
                  <button
                    type="button"
                    className={`person-picker-row${idx === highlightIdx ? " highlighted" : ""}${
                      selectedId === person.id ? " selected" : ""
                    }${person.id === suggestedId ? " suggested" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      activateRow(row);
                    }}
                  >
                    <PersonAvatar
                      name={person.name}
                      personId={person.id}
                      faceId={person.thumbnailFaceId}
                      size="sm"
                      className="person-picker-avatar"
                    />
                    <span className="person-picker-name">{person.name}</span>
                    {person.id === suggestedId ? (
                      <span className="person-picker-badge">Suggested</span>
                    ) : null}
                    <span className="person-picker-meta">
                      {`${person.photoCount} photo${person.photoCount === 1 ? "" : "s"}`}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      ) : null}
    </div>
  );
}
