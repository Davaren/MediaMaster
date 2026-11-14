import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { QueryFilter } from "@mediamaster/shared/browser";

export type AssistantGenerationState = {
  mode: "image" | "video";
  prompt: string;
  useLastGenerated?: boolean;
  taskId?: string;
  progress?: number;
  previewUrl?: string;
  state: "pending" | "running" | "done" | "error" | "saved";
  message?: string;
};

export type AssistantConfirmState = {
  id: string;
  label: string;
  action: string;
  state: "pending" | "done" | "cancelled";
  message?: string;
};

export type AssistantTurn = {
  id: string;
  role: "user" | "assistant";
  text: string;
  filter?: QueryFilter;
  navigateFilter?: boolean;
  resultCount?: number;
  sampleIds?: string[];
  confirm?: AssistantConfirmState;
  generation?: AssistantGenerationState;
  list?: { kind: "people" | "locations"; items: Array<{ id: string; name: string; detail?: string }> };
};

type AssistantSessionValue = {
  turns: AssistantTurn[];
  busy: boolean;
  setBusy: (busy: boolean) => void;
  appendTurn: (turn: AssistantTurn) => void;
  updateTurn: (id: string, patch: Partial<AssistantTurn>) => void;
  clearSession: () => void;
  searchHistory: QueryFilter[];
  pushSearch: (filter: QueryFilter) => void;
  undoSearch: () => QueryFilter | null;
  browseFilter: QueryFilter | null;
  requestBrowse: (filter: QueryFilter) => void;
  ackBrowseFilter: () => void;
  selectedIds: string[];
  setSelectedIds: (ids: string[]) => void;
  lastGeneratedUrl: string | null;
  setLastGeneratedUrl: (url: string | null) => void;
};

const Ctx = createContext<AssistantSessionValue | null>(null);

export function AssistantProvider({ children }: { children: ReactNode }) {
  const [turns, setTurns] = useState<AssistantTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const [searchHistory, setSearchHistory] = useState<QueryFilter[]>([]);
  const [browseFilter, setBrowseFilter] = useState<QueryFilter | null>(null);
  const [selectedIds, setSelectedIdsState] = useState<string[]>([]);
  const [lastGeneratedUrl, setLastGeneratedUrl] = useState<string | null>(null);

  const appendTurn = useCallback((turn: AssistantTurn) => {
    setTurns((list) => [...list, turn]);
  }, []);

  const updateTurn = useCallback((id: string, patch: Partial<AssistantTurn>) => {
    setTurns((list) => list.map((turn) => (turn.id === id ? { ...turn, ...patch } : turn)));
  }, []);

  const clearSession = useCallback(() => {
    setTurns([]);
    setSearchHistory([]);
    setBusy(false);
  }, []);

  const pushSearch = useCallback((filter: QueryFilter) => {
    setSearchHistory((list) => [...list, filter]);
  }, []);

  const undoSearch = useCallback(() => {
    let previous: QueryFilter | null = null;
    setSearchHistory((list) => {
      const next = list.slice(0, -1);
      previous = next[next.length - 1] ?? { sort: "newest" };
      return next;
    });
    return previous;
  }, []);

  const requestBrowse = useCallback((filter: QueryFilter) => {
    setBrowseFilter({ ...filter });
  }, []);

  const ackBrowseFilter = useCallback(() => setBrowseFilter(null), []);

  const setSelectedIds = useCallback((ids: string[]) => {
    setSelectedIdsState((current) => {
      if (current.length === ids.length && current.every((id, i) => id === ids[i])) return current;
      return ids;
    });
  }, []);

  const value = useMemo(
    () => ({
      turns,
      busy,
      setBusy,
      appendTurn,
      updateTurn,
      clearSession,
      searchHistory,
      pushSearch,
      undoSearch,
      browseFilter,
      requestBrowse,
      ackBrowseFilter,
      selectedIds,
      setSelectedIds,
      lastGeneratedUrl,
      setLastGeneratedUrl,
    }),
    [
      turns,
      busy,
      appendTurn,
      updateTurn,
      clearSession,
      searchHistory,
      pushSearch,
      undoSearch,
      browseFilter,
      requestBrowse,
      ackBrowseFilter,
      selectedIds,
      setSelectedIds,
      lastGeneratedUrl,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAssistant(): AssistantSessionValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("Assistant session is unavailable");
  return ctx;
}
