import { Link, NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useApp } from "./state";
import { AssistantPage } from "./pages/AssistantPage";
import { BrowsePage } from "./pages/BrowsePage";
import { EditorPage } from "./pages/EditorPage";
import { GeneratePage } from "./pages/GeneratePage";
import { PeoplePage } from "./pages/PeoplePage";
import { SettingsPage } from "./pages/SettingsPage";
import { SignInPage } from "./pages/SignInPage";
import { TasksPage } from "./pages/TasksPage";
import { ToolsPage } from "./pages/ToolsPage";
import { PhoneBrowserPage } from "./pages/PhoneBrowserPage";
import { ComparePage } from "./pages/ComparePage";
import { LibraryAssistant } from "./components/LibraryAssistant";
import { clientApi } from "./api";

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

const icons = {
  brand: (
    <Icon>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </Icon>
  ),
  browse: (
    <Icon>
      <rect x="3" y="4" width="18" height="14" rx="2" />
      <path d="M3 14l4-3 3 2 4-4 5 5" />
    </Icon>
  ),
  people: (
    <Icon>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 19c1.5-3 3.5-4.5 6-4.5S16.5 16 18 19" />
      <circle cx="17" cy="9" r="2.5" />
    </Icon>
  ),
  generate: (
    <Icon>
      <path d="M12 3l1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5L12 3z" />
      <path d="M19 14l.8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8L19 14z" />
    </Icon>
  ),
  tools: (
    <Icon>
      <path d="M14.7 6.3a4 4 0 01-5.4 5.4L5 16v3h3l4.3-4.3a4 4 0 015.4-5.4z" />
    </Icon>
  ),
  tasks: (
    <Icon>
      <path d="M9 6h11M9 12h11M9 18h11" />
      <path d="M4 6h.01M4 12h.01M4 18h.01" />
    </Icon>
  ),
  settings: (
    <Icon>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9c.4.7 1.2 1 1.9 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" />
    </Icon>
  ),
  signIn: (
    <Icon>
      <path d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4" />
      <path d="M10 17l5-5-5-5" />
      <path d="M15 12H3" />
    </Icon>
  ),
  more: (
    <Icon>
      <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
    </Icon>
  ),
};

function RailLink({
  to,
  label,
  icon,
  end,
}: {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
}) {
  return (
    <NavLink
      to={to}
      end={end}
      title={label}
      aria-label={label}
      className={({ isActive }) => (isActive ? "active" : undefined)}
    >
      {icon}
      <span>{label}</span>
    </NavLink>
  );
}

export function App() {
  const {
    connected,
    health,
    session,
    catalogueTasks,
    aiTasks,
    indexingPaused,
    setIndexingPaused,
    lastFinished,
    dismissLastFinished,
    messages,
    error,
  } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [tasksExpanded, setTasksExpanded] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const onAssistantPage = location.pathname.startsWith("/assistant");
  const runningCount = catalogueTasks.length + aiTasks.length;
  const prevRunningCountRef = useRef(runningCount);

  useEffect(() => {
    if (lastFinished?.state === "done") dismissLastFinished();
    // Success notice clears on navigation; errors stay until dismissed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inTagField =
        (e.target as HTMLElement | null)?.id === "viewer-tag-input" ||
        (e.target as HTMLElement | null)?.getAttribute("aria-label") === "Tags";
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" && !inTagField) {
        e.preventDefault();
        const hub = document.getElementById("search-hub-input");
        if (hub) {
          hub.focus();
          return;
        }
        if (!location.pathname.startsWith("/browse")) {
          void navigate("/browse");
          window.setTimeout(() => document.getElementById("search-hub-input")?.focus(), 80);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        if (onAssistantPage) {
          document.getElementById("assistant-input")?.focus();
          return;
        }
        setAssistantOpen((open) => !open);
      } else if (e.key === "Escape") {
        setAssistantOpen(false);
        setMoreOpen(false);
      }
      void tag;
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onAssistantPage, location.pathname, navigate]);

  useEffect(() => {
    if (!assistantOpen) return;
    const timer = window.setTimeout(() => document.getElementById("assistant-input")?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [assistantOpen]);

  useEffect(() => {
    if (onAssistantPage) setAssistantOpen(false);
  }, [onAssistantPage]);

  useEffect(() => {
    setMoreOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    // Auto-expand only when work starts from idle — never re-open after the user hides.
    if (prevRunningCountRef.current === 0 && runningCount > 0) {
      setTasksExpanded(true);
    }
    prevRunningCountRef.current = runningCount;
  }, [runningCount]);

  const accountLabel = useMemo(
    () => session?.account?.displayName || session?.account?.email || messages.localDefaultProfile,
    [session, messages.localDefaultProfile],
  );

  const moreActive =
    location.pathname.startsWith("/settings") ||
    location.pathname.startsWith("/tasks") ||
    location.pathname.startsWith("/signin");

  return (
    <div className={`app-shell${moreOpen ? " more-open" : ""}`}>
      {!connected ? (
        <div className="banner" role="status">
          {messages.connectionLost}
          {error ? `: ${error}` : ""}
        </div>
      ) : null}

      <nav className="rail" aria-label="Primary">
        <p className="brand">
          <span className="brand-mark">{icons.brand}</span>
          <span className="brand-text">{messages.appName}</span>
        </p>
        <div className="rail-status" title={connected ? messages.connectionOk : messages.connectionLost}>
          <span className={`status-dot ${connected ? "ok" : "danger"}`} />
          <span>
            {connected
              ? `${messages.connectionOk} · ${health?.catalogue ?? "?"} / ${health?.ai ?? "?"}`
              : messages.connectionLost}
          </span>
        </div>

        <div className="rail-group">
          <p className="rail-group-label">Library</p>
          <RailLink to="/browse" label={messages.browse} icon={icons.browse} />
          <RailLink to="/people" label={messages.people} icon={icons.people} />
        </div>

        <div className="rail-group">
          <p className="rail-group-label">Create</p>
          <RailLink to="/generate" label="Generate" icon={icons.generate} />
        </div>

        <div className="rail-group">
          <p className="rail-group-label">Maintain</p>
          <RailLink to="/tools/duplicates" label={messages.tools} icon={icons.tools} />
          <RailLink to="/tasks" label={messages.tasks} icon={icons.tasks} />
        </div>

        <div className="rail-group">
          <p className="rail-group-label">Account</p>
          <RailLink to="/settings/account" label={messages.settings} icon={icons.settings} />
          {!session?.authenticated ? (
            <RailLink to="/signin" label={messages.signIn} icon={icons.signIn} />
          ) : null}
        </div>

        <div className="account-slot">
          <div className="account-name">{accountLabel}</div>
          <div className="account-profile">
            {messages.activeProfile}: <strong>{session?.profile.name}</strong>
          </div>
          {session?.authenticated ? (
            <button
              type="button"
              className="btn ghost"
              onClick={() => void clientApi.signOut().then(() => window.location.reload())}
            >
              <span>{messages.signOut}</span>
            </button>
          ) : null}
        </div>
      </nav>

      <main className="main">
        <Routes>
          <Route path="/" element={<BrowsePage />} />
          <Route path="/browse" element={<BrowsePage />} />
          <Route path="/browse/locations/:locationId" element={<BrowsePage />} />
          <Route path="/browse/locations/:locationId/phone" element={<PhoneBrowserPage />} />
          <Route path="/browse/albums/:albumId" element={<BrowsePage />} />
          <Route path="/browse/archived" element={<BrowsePage />} />
          <Route path="/browse/recently-deleted" element={<BrowsePage />} />
          <Route path="/browse/secure" element={<BrowsePage />} />
          <Route path="/tools/:tool" element={<ToolsPage />} />
          <Route path="/people" element={<PeoplePage />} />
          <Route path="/assistant" element={<AssistantPage />} />
          <Route path="/generate" element={<GeneratePage />} />
          <Route path="/editor/:itemId" element={<EditorPage />} />
          <Route path="/editor" element={<EditorPage />} />
          <Route path="/settings/:section" element={<SettingsPage />} />
          <Route path="/tasks" element={<TasksPage />} />
          <Route path="/signin" element={<SignInPage />} />
          <Route path="/compare" element={<ComparePage />} />
        </Routes>
      </main>

      <footer
        className={`tasks-bar${tasksExpanded ? " expanded" : ""}`}
        aria-label="Running tasks"
      >
        <button
          type="button"
          className="tasks-bar-summary"
          onClick={() => setTasksExpanded((v) => !v)}
          aria-expanded={tasksExpanded}
        >
          <span className={`status-dot ${runningCount ? "ok" : ""}`} />
          <strong>{runningCount ? `${runningCount} running` : "Idle"}</strong>
          <span className="muted">
            {indexingPaused ? messages.resumeIndexing : "Catalogue & AI tasks"}
          </span>
          <span className="muted" style={{ marginLeft: "auto" }}>
            {tasksExpanded ? "Hide" : "Show"}
          </span>
        </button>
        <div className="tasks-bar-body">
          {lastFinished ? (
            <div
              className={`task-finished-notice ${lastFinished.state === "error" ? "is-error" : "is-ok"}`}
              role="status"
            >
              <span>
                {lastFinished.type} {lastFinished.state}
                {lastFinished.error ? `: ${lastFinished.error}` : ""}
              </span>
              <Link to="/tasks">Tasks</Link>
              {lastFinished.state === "error" ? (
                <button type="button" className="btn" onClick={() => dismissLastFinished()}>
                  Dismiss
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="track">
            <h4>{messages.catalogueTrack}</h4>
            {catalogueTasks.length === 0 ? (
              <span className="muted">—</span>
            ) : (
              catalogueTasks.map((t) => (
                <div className="task-row" key={t.id}>
                  <span>{t.phase || t.type}</span>
                  <progress value={t.progress ?? 0} max={1} />
                  {t.cancelable ? (
                    <button type="button" className="btn" onClick={() => void clientApi.cancelTask(t.id)}>
                      {messages.cancelTask}
                    </button>
                  ) : null}
                </div>
              ))
            )}
          </div>
          <div className="track">
            <h4>{messages.aiTrack}</h4>
            {aiTasks.length === 0 ? (
              <span className="muted">—</span>
            ) : (
              aiTasks.map((t) => (
                <div className="task-row" key={t.id}>
                  <span>{t.phase || t.type}</span>
                  <progress value={t.progress ?? 0} max={1} />
                  {t.cancelable ? (
                    <button type="button" className="btn" onClick={() => void clientApi.cancelTask(t.id)}>
                      {messages.cancelTask}
                    </button>
                  ) : null}
                </div>
              ))
            )}
          </div>
          <div>
            <button
              type="button"
              className="btn"
              onClick={() => {
                const next = !indexingPaused;
                setIndexingPaused(next);
                void (next ? clientApi.pauseIndexing() : clientApi.resumeIndexing());
              }}
            >
              {indexingPaused ? messages.resumeIndexing : messages.pauseIndexing}
            </button>
          </div>
        </div>
      </footer>

      <nav className="bottom-tabs" aria-label="Mobile primary">
        <NavLink to="/browse" className={({ isActive }) => (isActive ? "active" : undefined)}>
          {icons.browse}
          Library
        </NavLink>
        <NavLink to="/people" className={({ isActive }) => (isActive ? "active" : undefined)}>
          {icons.people}
          People
        </NavLink>
        <NavLink to="/generate" className={({ isActive }) => (isActive ? "active" : undefined)}>
          {icons.generate}
          Generate
        </NavLink>
        <NavLink to="/tools/duplicates" className={({ isActive }) => (isActive ? "active" : undefined)}>
          {icons.tools}
          Tools
        </NavLink>
        <button
          type="button"
          className={moreActive || moreOpen ? "active" : undefined}
          onClick={() => setMoreOpen((v) => !v)}
        >
          {icons.more}
          More
        </button>
      </nav>

      {moreOpen ? (
        <div className="more-sheet" role="dialog" aria-label="More">
          <button type="button" className="more-sheet-backdrop" aria-label="Close more menu" onClick={() => setMoreOpen(false)} />
          <div className="more-sheet-panel">
            <Link to="/settings/account" onClick={() => setMoreOpen(false)}>
              {messages.settings}
            </Link>
            <Link to="/tasks" onClick={() => setMoreOpen(false)}>
              {messages.tasks}
            </Link>
            {!session?.authenticated ? (
              <Link to="/signin" onClick={() => setMoreOpen(false)}>
                {messages.signIn}
              </Link>
            ) : (
              <button
                type="button"
                className="btn ghost"
                onClick={() => void clientApi.signOut().then(() => window.location.reload())}
              >
                {messages.signOut}
              </button>
            )}
          </div>
        </div>
      ) : null}

      {assistantOpen && !onAssistantPage ? (
        <div className="assistant-drawer" role="dialog" aria-label="Assistant">
          <button
            type="button"
            className="assistant-drawer-backdrop"
            aria-label="Close assistant"
            onClick={() => setAssistantOpen(false)}
          />
          <div className="assistant-drawer-panel">
            <div className="assistant-drawer-header">
              <div className="assistant-drawer-header-main">
                <h2>Assistant</h2>
                <p className="assistant-drawer-context">{location.pathname}</p>
              </div>
              <button type="button" className="btn" onClick={() => setAssistantOpen(false)}>
                Close
              </button>
            </div>
            <LibraryAssistant variant="drawer" contextLabel={location.pathname} />
          </div>
        </div>
      ) : null}
      {onAssistantPage ? null : (
        <button
          type="button"
          className="assistant-fab"
          aria-label="Open assistant"
          onClick={() => setAssistantOpen(true)}
        >
          <svg viewBox="0 0 24 24" aria-hidden>
            <path
              d="M12 3l1.4 4.3H18l-3.6 2.6 1.4 4.3L12 11.6 8.2 14.2l1.4-4.3L6 7.3h4.6L12 3z"
              fill="currentColor"
            />
          </svg>
        </button>
      )}
    </div>
  );
}
