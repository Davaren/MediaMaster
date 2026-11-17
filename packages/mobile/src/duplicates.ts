import type { PhotoLibraryItem } from "./photoLibrary.js";

export type ExactDuplicateGroup = {
  key: string;
  items: PhotoLibraryItem[];
};

/** Exact match on file size + name within the device library only. */
export function findExactDuplicates(items: PhotoLibraryItem[]): ExactDuplicateGroup[] {
  const byKey = new Map<string, PhotoLibraryItem[]>();
  for (const item of items) {
    const size = item.sizeBytes ?? -1;
    const key = `${item.name.toLowerCase()}::${size}`;
    const list = byKey.get(key) ?? [];
    list.push(item);
    byKey.set(key, list);
  }
  return [...byKey.entries()]
    .filter(([, group]) => group.length > 1)
    .map(([key, group]) => ({ key, items: group }));
}
