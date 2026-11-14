import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { AssistantChatResponse, QueryFilter } from "@mediamaster/shared/browser";
import { readAssistantCapabilities } from "@mediamaster/shared/browser";
import { clientApi } from "../api";
import { useAssistant, type AssistantTurn } from "../assistantSession";

const EXAMPLES = [
  "Photos of Sarah",
  "Beach vacation photos",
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
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [chatReady, setChatReady] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [listening, setListening] = useState(false);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
const startedGenerationIds = new Set<string>();
  const spoken = useRef(new Set<string>());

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

  function resizeInput() {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }

  function applyPrompt(text: string) {
    setInput(text);
    requestAnimationFrame(() => {
      resizeInput();
      inputRef.current?.focus();
    });
  }

  async function startGeneration(turn: AssistantTurn) {
    const generation = turn.generation;
    if (!generation) return;
    if (generation.useLastGenerated && !session.lastGeneratedUrl) {
      session.updateTurn(turn.id, {
        generation: {
          ...generation,
          state: "error",
          message: "Generate an image first, then ask to animate it.",
        },
      });
      return;
    }
    session.updateTurn(turn.id, { generation: { ...generation, state: "running", progress: 0.05 } });
    try {
      const started = await clientApi.generateMedia({
        mode: generation.mode,
        prompt: generation.prompt,
        useLastGenerated: generation.useLastGenerated,
      });
      const taskId = started.task.id;
      session.updateTurn(turn.id, {
        generation: { ...generation, state: "running", taskId, message: started.task.message },
      });
      const timer = window.setInterval(() => {
        void clientApi.tasks().then((payload) => {
          const job = payload.tasks.find((task) => task.id === taskId) as
            | (typeof payload.tasks)[number] & { previewUrl?: string }
            | undefined;
          if (!job) return;
          session.updateTurn(turn.id, {
            generation: {
              ...generation,
              taskId,
              state: job.state === "done" ? "done" : job.state === "error" || job.state === "cancelled" ? "error" : "running",
              progress: job.progress,
              message: job.message,
              previewUrl: job.previewUrl,
            },
          });
          if (job.previewUrl) session.setLastGeneratedUrl(job.previewUrl);
          if (job.state === "done" || job.state === "error" || job.state === "cancelled") {
            window.clearInterval(timer);
          }
        });
      }, 800);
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
    session.setBusy(true);
    session.appendTurn({ id: crypto.randomUUID(), role: "user", text: q });
    setInput("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    try {
      const result = await clientApi.assistantChat(q, session.selectedIds);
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
                  {contextLabel
                    ? contextLabel
                    : "Search the library, confirm actions, and generate media. Ctrl+/ focuses this chat."}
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
                              void clientApi.assistantConfirm(pending.id).then((result) => {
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
                          {turn.generation.mode === "video" ? "Video" : "Image"} · {turn.generation.state}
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
                          <img className="assistant-generated-preview" src={turn.generation.previewUrl} alt="Generated preview" />
                        ) : null}
                        {turn.generation.state === "done" && turn.generation.previewUrl ? (
                          <button
                            type="button"
                            className="btn primary"
                            onClick={() =>
                              void clientApi
                                .saveGenerated({ url: turn.generation!.previewUrl!, prompt: turn.generation!.prompt })
                                .then(() =>
                                  session.updateTurn(turn.id, {
                                    generation: { ...turn.generation!, state: "saved", message: "Saved. Import it from a library folder upload when you want it on disk." },
                                  }),
                                )
                            }
                          >
                            Save
                          </button>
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
              <textarea
                id="assistant-input"
                ref={inputRef}
                className="assistant-input"
                rows={1}
                value={input}
                disabled={!enabled || session.busy}
                placeholder="Ask the library…"
                aria-label="Assistant prompt"
                onChange={(e) => {
                  setInput(e.target.value);
                  resizeInput();
                }}
                onKeyDown={(e) => {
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
  );
}
