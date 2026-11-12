import { clientApi } from "../api";
import { useApp } from "../state";

export function TasksPage() {
  const { catalogueTasks, aiTasks, messages } = useApp();

  return (
    <div>
      <h1 style={{ fontSize: "1.25rem" }}>{messages.tasks}</h1>
      <div className="toolbar">
        <button
          type="button"
          className="btn primary"
          onClick={() => void clientApi.startAiFixture(25_000)}
        >
          Start AI fixture job
        </button>
      </div>
      <section className="panel" style={{ marginBottom: "1rem" }}>
        <h2 style={{ fontSize: "1rem" }}>{messages.catalogueTrack}</h2>
        {catalogueTasks.length === 0 ? <p style={{ color: "var(--muted)" }}>No catalogue tasks</p> : null}
        {catalogueTasks.map((t) => (
          <div key={t.id} className="task-row">
            <span>
              {t.type} · {t.phase} · {t.message}
            </span>
            <button type="button" className="btn" onClick={() => void clientApi.cancelTask(t.id)}>
              {messages.cancelTask}
            </button>
          </div>
        ))}
      </section>
      <section className="panel">
        <h2 style={{ fontSize: "1rem" }}>{messages.aiTrack}</h2>
        {aiTasks.length === 0 ? <p style={{ color: "var(--muted)" }}>No AI tasks</p> : null}
        {aiTasks.map((t) => (
          <div key={t.id} className="task-row">
            <span>
              {t.type} · {t.phase} · {Math.round((t.progress ?? 0) * 100)}%
            </span>
            <button type="button" className="btn" onClick={() => void clientApi.cancelTask(t.id)}>
              {messages.cancelTask}
            </button>
          </div>
        ))}
      </section>
    </div>
  );
}
