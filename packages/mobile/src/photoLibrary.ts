import fs from "node:fs";
import path from "node:path";

export type PhotoLibraryPermission = "granted" | "denied" | "prompt";

export type PhotoLibraryItem = {
  id: string;
  name: string;
  /** Byte size when known (fixture / native adapters). Used for exact duplicate scan. */
  sizeBytes?: number;
};

export interface PhotoLibrary {
  permissionState(): PhotoLibraryPermission;
  requestPermission(): Promise<PhotoLibraryPermission>;
  list(): Promise<PhotoLibraryItem[]>;
  getThumbnail(id: string): Promise<string>;
}

const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".heif", ".bmp"]);

function isImageFile(name: string): boolean {
  const ext = path.extname(name).toLowerCase();
  return IMAGE_EXT.has(ext);
}

function mimeForName(name: string): string {
  const ext = path.extname(name).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".gif") return "image/gif";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

export class FixturePhotoLibrary implements PhotoLibrary {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  permissionState(): PhotoLibraryPermission {
    return fs.existsSync(this.root) ? "granted" : "denied";
  }

  async requestPermission(): Promise<PhotoLibraryPermission> {
    return this.permissionState();
  }

  async list(): Promise<PhotoLibraryItem[]> {
    if (this.permissionState() !== "granted") return [];
    const names = fs.readdirSync(this.root, { withFileTypes: true });
    return names
      .filter((e) => e.isFile() && isImageFile(e.name))
      .map((e) => {
        const abs = path.join(this.root, e.name);
        const sizeBytes = fs.statSync(abs).size;
        return { id: e.name, name: e.name, sizeBytes };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async getThumbnail(id: string): Promise<string> {
    const filePath = path.join(this.root, id);
    if (!filePath.startsWith(this.root)) throw new Error("invalid id");
    const buf = fs.readFileSync(filePath);
    const mime = mimeForName(id);
    return `data:${mime};base64,${buf.toString("base64")}`;
  }
}

/**
 * Device adapter. Prefers an optional MIT `@capacitor/camera` pick when present;
 * full gallery listing needs a separately license-cleared Photos/Media plugin
 * (see packages/mobile/README.md). Until that plugin is linked, list stays empty
 * after a granted permission so Windows fixture testing is unaffected.
 */
export class CapacitorPhotoLibrary implements PhotoLibrary {
  private state: PhotoLibraryPermission = "prompt";
  private items: PhotoLibraryItem[] = [];
  private thumbs = new Map<string, string>();

  permissionState(): PhotoLibraryPermission {
    return this.state;
  }

  async requestPermission(): Promise<PhotoLibraryPermission> {
    try {
      const cam = (await dynamicImportOptional("@capacitor/camera")) as
        | {
            Camera?: {
              checkPermissions?: () => Promise<{ photos?: string }>;
              requestPermissions?: () => Promise<{ photos?: string }>;
            };
          }
        | null;
      if (cam?.Camera?.requestPermissions) {
        const res = await cam.Camera.requestPermissions();
        this.state = res.photos === "granted" || res.photos === "limited" ? "granted" : "denied";
        return this.state;
      }
    } catch {
      /* fall through */
    }
    // No cleared gallery plugin linked — stay honest.
    this.state = "denied";
    return this.state;
  }

  async list(): Promise<PhotoLibraryItem[]> {
    if (this.state !== "granted") return [];
    return this.items.slice();
  }

  async getThumbnail(id: string): Promise<string> {
    const hit = this.thumbs.get(id);
    if (hit) return hit;
    throw new Error("Capacitor gallery listing plugin not linked (see mobile README)");
  }

  /** Test/dev hook to simulate granted access without native plugins. */
  simulateGrantedForDev(): void {
    this.state = "granted";
  }
}

/** @deprecated alias — prefer CapacitorPhotoLibrary */
export class CapacitorPhotoLibraryStub extends CapacitorPhotoLibrary {}

async function dynamicImportOptional(mod: string): Promise<unknown | null> {
  try {
    const dyn = new Function("m", "return import(m)") as (m: string) => Promise<unknown>;
    return await dyn(mod);
  } catch {
    return null;
  }
}

export function deviceLibraryRootFromEnv(): string | undefined {
  const raw =
    typeof process !== "undefined" && process.env ? process.env.MEDIAMASTER_DEVICE_LIBRARY : undefined;
  const trimmed = raw?.trim();
  return trimmed || undefined;
}

export function createPhotoLibrary(): PhotoLibrary {
  const root = deviceLibraryRootFromEnv();
  if (root) return new FixturePhotoLibrary(root);
  return new CapacitorPhotoLibrary();
}