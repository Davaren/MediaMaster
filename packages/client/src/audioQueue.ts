export type AudioQueueItem = { id: string; name: string };

const STORAGE_KEY = "mediamaster.audioQueue";

export type AudioQueueState = {
  items: AudioQueueItem[];
  index: number;
};

export function loadAudioQueue(): AudioQueueState {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return { items: [], index: 0 };
    const parsed = JSON.parse(raw) as AudioQueueState;
    if (!Array.isArray(parsed.items)) return { items: [], index: 0 };
    return {
      items: parsed.items.filter((i) => i && typeof i.id === "string"),
      index: Math.max(0, Number(parsed.index) || 0),
    };
  } catch {
    return { items: [], index: 0 };
  }
}

export function saveAudioQueue(state: AudioQueueState): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore quota */
  }
}

export function enqueueAudio(
  state: AudioQueueState,
  items: AudioQueueItem[],
): AudioQueueState {
  const seen = new Set(state.items.map((i) => i.id));
  const next = [...state.items];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    next.push(item);
  }
  return { items: next, index: state.index };
}

export function removeFromAudioQueue(state: AudioQueueState, id: string): AudioQueueState {
  const items = state.items.filter((i) => i.id !== id);
  let index = state.index;
  if (index >= items.length) index = Math.max(0, items.length - 1);
  return { items, index };
}

export function clearAudioQueue(): AudioQueueState {
  return { items: [], index: 0 };
}

const VIDEO_RESUME_KEY = "mediamaster.videoResume";

export function storeVideoResume(fileId: string, currentTime: number): void {
  try {
    sessionStorage.setItem(VIDEO_RESUME_KEY, JSON.stringify({ fileId, currentTime }));
  } catch {
    /* ignore */
  }
}

export function loadVideoResume(fileId: string): number | null {
  try {
    const raw = sessionStorage.getItem(VIDEO_RESUME_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { fileId?: string; currentTime?: number };
    if (parsed.fileId !== fileId) return null;
    const t = Number(parsed.currentTime);
    return Number.isFinite(t) && t > 0 ? t : null;
  } catch {
    return null;
  }
}
