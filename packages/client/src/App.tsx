import { Link, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { useEffect, useState } from "react";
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
  const [assistantOpen, setAssistantOpen] = useState(false);
  const onAssistantPage = location.pathname.startsWith("/assistant");

  useEffect(() => {
    if (lastFinished?.state === "done") dismissLastFinished();
    // Success notice clears on navigation; errors stay until dismissed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        if (onAssistantPage) {
          document.getElementById("assistant-input")?.focus();
          return;
        }
        setAssistantOpen((open) => !open);
      } else if (e.key === "Escape") {
        setAssistantOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onAssistantPage]);

  useEffect(() => {
    if (!assistantOpen) return;
    const timer = window.setTimeout(() => document.getElementById("assistant-input")?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [assistantOpen]);

  useEffect(() => {
    if (onAssistantPage) setAssistantOpen(false);
  }, [onAssistantPage]);

  return (
    <div className="app-shell">
      <div className={`banner ${connected ? "ok" : ""}`} role="status">
        {connected
          ? `${messages.connectionOk} · catalogue ${health?.catalogue ?? "?"} · ai ${health?.ai ?? "?"}`
          : `${messages.connectionLost}${error ? `: ${error}` : ""}`}
      </div>

      <nav className="rail" aria-label="Primary">
        <p className="brand">{messages.appName}</p>
        <NavLink to="/browse" className={({ isActive }) => (isActive ? "active" : "")}>
          {messages.browse}
        </NavLink>
        <NavLink to="/people" className={({ isActive }) => (isActive ? "active" : "")}>
          {messages.people}
        </NavLink>
        <NavLink to="/assistant" className={({ isActive }) => (isActive ? "active" : "")}>
          {messages.assistant}
        </NavLink>
        <NavLink to="/generate" className={({ isActive }) => (isActive ? "active" : "")}>
          Generate
        </NavLink>
        <NavLink to="/tools/duplicates" className={({ isActive }) => (isActive ? "active" : "")}>
          {messages.tools}
        </NavLink>
        <NavLink to="/tasks" className={({ isActive }) => (isActive ? "active" : "")}>
          {messages.tasks}
        </NavLink>
        <NavLink to="/settings/account" className={({ isActive }) => (isActive ? "active" : "")}>
          {messages.settings}
        </NavLink>
        <NavLink to="/signin" className={({ isActive }) => (isActive ? "active" : "")}>
          {messages.signIn}
        </NavLink>
        <button type="button" className="btn rail-assistant" onClick={() => setAssistantOpen(true)}>
          Ask assistant
        </button>
        <div className="account-slot">
          <div>{session?.account?.displayName || session?.account?.email || messages.localDefaultProfile}</div>
          <div>
            {messages.activeProfile}: <strong style={{ color: "var(--text)" }}>{session?.profile.name}</strong>
          </div>
          {session?.authenticated ? (
            <button
              type="button"
              className="btn"
              style={{ marginTop: "0.5rem" }}
              onClick={() => void clientApi.signOut().then(() => window.location.reload())}
            >
              {messages.signOut}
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

      <footer className="tasks-bar" aria-label="Running tasks">
        {lastFinished ? (
          <div
            className="task-finished-notice"
            role="status"
            style={{
              gridColumn: "1 / -1",
              padding: "0.25rem 0.5rem",
              color: lastFinished.state === "error" ? "var(--danger)" : "var(--ok)",
              display: "flex",
              gap: "0.75rem",
              alignItems: "center",
            }}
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
            <span style={{ color: "var(--muted)" }}>—</span>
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
            <span style={{ color: "var(--muted)" }}>—</span>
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
      </footer>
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
