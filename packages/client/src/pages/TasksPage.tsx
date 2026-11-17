import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { clientApi } from "../api";
import { useApp } from "../state";
import type { TaskProgress } from "@mediamaster/shared/browser";

const JOB_TYPES = [
  "source_scan",
  "repair_scan",
  "repair_recover",
  "repair_apply",
  "straighten_batch",
  "brute_unlock",
  "analyze",
  "geocode",
  "upload",
  "ai_fixture",
];

export function TasksPage() {
  const { catalogueTasks, aiTasks, messages, locations } = useApp();
  const navigate = useNavigate();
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
    if (task.type === "repair_recover" || task.type === "repair_scan") {
      let jobId = task.id;
      try {
        if (task.message?.startsWith("{")) {
          const data = JSON.parse(task.message) as { jobId?: string };
          if (data.jobId) jobId = data.jobId;
        }
      } catch {
        /* use task.id */
      }
      const locationId = locations[0]?.id;
      sessionStorage.setItem(
        "wizard:repair",
        JSON.stringify({ jobId, locationId, type: task.type }),
      );
      navigate("/tools/repair");
      return;
    }
    if (!task.message?.startsWith("{") && task.type !== "organize") return;
    try {
      const data = task.message?.startsWith("{") ? JSON.parse(task.message) : null;
      sessionStorage.setItem(`wizard:result:${task.id}`, JSON.stringify({ type: task.type, data, message: task.message }));
      alert(`Saved wizard result for ${task.type}. Open Tools to review organize/send plans.`);
    } catch {
      sessionStorage.setItem(`wizard:result:${task.id}`, task.message || "");
      alert(task.message || "Job finished");
    }
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-header-main">
          <h1 className="page-title">{messages.tasks}</h1>
          <p className="page-sub">Catalogue and AI jobs across the library.</p>
        </div>
        <div className="page-header-actions">
          <button type="button" className="btn primary" onClick={() => void clientApi.startAiFixture(25_000)}>
            Start AI fixture job
          </button>
        </div>
      </div>
      <div className="toolbar">
        <div className="segmented">
          <button type="button" className={filter === "all" ? "active" : undefined} onClick={() => setFilter("all")}>
            All
          </button>
          {JOB_TYPES.map((t) => (
            <button
              key={t}
              type="button"
              className={filter === t ? "active" : undefined}
              onClick={() => setFilter(t)}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="empty-state">
          <h2>No tasks</h2>
          <p>Running and recent jobs will appear here.</p>
        </div>
      ) : null}

      {visible.map((t) => (
        <div key={t.id} className="task-row panel full" style={{ marginBottom: "0.5rem" }}>
          <div>
            <strong>{t.type}</strong> · {t.track} · {t.phase} · {t.state}
            {typeof t.progress === "number" ? ` · ${Math.round(t.progress * 100)}%` : ""}
            {t.message ? <div className="helper-text">{t.message}</div> : null}
          </div>
          <div className="toolbar" style={{ marginBottom: 0 }}>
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