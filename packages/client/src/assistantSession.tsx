import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { AssistantSelectedMedia, QueryFilter } from "@mediamaster/shared/browser";
import {
  appendGeneratedFrame,
  focusedImageFrame,
  focusImageFrameInState,
  libraryMediaIds,
  reconcileImageFrames,
  removeImageFrameFromState,
  type AssistantImageFrame,
  type ImageFramesState,
} from "./imageFrames";

export type { AssistantImageFrame };

export type AssistantGenerationState = {
  mode: "image" | "video";
  prompt: string;
  useLastGenerated?: boolean;
  useSelected?: boolean;
  action?: "enhance" | "swap";
  primaryFileId?: string;
  sources?: Array<{ fileId: string; instruction: string }>;
  faceFileId?: string;
  faceId?: string;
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
  selectedMedia: AssistantSelectedMedia[];
  setSelectedMedia: (items: AssistantSelectedMedia[]) => void;
  currentLocation: { id: string; label: string } | null;
  setCurrentLocation: (loc: { id: string; label: string } | null) => void;
  imageFrames: AssistantImageFrame[];
  focusedFrameId: string | null;
  focusedFrame: AssistantImageFrame | null;
  focusImageFrame: (id: string) => void;
  removeImageFrame: (id: string) => void;
  pushGeneratedFrame: (url: string) => void;
};

const emptyFrames: ImageFramesState = { frames: [], focusedFrameId: null };

const Ctx = createContext<AssistantSessionValue | null>(null);

export function AssistantProvider({ children }: { children: ReactNode }) {
  const [turns, setTurns] = useState<AssistantTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const [searchHistory, setSearchHistory] = useState<QueryFilter[]>([]);
  const [browseFilter, setBrowseFilter] = useState<QueryFilter | null>(null);
  const [selectedIds, setSelectedIdsState] = useState<string[]>([]);
  const [selectedMedia, setSelectedMediaState] = useState<AssistantSelectedMedia[]>([]);
  const [currentLocation, setCurrentLocationState] = useState<{ id: string; label: string } | null>(null);
  const [imageStack, setImageStack] = useState<ImageFramesState>(emptyFrames);

  const appendTurn = useCallback((turn: AssistantTurn) => {
    setTurns((list) => [...list, turn]);
  }, []);

  const updateTurn = useCallback((id: string, patch: Partial<AssistantTurn>) => {
    setTurns((list) => list.map((turn) => (turn.id === id ? { ...turn, ...patch } : turn)));
  }, []);

  const focusImageFrame = useCallback((id: string) => {
    setImageStack((current) => focusImageFrameInState(current, id));
  }, []);

  const removeImageFrame = useCallback((id: string) => {
    let removedMediaId: string | undefined;
    let nextLibraryIds: string[] | undefined;

    setImageStack((current) => {
      const frame = current.frames.find((entry) => entry.id === id);
      if (!frame) return current;
      const next = removeImageFrameFromState(current, id);
      if (frame.kind === "library") {
        removedMediaId = frame.mediaId;
        nextLibraryIds = libraryMediaIds(next);
      }
      return next;
    });

    if (removedMediaId != null && nextLibraryIds) {
      setSelectedIdsState(nextLibraryIds);
      setSelectedMediaState((items) => items.filter((item) => item.id !== removedMediaId));
    }
  }, []);

  const pushGeneratedFrame = useCallback((url: string) => {
    setImageStack((current) => appendGeneratedFrame(current, url));
  }, []);

  const clearSession = useCallback(() => {
    setTurns([]);
    setSearchHistory([]);
    setBusy(false);
    setImageStack((current) =>
      reconcileImageFrames({ frames: [], focusedFrameId: null }, selectedIds),
    );
  }, [selectedIds]);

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
      setImageStack((stack) => reconcileImageFrames(stack, ids));
      return ids;
    });
  }, []);

  const setSelectedMedia = useCallback((items: AssistantSelectedMedia[]) => {
    setSelectedMediaState((current) => {
      if (
        current.length === items.length &&
        current.every(
          (item, i) =>
            item.id === items[i]?.id &&
            item.name === items[i]?.name &&
            item.kind === items[i]?.kind &&
            item.caption === items[i]?.caption &&
            item.captureTime === items[i]?.captureTime,
        )
      ) {
        return current;
      }
      return items;
    });
  }, []);

  const setCurrentLocation = useCallback((loc: { id: string; label: string } | null) => {
    setCurrentLocationState((current) => {
      if (current?.id === loc?.id && current?.label === loc?.label) return current;
      return loc;
    });
  }, []);

  const focusedFrame = useMemo(() => focusedImageFrame(imageStack), [imageStack]);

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
      selectedMedia,
      setSelectedMedia,
      currentLocation,
      setCurrentLocation,
      imageFrames: imageStack.frames,
      focusedFrameId: imageStack.focusedFrameId,
      focusedFrame,
      focusImageFrame,
      removeImageFrame,
      pushGeneratedFrame,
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
      selectedMedia,
      setSelectedMedia,
      currentLocation,
      setCurrentLocation,
      imageStack.frames,
      imageStack.focusedFrameId,
      focusedFrame,
      focusImageFrame,
      removeImageFrame,
      pushGeneratedFrame,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAssistant(): AssistantSessionValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("Assistant session is unavailable");
  return ctx;
}
