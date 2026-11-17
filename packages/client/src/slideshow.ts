/** Advance/retreat viewer index, optionally limited to a multi-item selection. */
export function stepViewerIndex(
  items: { id: string }[],
  index: number,
  scopeIds: string[] | null | undefined,
  direction: 1 | -1,
  wrap: boolean,
): number {
  if (!items.length) return index;

  // Only constrain to selection when it is an intentional multi-select.
  // A single selected id (normal open-click) must not trap the slideshow.
  if (scopeIds && scopeIds.length > 1) {
    const pos = scopeIds.indexOf(items[index]?.id || "");
    if (pos >= 0) {
      const len = scopeIds.length;
      for (let step = 1; step <= len; step++) {
        let nextPos = pos + direction * step;
        if (wrap) {
          nextPos = ((nextPos % len) + len) % len;
        } else if (nextPos < 0 || nextPos >= len) {
          return index;
        }
        const next = items.findIndex((i) => i.id === scopeIds[nextPos]);
        if (next >= 0 && next !== index) return next;
      }
      return index;
    }
  }

  const raw = index + direction;
  if (wrap) {
    if (raw < 0) return items.length - 1;
    if (raw >= items.length) return 0;
    return raw;
  }
  return Math.min(items.length - 1, Math.max(0, raw));
}
