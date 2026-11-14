import { useEffect, useState } from "react";
import { clientApi } from "../api";
import { useApp } from "../state";
import type { TaskProgress } from "@mediamaster/shared/browser";

const JOB_TYPES = [
  "source_scan",
  "repair_scan",
  "straighten_batch",
  "brute_unlock",
  "analyze",
  "geocode",
  "upload",
  "ai_fixture",
];

export function TasksPage() {
  const { catalogueTasks, aiTasks, messages } = useApp();
  const [allTasks, setAllTasks] = useState<TaskProgress[]>([]);
  const [filter, setFilter] = useState<string>("all");

  useEffect(() => {
    const load = () => void clientApi.tasks().then((r) => setAllTasks(r.tasks as TaskProgress[]));
    void load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, []);

  const merged = [
    ...catalogueTasks,
    ...aiTasks,
    ...allTasks,
  ].filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i);

  const visible = merged.filter((t) => filter === "all" || t.type === filter);

  function reopenWizard(task: TaskProgress) {
    if (!task.message?.startsWith("{") && task.type !== "organize") return;
    try {
      const data = task.message?.startsWith("{") ? JSON.parse(task.message) : null;
      sessionStorage.setItem(`wizard:result:${task.id}`, JSON.stringify({ type: task.type, data, message: task.message }));
      alert(
        task.type === "repair_scan"
          ? `Repair scan finished: ${task.message}`
          : `Saved wizard result for ${task.type}. Open Tools to review organize/send plans.`,
      );
    } catch {
      sessionStorage.setItem(`wizard:result:${task.id}`, task.message || "");
      alert(task.message || "Job finished");
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: "1.25rem" }}>{messages.tasks}</h1>
      <div className="toolbar" style={{ flexWrap: "wrap" }}>
        <button type="button" className={`btn ${filter === "all" ? "primary" : ""}`} onClick={() => setFilter("all")}>
          All
        </button>
        {JOB_TYPES.map((t) => (
          <button key={t} type="button" className={`btn ${filter === t ? "primary" : ""}`} onClick={() => setFilter(t)}>
            {t}
          </button>
        ))}
        <button type="button" className="btn primary" onClick={() => void clientApi.startAiFixture(25_000)}>
          Start AI fixture job
        </button>
      </div>

      {visible.length === 0 ? <p style={{ color: "var(--muted)" }}>No tasks</p> : null}

      {visible.map((t) => (
        <div key={t.id} className="task-row panel" style={{ marginBottom: "0.5rem" }}>
          <div>
            <strong>{t.type}</strong> · {t.track} · {t.phase} · {t.state}
            {typeof t.progress === "number" ? ` · ${Math.round(t.progress * 100)}%` : ""}
            {t.message ? <div style={{ fontSize: "0.8rem", color: "var(--muted)" }}>{t.message}</div> : null}
          </div>
          <div className="toolbar">
            {(t.state === "done" || t.state === "error") && t.type !== "ai_fixture" ? (
              <button type="button" className="btn" onClick={() => reopenWizard(t)}>
                Reopen result
              </button>
            ) : null}
            {t.cancelable && t.state === "running" ? (
              <button type="button" className="btn" onClick={() => void clientApi.cancelTask(t.id)}>
                {messages.cancelTask}
              </button>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}