import fs from "node:fs";
import path from "node:path";

export type PhotoLibraryPermission = "granted" | "denied" | "prompt";

export type PhotoLibraryItem = {
  id: string;
  name: string;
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
      .map((e) => ({ id: e.name, name: e.name }))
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

/** Placeholder until Capacitor Media / Photos APIs are linked on device builds. */
export class CapacitorPhotoLibraryStub implements PhotoLibrary {
  private state: PhotoLibraryPermission = "prompt";

  permissionState(): PhotoLibraryPermission {
    return this.state;
  }

  async requestPermission(): Promise<PhotoLibraryPermission> {
    // Real build: bridge to @capacitor-community/media or platform picker.
    this.state = "denied";
    return this.state;
  }

  async list(): Promise<PhotoLibraryItem[]> {
    if (this.state !== "granted") return [];
    return [];
  }

  async getThumbnail(_id: string): Promise<string> {
    throw new Error("Capacitor photo library not linked");
  }

  /** Test/dev hook to simulate granted access without native plugins. */
  simulateGrantedForDev(): void {
    this.state = "granted";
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
  return new CapacitorPhotoLibraryStub();
}