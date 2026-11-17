import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { AssistantChatResponse, QueryFilter } from "@mediamaster/shared/browser";
import { readAssistantCapabilities } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import {
  buildMentionCandidates,
  filterMentionCandidates,
  findActiveMentionQuery,
  insertMentionCandidate,
  mentionsStillInText,
  primaryMentionInText,
  resolveMentionsInText,
  type ComposerMention,
} from "../assistantMentions";
import { useAssistant, type AssistantTurn } from "../assistantSession";
import { PreviewLightbox } from "./PreviewLightbox";
import { isImagePreviewUrl, resolveGenerationReference } from "../resolveGenerationReference";
import { useApp } from "../state";

const EXAMPLES = [
  "Photos of Sarah",
  "Beach vacation photos",
  "Edit the selected photo: make the sky dramatic",
  "Pictures with faces",
  "Videos from last year",
  "How many videos do I have?",
];

function AssistantIcon() {
  return (
    <svg className="assistant-icon" viewBox="0 0 24 24" aria-hidden>
      <path
        d="M12 3l1.4 4.3H18l-3.6 2.6 1.4 4.3L12 11.6 8.2 14.2l1.4-4.3L6 7.3h4.6L12 3z"
        fill="currentColor"
      />
      <path
        d="M19 14.5a2.5 2.5 0 0 1 0 5H17v1.5a1 1 0 0 1-2 0V19.5h-1a2.5 2.5 0 0 1 0-5h1v-1.5a1 1 0 0 1 2 0v1.5h2z"
        fill="currentColor"
        opacity="0.8"
      />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path
        d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function filterPills(filter: QueryFilter): string[] {
  const pills: string[] = [];
  if (filter.kind && filter.kind !== "any") pills.push(filter.kind);
  if (filter.peopleAny?.length) pills.push(...filter.peopleAny.map((name) => `of ${name}`));
  if (filter.personIds?.length) {
    pills.push(filter.personIds.length === 1 ? "selected person" : `${filter.personIds.length} people`);
  }
  if (filter.peopleExclude?.length) pills.push(...filter.peopleExclude.map((name) => `without ${name}`));
  if (filter.ratingMin != null) {
    pills.push(
      filter.ratingMax === filter.ratingMin ? `rating ${filter.ratingMin}` : `rating ≥ ${filter.ratingMin}`,
    );
  }
  if (filter.dateFrom) pills.push(String(new Date(filter.dateFrom).getUTCFullYear()));
  if (filter.hasFaces) pills.push("faces");
  if (filter.hasGeo === true) pills.push("on map");
  if (filter.placeCity || filter.placeQuery) pills.push(filter.placeCity || filter.placeQuery || "");
  if (filter.text) pills.push(filter.text);
  return pills.filter(Boolean);
}

function resultNoun(filter: QueryFilter | undefined, count: number): string {
  if (filter?.kind === "video") return count === 1 ? "video" : "videos";
  if (filter?.kind === "audio") return count === 1 ? "audio file" : "audio files";
  if (filter?.kind === "photo") return count === 1 ? "photo" : "photos";
  return count === 1 ? "item" : "items";
}

function speakText(text: string) {
  if (!window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

export function LibraryAssistant({
  variant = "page",
  contextLabel,
}: {
  variant?: "page" | "drawer";
  contextLabel?: string;
}) {
  const navigate = useNavigate();
  const session = useAssistant();
  const { locations } = useApp();
  const [input, setInput] = useState("");
  const [caret, setCaret] = useState(0);
  const [composerMentions, setComposerMentions] = useState<ComposerMention[]>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionHighlight, setMentionHighlight] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [chatReady, setChatReady] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; title: string } | null>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const filmstripRef = useRef<HTMLDivElement>(null);
  const mentionListId = useId();
  const startedGenerationIds = useRef(new Set<string>()).current;
  const spoken = useRef(new Set<string>());

  const contextSummary = useMemo(() => {
    const parts: string[] = [];
    if (session.currentLocation?.label) parts.push(session.currentLocation.label);
    else if (locations.length) parts.push(`${locations.length} librar${locations.length === 1 ? "y" : "ies"}`);
    if (session.selectedIds.length) {
      parts.push(
        `${session.selectedIds.length} selected`,
      );
    }
    return parts.join(" · ");
  }, [session.currentLocation, session.selectedIds.length, locations.length]);

  useEffect(() => {
    void clientApi
      .profileSettings()
      .then((settings) => {
        const caps = readAssistantCapabilities(settings);
        setEnabled(caps.enabled);
        setChatReady(Boolean(caps.chatUrl.trim()));
        setAutoSpeak(caps.autoSpeak);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const el = transcriptRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [session.turns, session.busy]);

  useEffect(() => {
    const strip = filmstripRef.current;
    if (!strip || !session.focusedFrameId) return;
    const focused = Array.from(strip.querySelectorAll<HTMLElement>("[data-frame-id]")).find(
      (el) => el.dataset.frameId === session.focusedFrameId,
    );
    focused?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
  }, [session.focusedFrameId, session.imageFrames.length]);

  useEffect(() => {
    if (!autoSpeak) return;
    const latest = [...session.turns].reverse().find((turn) => turn.role === "assistant");
    if (!latest || spoken.current.has(latest.id)) return;
    spoken.current.add(latest.id);
    speakText(latest.text);
  }, [autoSpeak, session.turns]);

  useEffect(() => {
    for (const turn of session.turns) {
      if (turn.generation?.state === "pending" && !startedGenerationIds.has(turn.id)) {
        startedGenerationIds.add(turn.id);
        void startGeneration(turn);
      }
    }
    // startGeneration closes over session helpers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.turns]);

  const recentPrompts = useMemo(() => {
    const seen = new Set<string>();
    const prompts: string[] = [];
    for (let i = session.turns.length - 1; i >= 0; i--) {
      const turn = session.turns[i];
      if (!turn || turn.role !== "user") continue;
      const text = turn.text.trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      prompts.push(text);
      if (prompts.length >= 6) break;
    }
    return prompts;
  }, [session.turns]);

  const mentionCandidates = useMemo(
    () =>
      buildMentionCandidates(session.imageFrames, session.selectedMedia, (id, variant) =>
        clientApi.mediaUrl(id, variant),
      ),
    [session.imageFrames, session.selectedMedia],
  );

  const activeMention = useMemo(() => findActiveMentionQuery(input, caret), [input, caret]);

  const filteredMentions = useMemo(() => {
    if (!activeMention || !mentionOpen) return [];
    return filterMentionCandidates(mentionCandidates, activeMention.query);
  }, [activeMention, mentionCandidates, mentionOpen]);

  useEffect(() => {
    setMentionHighlight(0);
  }, [activeMention?.query, mentionOpen]);

  useEffect(() => {
    setMentionHighlight((i) => Math.min(i, Math.max(0, filteredMentions.length - 1)));
  }, [filteredMentions.length]);

  useEffect(() => {
    if (!mentionCandidates.length) setMentionOpen(false);
  }, [mentionCandidates.length]);

  function resizeInput() {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }

  function syncMentionMenu(nextText: string, nextCaret: number) {
    const query = findActiveMentionQuery(nextText, nextCaret);
    setMentionOpen(Boolean(query && mentionCandidates.length > 0));
  }

  function applyPrompt(text: string) {
    setInput(text);
    setCaret(text.length);
    setComposerMentions((prev) => mentionsStillInText(text, prev));
    setMentionOpen(false);
    requestAnimationFrame(() => {
      resizeInput();
      inputRef.current?.focus();
    });
  }

  function pickMention(candidate: (typeof mentionCandidates)[number]) {
    const el = inputRef.current;
    const query = findActiveMentionQuery(input, caret);
    if (!query) {
      setMentionOpen(false);
      return;
    }
    const inserted = insertMentionCandidate(input, query, candidate);
    setInput(inserted.text);
    setCaret(inserted.caret);
    setComposerMentions((prev) => {
      const rest = prev.filter((m) => m.token !== inserted.mention.token);
      return [...rest, inserted.mention];
    });
    session.focusImageFrame(candidate.frameId);
    setMentionOpen(false);
    requestAnimationFrame(() => {
      resizeInput();
      if (!el) return;
      el.focus();
      el.setSelectionRange(inserted.caret, inserted.caret);
    });
  }

  function rememberImagePreview(url: string | undefined, mode: "image" | "video") {
    if (!url || mode !== "image" || !isImagePreviewUrl(url)) return;
    session.pushGeneratedFrame(url);
  }

  async function startGeneration(turn: AssistantTurn) {
    const generation = turn.generation;
    if (!generation) return;
    const isEnhanceOrSwap = generation.action === "enhance" || generation.action === "swap";
    const resolved = isEnhanceOrSwap
      ? { referenceImageDataUrl: undefined, referenceIds: undefined, error: undefined }
      : resolveGenerationReference({
          focusedFrame: session.focusedFrame,
          useSelected: generation.useSelected,
          useLastGenerated: generation.useLastGenerated,
        });
    if (resolved.error) {
      session.updateTurn(turn.id, {
        generation: { ...generation, state: "error", message: resolved.error },
      });
      return;
    }
    if (isEnhanceOrSwap && !generation.primaryFileId) {
      session.updateTurn(turn.id, {
        generation: { ...generation, state: "error", message: "Missing primary photo for enhance/swap." },
      });
      return;
    }
    session.updateTurn(turn.id, { generation: { ...generation, state: "running", progress: 0.05 } });
    try {
      const started = await clientApi.generateMedia(
        isEnhanceOrSwap
          ? {
              mode: generation.mode,
              prompt: generation.prompt,
              action: generation.action,
              primaryFileId: generation.primaryFileId,
              sources: generation.sources,
              faceFileId: generation.faceFileId,
              faceId: generation.faceId,
            }
          : {
              mode: generation.mode,
              prompt: generation.prompt,
              useLastGenerated: generation.useLastGenerated,
              referenceImageDataUrl: resolved.referenceImageDataUrl,
              referenceIds: resolved.referenceIds,
              size: generation.mode === "video" ? "1344x768" : "1024x1024",
            },
      );
      const taskId = started.task.id;
      const previewUrl = (started.task as { previewUrl?: string }).previewUrl;
      session.updateTurn(turn.id, {
        generation: {
          ...generation,
          state: started.task.state === "done" ? "done" : started.task.state === "error" ? "error" : "running",
          taskId,
          message: started.task.message,
          previewUrl,
        },
      });
      if (started.task.state === "done" || started.task.state === "error" || started.task.state === "cancelled") {
        if (started.task.state === "done") rememberImagePreview(previewUrl, generation.mode);
        return;
      }
      let misses = 0;
      const timer = window.setInterval(() => {
        void clientApi.tasks().then((payload) => {
          const job = payload.tasks.find((task) => task.id === taskId) as
            | (typeof payload.tasks)[number] & { previewUrl?: string }
            | undefined;
          if (!job) {
            // Job finished and aged out of the queue before we polled — avoid stuck "running".
            misses += 1;
            if (misses >= 3) {
              window.clearInterval(timer);
              session.updateTurn(turn.id, {
                generation: {
                  ...generation,
                  taskId,
                  state: "error",
                  message: "Generation finished before status could be read. Try again.",
                },
              });
            }
            return;
          }
          misses = 0;
          session.updateTurn(turn.id, {
            generation: {
              ...generation,
              taskId,
              state:
                job.state === "done"
                  ? "done"
                  : job.state === "error" || job.state === "cancelled"
                    ? "error"
                    : "running",
              progress: job.progress,
              message: job.message,
              previewUrl: job.previewUrl,
            },
          });
          if (job.state === "done") rememberImagePreview(job.previewUrl, generation.mode);
          if (job.state === "done" || job.state === "error" || job.state === "cancelled") {
            window.clearInterval(timer);
          }
        });
      }, 500);
    } catch (e) {
      session.updateTurn(turn.id, {
        generation: {
          ...generation,
          state: "error",
          message: e instanceof Error ? e.message : "Generation failed",
        },
      });
    }
  }

  async function send(text: string) {
    const q = text.trim();
    if (!q || session.busy || !enabled) return;
    setError(null);
    const liveMentions = resolveMentionsInText(text, composerMentions, mentionCandidates);
    const primary = primaryMentionInText(text, liveMentions);
    if (primary) {
      session.focusImageFrame(primary.frameId);
    }
    const focusedFrame =
      (primary && session.imageFrames.find((frame) => frame.id === primary.frameId)) ||
      session.focusedFrame;
    const mentionedTargets = liveMentions.map((m) => ({
      kind: m.kind,
      label: m.label,
      mediaId: m.mediaId,
    }));
    session.setBusy(true);
    session.appendTurn({ id: crypto.randomUUID(), role: "user", text: q });
    setInput("");
    setCaret(0);
    setComposerMentions([]);
    setMentionOpen(false);
    if (inputRef.current) inputRef.current.style.height = "auto";
    try {
      const result = await clientApi.assistantChat(q, session.selectedIds, {
        locationId: session.currentLocation?.id,
        locationLabel: session.currentLocation?.label,
        libraries: locations.map((loc) => ({
          id: loc.id,
          label: loc.label,
          kind: loc.kind,
          fileCount: loc.fileCount,
        })),
        selectedMedia: session.selectedMedia,
        hasImageTarget: Boolean(focusedFrame) || mentionedTargets.length > 0,
        focusedMediaId:
          focusedFrame?.kind === "library"
            ? focusedFrame.mediaId
            : primary?.kind === "library"
              ? primary.mediaId
              : undefined,
        mentionedTargets: mentionedTargets.length ? mentionedTargets : undefined,
      });
      pushResult(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Assistant failed");
    } finally {
      session.setBusy(false);
    }
  }

  function pushResult(result: AssistantChatResponse) {
    session.appendTurn({
      id: crypto.randomUUID(),
      role: "assistant",
      text: result.reply,
      filter: result.filter,
      navigateFilter: result.navigateFilter,
      resultCount: result.resultCount,
      sampleIds: result.sampleIds,
      list: result.list,
      confirm: result.confirmAction
        ? { ...result.confirmAction, state: "pending" }
        : undefined,
      generation: result.generation
        ? { ...result.generation, state: "pending" }
        : undefined,
    });
  }

  function openResults(turn: AssistantTurn) {
    if (!turn.filter) return;
    session.pushSearch(turn.filter);
    session.requestBrowse(turn.filter);
    navigate("/browse");
  }

  function undo() {
    const history = session.searchHistory;
    if (!history.length) return;
    const previous = history.length > 1 ? history[history.length - 2]! : { sort: "newest" as const };
    session.undoSearch();
    session.requestBrowse(previous);
    navigate("/browse");
  }

  function listen() {
    type Rec = {
      lang: string;
      interimResults: boolean;
      onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onerror: (() => void) | null;
      onend: (() => void) | null;
      start: () => void;
    };
    const host = window as Window & {
      SpeechRecognition?: new () => Rec;
      webkitSpeechRecognition?: new () => Rec;
    };
    const Ctor = host.SpeechRecognition || host.webkitSpeechRecognition;
    if (!Ctor) {
      setError("Voice input is not available in this browser.");
      return;
    }
    const rec = new Ctor();
    rec.lang = "en-US";
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (event) => {
      const said = event.results[0]?.[0]?.transcript ?? "";
      if (said) applyPrompt(said);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  const shellClass = variant === "drawer" ? "assistant-shell assistant-shell--drawer" : "assistant-shell";

  return (
    <>
    <div className={`assistant-panel ${variant === "drawer" ? "assistant-panel--drawer" : ""}`}>
      <div className={shellClass}>
        <header className="assistant-header">
          <div className="assistant-header-row">
            <div className="assistant-header-main">
              <div className="assistant-header-icon">
                <AssistantIcon />
              </div>
              <div className="assistant-header-text">
                <h1 className="assistant-title">Assistant</h1>
                <p className="assistant-subtitle">
                  {contextSummary
                    ? `${contextSummary} · Click a thumbnail to target it, type @ to mention it, or × to remove it.`
                    : contextLabel
                      ? contextLabel
                      : "Search the library, edit selected or generated photos, and generate media. Type @ to mention a target. Ctrl+/ focuses this chat."}
                </p>
              </div>
            </div>
            <button type="button" className="btn assistant-new-chat-btn" onClick={() => session.clearSession()}>
              New chat
            </button>
          </div>
          <div className="assistant-status-row">
            <span className={`assistant-status ${enabled ? "assistant-status--ok" : "assistant-status--off"}`}>
              <span className="assistant-status-dot" />
              <span className="assistant-status-label">
                {!enabled
                  ? "Assistant off"
                  : chatReady
                    ? "Library search and chat ready"
                    : "Library search ready"}
              </span>
            </span>
            <button
              type="button"
              className="btn assistant-new-chat-btn"
              disabled={!session.searchHistory.length}
              onClick={undo}
            >
              Undo search
            </button>
          </div>
        </header>

        {!enabled ? (
          <div className="assistant-unavailable">
            <AssistantIcon />
            <p>The assistant is turned off for this profile.</p>
            <button type="button" className="btn primary" onClick={() => navigate("/settings/account#assistant-settings")}>
              Open assistant settings
            </button>
          </div>
        ) : (
          <div className="assistant-body">
            <div className="assistant-transcript" ref={transcriptRef}>
              {session.turns.length === 0 ? (
                <div className="assistant-welcome">
                  <div className="assistant-welcome-icon">
                    <AssistantIcon />
                  </div>
                  <h2 className="assistant-welcome-title">Ask about your library</h2>
                  <p className="assistant-welcome-hint">
                    Search works without a chat model. Organize, duplicate scan, and analysis wait for confirmation.
                    Generated images stay here until you save them.
                  </p>
                  <div className="assistant-examples">
                    {EXAMPLES.map((example) => (
                      <button
                        key={example}
                        type="button"
                        className="assistant-example-chip"
                        disabled={session.busy}
                        onClick={() => void send(example)}
                      >
                        {example}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                session.turns.map((turn) => (
                  <article
                    key={turn.id}
                    className={`assistant-message assistant-message--${turn.role}`}
                  >
                    <div className="assistant-message-label">
                      {turn.role === "user" ? "You" : "Assistant"}
                      {turn.role === "assistant" ? (
                        <button
                          type="button"
                          className="assistant-speak-btn"
                          onClick={() => speakText(turn.text)}
                          aria-label="Speak reply"
                        >
                          Speak
                        </button>
                      ) : null}
                    </div>
                    <div className={`assistant-bubble assistant-bubble--${turn.role}`}>
                      {turn.role === "user" ? (
                        <button
                          type="button"
                          className="assistant-bubble-reuse"
                          onClick={() => applyPrompt(turn.text)}
                        >
                          {turn.text}
                        </button>
                      ) : (
                        turn.text
                      )}
                    </div>
                    {turn.filter && turn.navigateFilter ? (
                      <div className="assistant-result-card">
                        <div className="assistant-result-copy">
                          <span className="assistant-result-count">
                            {turn.resultCount ?? 0} {resultNoun(turn.filter, turn.resultCount ?? 0)}
                          </span>
                          <span className="assistant-result-hint">Filters stay on this search until you undo.</span>
                          <div className="assistant-filter-pills">
                            {filterPills(turn.filter).map((pill) => (
                              <span key={pill} className="assistant-filter-pill">
                                {pill}
                              </span>
                            ))}
                          </div>
                        </div>
                        <button type="button" className="btn primary assistant-result-btn" onClick={() => openResults(turn)}>
                          View {turn.resultCount ?? 0} {resultNoun(turn.filter, turn.resultCount ?? 0)}
                        </button>
                      </div>
                    ) : turn.sampleIds?.length && turn.resultCount != null && !turn.filter ? (
                      <div className="assistant-result-card">
                        <div className="assistant-result-copy">
                          <span className="assistant-result-count">
                            {turn.resultCount} selected
                          </span>
                          <span className="assistant-result-hint">From your current Browse selection.</span>
                        </div>
                        <button
                          type="button"
                          className="btn primary assistant-result-btn"
                          onClick={() => navigate("/browse")}
                        >
                          View in Browse
                        </button>
                      </div>
                    ) : null}
                    {turn.sampleIds?.length ? (
                      <div className="assistant-block--photo-strip">
                        {turn.sampleIds.map((id) => (
                          <span key={id} className="assistant-photo-thumb">
                            <img src={clientApi.mediaUrl(id, "thumb")} alt="" />
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {turn.list ? (
                      <div className="assistant-block--person-list">
                        {turn.list.items.map((item) => (
                          <div key={item.id} className="assistant-person-row">
                            <span className="assistant-person-avatar" aria-hidden>
                              {item.name.slice(0, 1).toUpperCase()}
                            </span>
                            <span>{item.name}</span>
                            {item.detail ? <span className="assistant-result-hint">{item.detail}</span> : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {turn.confirm?.state === "pending" ? (
                      <div className="assistant-pending-card">
                        <div className="assistant-pending-copy">
                          <div className="assistant-pending-title">Confirm before running</div>
                          <div className="assistant-pending-summary">{turn.confirm.label}</div>
                        </div>
                        <div className="assistant-pending-actions">
                          <button
                            type="button"
                            className="btn primary"
                            onClick={() => {
                              const pending = turn.confirm;
                              if (!pending) return;
                              void clientApi
                                .assistantConfirm(pending.id, {
                                  locationId: session.currentLocation?.id,
                                })
                                .then((result) => {
                                  session.updateTurn(turn.id, {
                                    confirm: {
                                      ...pending,
                                      state: result.ok ? "done" : "cancelled",
                                      message: result.message,
                                    },
                                  });
                                });
                            }}
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() =>
                              session.updateTurn(turn.id, {
                                confirm: turn.confirm ? { ...turn.confirm, state: "cancelled" } : undefined,
                              })
                            }
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : null}
                    {turn.confirm && turn.confirm.state !== "pending" && turn.confirm.message ? (
                      <p className="assistant-result-hint">{turn.confirm.message}</p>
                    ) : null}
                    {turn.generation ? (
                      <div className="assistant-block--pending-generation">
                        <p className="assistant-pending-generation-label">
                          {turn.generation.useSelected
                            ? turn.generation.mode === "video"
                              ? "Animate selected"
                              : "Edit selected"
                            : turn.generation.mode === "video"
                              ? "Video"
                              : "Image"}{" "}
                          · {turn.generation.state}
                        </p>
                        <div className="assistant-pending-generation-progress">
                          <div
                            className="assistant-pending-generation-progress-fill"
                            style={{ width: `${Math.round((turn.generation.progress ?? (turn.generation.state === "pending" ? 0.2 : 0)) * 100)}%` }}
                          />
                        </div>
                        {turn.generation.message ? (
                          <p className="generation-progress-status">{turn.generation.message}</p>
                        ) : null}
                        {turn.generation.previewUrl ? (
                          <button
                            type="button"
                            className="assistant-generated-preview"
                            aria-label="View generated media full screen"
                            onClick={() =>
                              setLightbox({
                                url: turn.generation!.previewUrl!,
                                title:
                                  turn.generation!.mode === "video"
                                    ? "Generated video"
                                    : "Generated image",
                              })
                            }
                          >
                            {turn.generation.mode === "video" ||
                            !isImagePreviewUrl(turn.generation.previewUrl) ? (
                              <video src={turn.generation.previewUrl} muted playsInline />
                            ) : (
                              <img src={turn.generation.previewUrl} alt="" />
                            )}
                          </button>
                        ) : null}
                        {turn.generation.state === "done" && turn.generation.previewUrl ? (
                          <div className="assistant-generation-actions">
                            <button
                              type="button"
                              className="btn primary"
                              onClick={() =>
                                void clientApi
                                  .saveGenerated({
                                    url: turn.generation!.previewUrl!,
                                    prompt: turn.generation!.prompt,
                                  })
                                  .then(() =>
                                    session.updateTurn(turn.id, {
                                      generation: {
                                        ...turn.generation!,
                                        state: "saved",
                                        message:
                                          "Saved. Import it from a library folder upload when you want it on disk.",
                                      },
                                    }),
                                  )
                              }
                            >
                              Save
                            </button>
                          </div>
                        ) : null}
                        {turn.generation.taskId && turn.generation.state === "running" ? (
                          <button
                            type="button"
                            className="btn assistant-pending-generation-cancel"
                            onClick={() => void clientApi.cancelTask(turn.generation!.taskId!)}
                          >
                            Cancel
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                ))
              )}
              {session.busy ? (
                <article className="assistant-message assistant-message--assistant">
                  <div className="assistant-message-label">Assistant</div>
                  <div className="assistant-bubble assistant-bubble--assistant assistant-bubble--typing">
                    <span className="assistant-typing" aria-hidden>
                      <span />
                      <span />
                      <span />
                    </span>
                    <span className="assistant-typing-text">Thinking</span>
                  </div>
                </article>
              ) : null}
            </div>
          </div>
        )}

        {session.imageFrames.length > 0 ? (
          <div
            className="assistant-filmstrip"
            role="listbox"
            aria-label="Image context"
            ref={filmstripRef}
          >
            {session.imageFrames.map((frame) => {
              const focused = frame.id === session.focusedFrameId;
              const src =
                frame.kind === "library" ? clientApi.mediaUrl(frame.mediaId, "thumb") : frame.url;
              const fullSrc =
                frame.kind === "library"
                  ? clientApi.mediaUrl(frame.mediaId, "preview")
                  : frame.url;
              const label =
                frame.kind === "library" ? "Library photo" : "Generated image";
              return (
                <div
                  key={frame.id}
                  className={`assistant-filmstrip-item${focused ? " assistant-filmstrip-item--focused" : ""}`}
                  role="option"
                  aria-selected={focused}
                  data-frame-id={frame.id}
                >
                  <button
                    type="button"
                    aria-pressed={focused}
                    aria-label={focused ? `${label}, current target` : `Use ${label.toLowerCase()} as target`}
                    className={`assistant-filmstrip-thumb${focused ? " assistant-filmstrip-thumb--focused" : ""}`}
                    title="Click to target · Double-click to view full screen"
                    onClick={() => session.focusImageFrame(frame.id)}
                    onDoubleClick={() => setLightbox({ url: fullSrc, title: label })}
                  >
                    <img src={src} alt="" />
                  </button>
                  <button
                    type="button"
                    className="assistant-filmstrip-remove"
                    aria-label={`Remove ${label.toLowerCase()} from selection`}
                    title="Remove from selection"
                    onClick={(e) => {
                      e.stopPropagation();
                      session.removeImageFrame(frame.id);
                    }}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        ) : null}

        <form
          className="assistant-composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          {error ? <p className="assistant-error">{error}</p> : null}
          {recentPrompts.length ? (
            <div className="assistant-recent-prompts">
              <button
                type="button"
                className="assistant-recent-prompts-toggle"
                onClick={() => setRecentOpen((open) => !open)}
              >
                <span className="assistant-recent-prompts-chevron">{recentOpen ? "▾" : "▸"}</span>
                <span className="assistant-recent-prompts-label">Recent prompts</span>
              </button>
              {recentOpen ? (
                <div className="assistant-chips-row">
                  {recentPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="assistant-example-chip assistant-prompt-reuse-chip"
                      onClick={() => applyPrompt(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="assistant-input-row">
            <div className="assistant-input-wrap">
              {mentionOpen && filteredMentions.length > 0 ? (
                <ul
                  id={mentionListId}
                  className="assistant-mention-menu"
                  role="listbox"
                  aria-label="Mention image"
                >
                  {filteredMentions.map((candidate, index) => {
                    const active = index === mentionHighlight;
                    return (
                      <li key={candidate.frameId} role="presentation">
                        <button
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={`assistant-mention-option${active ? " assistant-mention-option--active" : ""}`}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            pickMention(candidate);
                          }}
                          onMouseEnter={() => setMentionHighlight(index)}
                        >
                          {candidate.thumbSrc ? (
                            <img className="assistant-mention-thumb" src={candidate.thumbSrc} alt="" />
                          ) : (
                            <span className="assistant-mention-thumb assistant-mention-thumb--empty" />
                          )}
                          <span className="assistant-mention-copy">
                            <span className="assistant-mention-label">{candidate.label}</span>
                            <span className="assistant-mention-meta">
                              {candidate.kind === "library" ? "Selected" : "Generated"}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              <textarea
                id="assistant-input"
                ref={inputRef}
                className="assistant-input"
                rows={1}
                value={input}
                disabled={!enabled || session.busy}
                placeholder={mentionCandidates.length ? "Ask… (@ to target)" : "Ask…"}
                aria-label="Assistant prompt"
                aria-autocomplete="list"
                aria-controls={mentionOpen ? mentionListId : undefined}
                aria-expanded={mentionOpen && filteredMentions.length > 0}
                onChange={(e) => {
                  const next = e.target.value;
                  const nextCaret = e.target.selectionStart ?? next.length;
                  setInput(next);
                  setCaret(nextCaret);
                  setComposerMentions((prev) => mentionsStillInText(next, prev));
                  syncMentionMenu(next, nextCaret);
                  resizeInput();
                }}
                onClick={(e) => {
                  const nextCaret = e.currentTarget.selectionStart ?? input.length;
                  setCaret(nextCaret);
                  syncMentionMenu(input, nextCaret);
                }}
                onSelect={(e) => {
                  const nextCaret = e.currentTarget.selectionStart ?? input.length;
                  setCaret(nextCaret);
                  syncMentionMenu(input, nextCaret);
                }}
                onKeyDown={(e) => {
                  if (mentionOpen && filteredMentions.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionHighlight((i) => Math.min(i + 1, filteredMentions.length - 1));
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionHighlight((i) => Math.max(i - 1, 0));
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      const chosen = filteredMentions[mentionHighlight];
                      if (chosen) {
                        e.preventDefault();
                        pickMention(chosen);
                        return;
                      }
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setMentionOpen(false);
                      return;
                    }
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send(input);
                  }
                }}
              />
            </div>
            <button
              type="button"
              className={`btn assistant-voice-btn ${listening ? "assistant-voice-btn--active" : ""}`}
              disabled={!enabled || session.busy}
              onClick={listen}
              aria-label="Voice input"
            >
              {listening ? "…" : "Voice"}
            </button>
            <button type="submit" className="btn primary assistant-send-btn" disabled={!enabled || session.busy || !input.trim()}>
              <SendIcon />
              <span className="assistant-send-label">Send</span>
            </button>
          </div>
        </form>
      </div>
    </div>
    {lightbox ? (
      <PreviewLightbox
        url={lightbox.url}
        title={lightbox.title}
        onClose={() => setLightbox(null)}
      />
    ) : null}
    </>
  );
}
