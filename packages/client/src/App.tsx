import { NavLink, Route, Routes } from "react-router-dom";
import { useApp } from "./state";
import { BrowsePage } from "./pages/BrowsePage";
import { EditorPage } from "./pages/EditorPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SignInPage } from "./pages/SignInPage";
import { TasksPage } from "./pages/TasksPage";
import { ToolsPage } from "./pages/ToolsPage";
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
    messages,
    error,
  } = useApp();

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
              onClick={() => void clientApi.signOut().then(() => location.reload())}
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
          <Route path="/browse/albums/:albumId" element={<BrowsePage />} />
          <Route path="/browse/archived" element={<BrowsePage />} />
          <Route path="/browse/recently-deleted" element={<BrowsePage />} />
          <Route path="/tools/:tool" element={<ToolsPage />} />
          <Route path="/editor/:itemId" element={<EditorPage />} />
          <Route path="/editor" element={<EditorPage />} />
          <Route path="/settings/:section" element={<SettingsPage />} />
          <Route path="/tasks" element={<TasksPage />} />
          <Route path="/signin" element={<SignInPage />} />
        </Routes>
      </main>

      <footer className="tasks-bar" aria-label="Running tasks">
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
    </div>
  );
}
