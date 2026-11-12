import { newId, type TaskProgress } from "@mediamaster/shared";

export type AiEventListener = (event: {
  type: "task.progress" | "task.finished";
  task: TaskProgress;
}) => void;

type Job = {
  task: TaskProgress;
  cancel: boolean;
  timer?: NodeJS.Timeout;
};

export class AiQueue {
  private jobs = new Map<string, Job>();
  onEvent: AiEventListener = () => undefined;

  startFixture(profileId: string, durationMs = 30_000): TaskProgress {
    const id = newId();
    const task: TaskProgress = {
      id,
      profileId,
      track: "ai",
      type: "fixture_analyze",
      state: "running",
      phase: "analyzing",
      progress: 0,
      message: "AI fixture job",
      cancelable: true,
    };
    const job: Job = { task, cancel: false };
    this.jobs.set(id, job);
    this.emit("task.progress", task);

    const started = Date.now();
    const tick = () => {
      const j = this.jobs.get(id);
      if (!j) return;
      if (j.cancel) {
        j.task = { ...j.task, state: "cancelled", phase: "cancelled", message: "Cancelled" };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
        return;
      }
      const elapsed = Date.now() - started;
      const progress = Math.min(0.99, elapsed / durationMs);
      j.task = { ...j.task, progress, message: `AI fixture ${Math.round(progress * 100)}%` };
      this.emit("task.progress", j.task);
      if (elapsed >= durationMs) {
        j.task = { ...j.task, state: "done", phase: "done", progress: 1, message: "Done" };
        this.emit("task.finished", j.task);
        this.jobs.delete(id);
        return;
      }
      j.timer = setTimeout(tick, 250);
    };
    job.timer = setTimeout(tick, 250);
    return task;
  }

  cancel(taskId: string): boolean {
    const j = this.jobs.get(taskId);
    if (!j) return false;
    j.cancel = true;
    return true;
  }

  list(): TaskProgress[] {
    return [...this.jobs.values()].map((j) => j.task);
  }

  shutdown(): void {
    for (const j of this.jobs.values()) {
      if (j.timer) clearTimeout(j.timer);
    }
    this.jobs.clear();
  }

  private emit(type: "task.progress" | "task.finished", task: TaskProgress): void {
    this.onEvent({ type, task });
  }
}
