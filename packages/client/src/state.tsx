import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  HealthResponse,
  LocationSummary,
  SessionResponse,
  TaskProgress,
} from "@mediamaster/shared/browser";
import { en } from "@mediamaster/shared/browser";
import { clientApi } from "./api";

export type FinishedNotice = {
  id: string;
  type: string;
  state: "done" | "cancelled" | "error";
  error?: string;
  track: string;
};

type AppState = {
  connected: boolean;
  health: HealthResponse | null;
  session: SessionResponse | null;
  locations: LocationSummary[];
  catalogueTasks: TaskProgress[];
  aiTasks: TaskProgress[];
  indexingPaused: boolean;
  error: string | null;
  lastFinished: FinishedNotice | null;
  dismissLastFinished: () => void;
  refreshSession: () => Promise<void>;
  refreshLocations: () => Promise<void>;
  setIndexingPaused: (v: boolean) => void;
  messages: typeof en;
};

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [locations, setLocations] = useState<LocationSummary[]>([]);
  const [catalogueTasks, setCatalogueTasks] = useState<TaskProgress[]>([]);
  const [aiTasks, setAiTasks] = useState<TaskProgress[]>([]);
  const [indexingPaused, setIndexingPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFinished, setLastFinished] = useState<FinishedNotice | null>(null);
  const dismissLastFinished = useCallback(() => setLastFinished(null), []);

  const refreshSession = useCallback(async () => {
    const s = await clientApi.session();
    setSession(s);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void clientApi
      .getRestore()
      .then((restore) => {
        if (cancelled || !restore.browseTarget) return;
        // Assumption Q37: restore browse target only when landing on home
        const path = location.pathname;
        if (path !== "/" && path !== "/browse") return;
        if (
          restore.browseTarget !== path &&
          (restore.browseTarget.startsWith("/browse") || restore.browseTarget === "/")
        ) {
          history.replaceState(null, "", restore.browseTarget);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshLocations = useCallback(async () => {
    const { locations: locs } = await clientApi.locations();
    setLocations(locs);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function boot() {
      try {
        const h = await clientApi.health();
        if (cancelled) return;
        setHealth(h);
        setConnected(true);
        await refreshSession();
        await refreshLocations();
      } catch (e) {
        if (!cancelled) {
          setConnected(false);
          setError(e instanceof Error ? e.message : "Gateway unreachable");
        }
      }
    }
    void boot();
    const t = setInterval(() => {
      void clientApi
        .health()
        .then((h) => {
          setHealth(h);
          setConnected(true);
          setError(null);
          return refreshLocations();
        })
        .catch(() => setConnected(false));
    }, 4000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [refreshLocations, refreshSession]);

  useEffect(() => {
    if (!connected) return;

    const isTerminal = (state: string | undefined) =>
      state === "done" || state === "cancelled" || state === "error";

    /** Drop zombie rows left behind when the gateway restarts mid-job. */
    const reconcileRunningTasks = () => {
      void clientApi
        .tasks()
        .then((r) => {
          const running = (r.tasks ?? []).filter((t) => !isTerminal(t.state));
          setCatalogueTasks(running.filter((t) => t.track === "catalogue"));
          setAiTasks(running.filter((t) => t.track === "ai"));
        })
        .catch(() => undefined);
    };

    reconcileRunningTasks();
    const syncTimer = window.setInterval(reconcileRunningTasks, 5000);

    const es = new EventSource("/api/events");
    const onTask = (raw: MessageEvent) => {
      try {
        const data = JSON.parse(raw.data) as { task: TaskProgress };
        const task = data.task;
        const setList = task.track === "catalogue" ? setCatalogueTasks : setAiTasks;
        setList((prev) => {
          const next = prev.filter((t) => t.id !== task.id);
          if (isTerminal(task.state)) {
            setLastFinished({
              id: task.id,
              type: task.type || task.phase || "task",
              state: task.state as FinishedNotice["state"],
              error: task.message,
              track: task.track,
            });
            return next;
          }
          return [...next, task];
        });
      } catch {
        /* ignore */
      }
    };
    es.addEventListener("task.progress", onTask);
    es.addEventListener("task.finished", onTask);
    es.addEventListener("health", (raw) => {
      try {
        const data = JSON.parse((raw as MessageEvent).data) as { health: HealthResponse };
        setHealth(data.health);
        setConnected(true);
      } catch {
        /* */
      }
    });
    es.addEventListener("catalog.changed", () => {
      void refreshLocations();
    });
    es.addEventListener("profile.changed", () => {
      void refreshSession();
      void refreshLocations();
    });
    es.onopen = () => reconcileRunningTasks();
    es.onerror = () => setConnected(false);
    return () => {
      window.clearInterval(syncTimer);
      es.close();
    };
  }, [connected, refreshLocations, refreshSession]);

  const value = useMemo(
    () => ({
      connected,
      health,
      session,
      locations,
      catalogueTasks,
      aiTasks,
      indexingPaused,
      error,
      lastFinished,
      dismissLastFinished,
      refreshSession,
      refreshLocations,
      setIndexingPaused,
      messages: en,
    }),
    [
      connected,
      health,
      session,
      locations,
      catalogueTasks,
      aiTasks,
      indexingPaused,
      error,
      lastFinished,
      dismissLastFinished,
      refreshSession,
      refreshLocations,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("AppProvider missing");
  return v;
}
