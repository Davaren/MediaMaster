import path from "node:path";

/** Normalize absolute path for catalog reuse (Assumption Q5). */
export function normalizeLibraryPath(input: string): string {
  let resolved = path.resolve(input);
  // Unicode normalize
  resolved = resolved.normalize("NFC");
  // Windows: case-fold for reuse key
  if (process.platform === "win32") {
    resolved = resolved.toLowerCase();
    // Unify separators
    resolved = resolved.replace(/\//g, "\\");
  }
  return resolved;
}
