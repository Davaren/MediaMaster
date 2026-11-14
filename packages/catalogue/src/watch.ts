import { watch, type FSWatcher } from "chokidar";
import type { CatalogService } from "./service.js";

const watchers = new Map<string, FSWatcher>();

export function watchMount(
  service: CatalogService,
  catalogId: string,
  rootPath: string,
  profileId: string,
): void {
  stopWatch(catalogId);
  const watcher = watch(rootPath, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 400, pollInterval: 100 },
    depth: 99,
  });
  let timer: NodeJS.Timeout | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void service.rescan(catalogId, profileId, { incremental: true });
    }, 750);
  };
  watcher.on("add", schedule);
  watcher.on("change", schedule);
  watcher.on("unlink", schedule);
  watcher.on("error", (err) => {
    console.error(`[watch] ${catalogId}`, err);
  });
  watchers.set(catalogId, watcher);
}

export function stopWatch(catalogId: string): void {
  const w = watchers.get(catalogId);
  if (w) {
    void w.close();
    watchers.delete(catalogId);
  }
}

export function stopAllWatches(): void {
  for (const id of [...watchers.keys()]) stopWatch(id);
}
