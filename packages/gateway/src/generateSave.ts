/**
 * Persist a generation preview into a library location via the existing upload path.
 */
import { newId, type ApiErrorCode } from "@mediamaster/shared";
import type { DeploymentDb } from "./db/deployment.js";
import type { WorkerClient } from "./workers.js";

export type GenerateSaveBody = {
  url?: string;
  prompt?: string;
  locationId?: string;
  fileName?: string;
};

export type GenerateSaveResult =
  | { ok: true; fileId?: string; uploadId: string; locationId: string; relativePath: string }
  | { ok: false; status: number; code: ApiErrorCode; message: string };

function decodePreview(url: string): { bytes: Buffer; mime: string; ext: string } | null {
  const trimmed = url.trim();
  if (trimmed.startsWith("data:")) {
    const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(trimmed);
    if (!match) return null;
    const mime = (match[1] || "application/octet-stream").toLowerCase();
    const isB64 = !!match[2];
    const payload = match[3] || "";
    const bytes = isB64
      ? Buffer.from(payload, "base64")
      : Buffer.from(decodeURIComponent(payload), "utf8");
    const ext = extFromMime(mime);
    return { bytes, mime, ext };
  }
  return null;
}

function extFromMime(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("mp4") || mime.includes("video")) return "mp4";
  if (mime.includes("webm")) return "webm";
  return "jpg";
}

async function fetchPreviewBytes(
  url: string,
): Promise<{ bytes: Buffer; mime: string; ext: string } | null> {
  const decoded = decodePreview(url);
  if (decoded) return decoded;
  if (!/^https?:\/\//i.test(url) && !url.startsWith("/")) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const mime = (res.headers.get("content-type") || "image/jpeg").split(";")[0]!.trim();
    const bytes = Buffer.from(await res.arrayBuffer());
    return { bytes, mime, ext: extFromMime(mime) };
  } catch {
    return null;
  }
}

function pickWritableLocation(
  db: DeploymentDb,
  profileId: string,
  preferredId?: string,
): { id: string; catalog_id: string } | null {
  if (preferredId) {
    const row = db
      .prepare(
        `SELECT id, catalog_id, kind FROM profile_mount WHERE id = ? AND profile_id = ?`,
      )
      .get(preferredId, profileId) as { id: string; catalog_id: string; kind: string } | undefined;
    if (row && row.kind !== "backup") return { id: row.id, catalog_id: row.catalog_id };
  }
  const row = db
    .prepare(
      `SELECT id, catalog_id FROM profile_mount
       WHERE profile_id = ? AND kind != 'backup'
       ORDER BY sort_order, label LIMIT 1`,
    )
    .get(profileId) as { id: string; catalog_id: string } | undefined;
  return row ?? null;
}

export async function saveGeneratedPreview(opts: {
  db: DeploymentDb;
  workers: WorkerClient;
  profileId: string;
  body: GenerateSaveBody;
}): Promise<GenerateSaveResult> {
  const url = opts.body.url?.trim();
  if (!url) {
    return { ok: false, status: 400, code: "invalid", message: "url required" };
  }
  const preview = await fetchPreviewBytes(url);
  if (!preview || preview.bytes.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "invalid",
      message: "Could not read generation preview bytes",
    };
  }
  const mount = pickWritableLocation(opts.db, opts.profileId, opts.body.locationId);
  if (!mount) {
    return {
      ok: false,
      status: 400,
      code: "invalid",
      message: "No writable library location; add a folder first",
    };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safePrompt = (opts.body.prompt || "generated")
    .trim()
    .slice(0, 40)
    .replace(/[^\w\-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "generated";
  const fileName =
    opts.body.fileName?.trim() || `MediaMaster-${safePrompt}-${stamp}.${preview.ext}`;
  const relativePath = fileName;
  const uploadId = newId();

  const start = await opts.workers.catalogue("/uploads/start", {
    method: "POST",
    body: JSON.stringify({
      id: uploadId,
      profileId: opts.profileId,
      locationId: mount.id,
      catalogId: mount.catalog_id,
      albumId: null,
      duplicatePolicy: "keep-both",
      files: [{ name: fileName, relativePath }],
    }),
  });
  if (!start.ok) {
    const err = await start.json().catch(() => ({}));
    return {
      ok: false,
      status: start.status,
      code: "upload_failed",
      message: typeof (err as { message?: string }).message === "string"
        ? (err as { message: string }).message
        : "Upload start failed",
    };
  }

  const fileRes = await opts.workers.catalogue(`/uploads/${uploadId}/files`, {
    method: "POST",
    body: JSON.stringify({
      index: 0,
      relativePath,
      contentBase64: preview.bytes.toString("base64"),
    }),
  });
  if (!fileRes.ok) {
    await opts.workers.catalogue(`/uploads/${uploadId}/cancel`, {
      method: "POST",
      body: "{}",
    }).catch(() => undefined);
    return {
      ok: false,
      status: fileRes.status,
      code: "upload_failed",
      message: "Failed to write generated file",
    };
  }
  const fileJson = (await fileRes.json()) as {
    file?: { fileId?: string; state?: string; message?: string };
  };
  await opts.workers.catalogue(`/uploads/${uploadId}/finish`, {
    method: "POST",
    body: "{}",
  });

  if (fileJson.file?.state === "failure") {
    return {
      ok: false,
      status: 400,
      code: "upload_failed",
      message: fileJson.file.message || "Generated file rejected",
    };
  }

  return {
    ok: true,
    fileId: fileJson.file?.fileId,
    uploadId,
    locationId: mount.id,
    relativePath,
  };
}

/** Exported for unit tests. */
export function decodePreviewForTests(url: string) {
  return decodePreview(url);
}
