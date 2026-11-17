import http from "node:http";
import {
  apiError,
  readAssistantCapabilities,
  type AssistantAction,
  type AssistantChatContext,
  type AssistantChatResponse,
  type AssistantLibraryRef,
  type AssistantSelectedMedia,
  type QueryFilter,
  type QueryResult,
} from "@mediamaster/shared";
import { loadAnalyzeSettings } from "./analyzeSettings.js";
import { defaultProfileSettings, type DeploymentDb } from "./db/deployment.js";
import { readSecret } from "./secrets.js";
import { toSessionResponse, type SessionRow } from "./session.js";
import type { WorkerClient } from "./workers.js";

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function profileSettings(db: DeploymentDb, profileId: string): Record<string, unknown> {
  const row = db.prepare(`SELECT json FROM profile_setting WHERE profile_id = ?`).get(profileId) as
    | { json: string }
    | undefined;
  return {
    ...defaultProfileSettings(),
    ...(row ? (JSON.parse(row.json) as Record<string, unknown>) : {}),
    ...loadAnalyzeSettings(db),
  };
}

function catalogIds(db: DeploymentDb, profileId: string): string[] {
  const mounts = db
    .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ?`)
    .all(profileId) as { catalog_id: string }[];
  return [...new Set(mounts.map((m) => m.catalog_id))];
}

function stringOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

function noun(filter: QueryFilter | undefined, count: number): string {
  const kind = filter?.kind;
  if (kind === "photo") return count === 1 ? "photo" : "photos";
  if (kind === "video") return count === 1 ? "video" : "videos";
  if (kind === "audio") return count === 1 ? "audio file" : "audio files";
  return count === 1 ? "item" : "items";
}

export async function handleAssistantChat(opts: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  db: DeploymentDb;
  workers: WorkerClient;
  session: SessionRow;
  dataDir: string;
}): Promise<void> {
  const { req, res, db, workers, session, dataDir } = opts;
  const body = (await readJson(req)) as {
    message?: string;
    selectedIds?: string[];
    context?: AssistantChatContext;
  };
  const message = body.message?.trim() || "";
  if (!message) {
    send(res, 400, apiError("invalid", "message required"));
    return;
  }
  const view = toSessionResponse(db, session);
  const settings = profileSettings(db, session.active_profile_id);
  const caps = readAssistantCapabilities(settings);
  const selectedIds = Array.isArray(body.selectedIds)
    ? body.selectedIds.filter((id) => typeof id === "string").slice(0, 12)
    : [];
  const context = normalizeChatContext(body.context, selectedIds, db, session.active_profile_id);
  const apiKey =
    readSecret(db, dataDir, stringOrNull(settings.assistantChatApiKeyPtr)) ||
    readSecret(db, dataDir, stringOrNull(settings.remoteLlmApiKeyPtr)) ||
    undefined;
  const systemPrompt =
    typeof settings.agentPrompt === "string" && settings.agentPrompt.trim()
      ? settings.agentPrompt.trim()
      : undefined;
  const aiRes = await workers.ai("/assistant/chat", {
    method: "POST",
    body: JSON.stringify({
      profileId: session.active_profile_id,
      message,
      capabilities: caps,
      chatEndpoint: {
        url: caps.chatUrl,
        model: caps.chatModel,
        apiKey,
        systemPrompt,
      },
      selectedIds,
      context,
      catalogIds: catalogIds(db, session.active_profile_id),
      restriction: view.restriction,
    }),
  });
  const turn = (await aiRes.json()) as AssistantChatResponse;
  if (!aiRes.ok) {
    send(res, aiRes.status, turn);
    return;
  }

  if (turn.filter?.nsfwMode === "only" && view.restriction === "block_nsfw") {
    send(res, 200, {
      ...turn,
      filter: undefined,
      navigateFilter: false,
      tool: "chat",
      reply: "NSFW items are hidden for this profile, so that search is unavailable.",
    });
    return;
  }

  if (
    turn.generation &&
    view.restriction === "block_nsfw" &&
    /\b(nsfw|nude|naked|porn)\b/i.test(turn.generation.prompt)
  ) {
    send(res, 200, {
      reply: "This profile blocks NSFW output, so I won't start that generation.",
      tool: "chat",
    });
    return;
  }

  let enriched = await enrichTurn(turn, {
    db,
    workers,
    profileId: session.active_profile_id,
    restriction: view.restriction,
    selectedIds,
    message,
    locationId: context.locationId,
  });

  if (enriched.confirmAction && !caps.confirmDestructive) {
    const confirmed = await workers.ai("/assistant/confirm", {
      method: "POST",
      body: JSON.stringify({ id: enriched.confirmAction.id }),
    });
    const confirmedBody = (await confirmed.json()) as { ok?: boolean; action?: AssistantAction; label?: string };
    if (confirmed.ok && confirmedBody.ok && confirmedBody.action) {
      const executed = await runAssistantAction({
        db,
        workers,
        profileId: session.active_profile_id,
        role: view.role,
        action: confirmedBody.action,
        locationId: context.locationId,
      });
      enriched = {
        ...enriched,
        confirmAction: undefined,
        executed,
        reply: executed.message || enriched.reply,
      };
    }
  }

  send(res, 200, enriched);
}

export async function handleAssistantConfirm(opts: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  db: DeploymentDb;
  workers: WorkerClient;
  session: SessionRow;
}): Promise<void> {
  const { req, res, db, workers, session } = opts;
  const body = (await readJson(req)) as { id?: string; locationId?: string };
  if (!body.id) {
    send(res, 400, apiError("invalid", "id required"));
    return;
  }
  const confirmed = await workers.ai("/assistant/confirm", {
    method: "POST",
    body: JSON.stringify({ id: body.id }),
  });
  const confirmedBody = (await confirmed.json()) as {
    ok?: boolean;
    label?: string;
    action?: AssistantAction;
  };
  if (!confirmed.ok || !confirmedBody.ok || !confirmedBody.action) {
    send(res, confirmed.ok ? 200 : confirmed.status, { ok: false, label: confirmedBody.label });
    return;
  }
  const view = toSessionResponse(db, session);
  const executed = await runAssistantAction({
    db,
    workers,
    profileId: session.active_profile_id,
    role: view.role,
    action: confirmedBody.action,
    locationId: typeof body.locationId === "string" ? body.locationId : undefined,
  });
  send(res, 200, {
    ok: executed.ok !== false,
    label: confirmedBody.label,
    message: executed.message,
    taskId: executed.taskId,
    moved: executed.moved,
    groups: executed.groups,
  });
}

function normalizeChatContext(
  raw: AssistantChatContext | undefined,
  selectedIds: string[],
  db: DeploymentDb,
  profileId: string,
): AssistantChatContext {
  const librariesFromClient = Array.isArray(raw?.libraries)
    ? raw!.libraries
        .filter((l): l is AssistantLibraryRef => Boolean(l && typeof l.id === "string" && typeof l.label === "string"))
        .slice(0, 48)
        .map((l) => ({
          id: l.id,
          label: l.label,
          kind: typeof l.kind === "string" ? l.kind : undefined,
          fileCount: typeof l.fileCount === "number" ? l.fileCount : undefined,
        }))
    : [];
  const libraries =
    librariesFromClient.length > 0
      ? librariesFromClient
      : (
          db
            .prepare(
              `SELECT id, label, kind FROM profile_mount WHERE profile_id = ? ORDER BY sort_order, label`,
            )
            .all(profileId) as Array<{ id: string; label: string; kind: string }>
        ).map((m) => ({ id: m.id, label: m.label, kind: m.kind }));

  const locationId =
    typeof raw?.locationId === "string" && raw.locationId.trim() ? raw.locationId.trim() : undefined;
  let locationLabel =
    typeof raw?.locationLabel === "string" && raw.locationLabel.trim()
      ? raw.locationLabel.trim()
      : undefined;
  if (locationId && !locationLabel) {
    locationLabel = libraries.find((l) => l.id === locationId)?.label;
  }

  const selectedMedia = Array.isArray(raw?.selectedMedia)
    ? raw!.selectedMedia
        .filter((m): m is AssistantSelectedMedia => Boolean(m && typeof m.id === "string" && typeof m.name === "string"))
        .slice(0, 12)
        .map((m) => ({
          id: m.id,
          name: m.name,
          kind: typeof m.kind === "string" ? m.kind : "photo",
          caption: typeof m.caption === "string" ? m.caption : m.caption ?? null,
          captureTime: typeof m.captureTime === "number" ? m.captureTime : null,
        }))
    : selectedIds.map((id) => ({ id, name: id, kind: "photo", caption: null, captureTime: null }));

  const focusedMediaId =
    typeof raw?.focusedMediaId === "string" && raw.focusedMediaId.trim()
      ? raw.focusedMediaId.trim()
      : undefined;

  const mentionedTargets = Array.isArray(raw?.mentionedTargets)
    ? raw!.mentionedTargets
        .filter(
          (m): m is NonNullable<AssistantChatContext["mentionedTargets"]>[number] =>
            Boolean(m && typeof m.label === "string" && (m.kind === "library" || m.kind === "generated")),
        )
        .slice(0, 8)
        .map((m) => ({
          kind: m.kind,
          label: m.label.trim(),
          mediaId: typeof m.mediaId === "string" && m.mediaId.trim() ? m.mediaId.trim() : undefined,
        }))
        .filter((m) => m.label)
    : undefined;

  const mentionFocusedId = [...(mentionedTargets ?? [])]
    .reverse()
    .find((m) => m.kind === "library" && m.mediaId)?.mediaId;
  const resolvedFocusedMediaId = focusedMediaId || mentionFocusedId;

  return {
    locationId,
    locationLabel,
    libraries,
    selectedMedia: selectedMedia.length ? selectedMedia : undefined,
    hasImageTarget:
      Boolean(raw?.hasImageTarget) ||
      Boolean(resolvedFocusedMediaId) ||
      Boolean(mentionedTargets?.length),
    focusedMediaId: resolvedFocusedMediaId,
    mentionedTargets: mentionedTargets?.length ? mentionedTargets : undefined,
  };
}

async function enrichTurn(
  turn: AssistantChatResponse,
  ctx: {
    db: DeploymentDb;
    workers: WorkerClient;
    profileId: string;
    restriction: string;
    selectedIds: string[];
    message: string;
    locationId?: string;
  },
): Promise<AssistantChatResponse> {
  if (turn.tool === "queryLibrary" && turn.filter) {
    const filter =
      ctx.locationId && !turn.filter.locationId
        ? { ...turn.filter, locationId: ctx.locationId }
        : turn.filter;
    const queried = await queryLibrary(ctx, filter);
    if (queried) {
      const count = queried.total;
      const word = noun(filter, count);
      const counting = /\bhow many\b|\bcount\b/i.test(ctx.message);
      return {
        ...turn,
        filter,
        resultCount: count,
        sampleIds: queried.items.slice(0, 6).map((item) => item.id),
        reply: counting
          ? `You have ${count} ${word}.`
          : count
            ? `Found ${count} ${word}.`
            : `No matching ${word}.`,
      };
    }
  }

  if (turn.tool === "listLibrary") {
    const wantLocations =
      turn.listKind === "locations" ||
      (turn.listKind !== "people" && /\b(location|folder)/i.test(ctx.message));
    if (wantLocations) {
      const mounts = ctx.db
        .prepare(`SELECT id, label, kind FROM profile_mount WHERE profile_id = ? ORDER BY sort_order, label`)
        .all(ctx.profileId) as Array<{ id: string; label: string; kind: string }>;
      return {
        ...turn,
        reply: mounts.length ? "Library locations:" : "This profile has no library locations yet.",
        list: {
          kind: "locations",
          items: mounts.map((m) => ({ id: m.id, name: m.label, detail: m.kind })),
        },
      };
    }
    const peopleRes = await ctx.workers.catalogue("/people", {
      method: "POST",
      body: JSON.stringify({ profileId: ctx.profileId, action: "list" }),
    });
    const peopleBody = (await peopleRes.json()) as {
      people?: Array<{ id: string; name: string; photoCount: number }>;
    };
    const people = peopleBody.people ?? [];
    return {
      ...turn,
      reply: people.length ? "People in this library:" : "No people have been named yet.",
      list: {
        kind: "people",
        items: people.map((p) => ({
          id: p.id,
          name: p.name,
          detail: `${p.photoCount} photo${p.photoCount === 1 ? "" : "s"}`,
        })),
      },
    };
  }

  if (turn.tool === "describeMedia" && ctx.selectedIds.length) {
    const described = await describeSelection({
      ...ctx,
      message: turn.findSimilar ? `${ctx.message} similar` : ctx.message,
    });
    if (described) return { ...turn, ...described };
  }

  return turn;
}

async function queryLibrary(
  ctx: { workers: WorkerClient; db: DeploymentDb; profileId: string; restriction: string },
  filter: QueryFilter,
): Promise<QueryResult | null> {
  const res = await ctx.workers.catalogue("/query", {
    method: "POST",
    body: JSON.stringify({
      catalogIds: catalogIds(ctx.db, ctx.profileId),
      profileId: ctx.profileId,
      filter: { ...filter, limit: 24 },
      restriction: ctx.restriction,
    }),
  });
  if (!res.ok) return null;
  return (await res.json()) as QueryResult;
}

async function describeSelection(ctx: {
  db: DeploymentDb;
  workers: WorkerClient;
  profileId: string;
  restriction: string;
  selectedIds: string[];
  message: string;
}): Promise<Pick<AssistantChatResponse, "reply" | "sampleIds"> | null> {
  const mounts = ctx.db
    .prepare(`SELECT catalog_id FROM profile_mount WHERE profile_id = ?`)
    .all(ctx.profileId) as { catalog_id: string }[];
  const firstId = ctx.selectedIds[0];
  if (!firstId) return null;
  for (const mount of mounts) {
    const itemRes = await ctx.workers.catalogue(
      `/items/${encodeURIComponent(firstId)}?catalogId=${encodeURIComponent(mount.catalog_id)}&profileId=${encodeURIComponent(ctx.profileId)}&restriction=${encodeURIComponent(ctx.restriction)}`,
    );
    if (!itemRes.ok) continue;
    const item = (await itemRes.json()) as {
      id: string;
      name: string;
      kind: string;
      caption: string | null;
      captureTime: number | null;
      placeCity?: string | null;
    };
    const when = item.captureTime ? new Date(item.captureTime).toISOString().slice(0, 10) : "undated";
    const where = item.placeCity ? ` in ${item.placeCity}` : "";
    let reply = item.caption?.trim()
      ? item.caption.trim()
      : `${item.name} is a ${item.kind} from ${when}${where}. A caption model has not described it yet.`;
    let sampleIds = ctx.selectedIds.slice(0, 6);
    if (/\bsimilar\b/i.test(ctx.message)) {
      const similarRes = await ctx.workers.catalogue(`/items/${encodeURIComponent(firstId)}/similar`, {
        method: "POST",
        body: JSON.stringify({ catalogId: mount.catalog_id }),
      });
      if (similarRes.ok) {
        const similar = (await similarRes.json()) as { fileIds?: string[] };
        const ids = similar.fileIds ?? [];
        if (ids.length) {
          sampleIds = ids.slice(0, 6);
          reply = `Found ${ids.length} similar photo${ids.length === 1 ? "" : "s"} to ${item.name}.`;
        } else {
          reply = `Nothing similar to ${item.name} is indexed yet.`;
        }
      }
    }
    return { reply, sampleIds };
  }
  return {
    reply: "I couldn't open the selected item in this profile.",
    sampleIds: [],
  };
}

async function runAssistantAction(opts: {
  db: DeploymentDb;
  workers: WorkerClient;
  profileId: string;
  role: string;
  action: AssistantAction;
  locationId?: string;
}): Promise<{ ok?: boolean; message?: string; taskId?: string; moved?: number; groups?: number }> {
  const { db, workers, profileId, role, action } = opts;
  if (role === "viewer" && action !== "animate") {
    return { ok: false, message: "This profile can view the library, but it cannot run that action." };
  }
  if (action === "analyze") {
    let catalogId: string | undefined;
    let locationId = opts.locationId;
    if (locationId) {
      catalogId = (
        db
          .prepare(`SELECT catalog_id FROM profile_mount WHERE id = ? AND profile_id = ?`)
          .get(locationId, profileId) as { catalog_id: string } | undefined
      )?.catalog_id;
    }
    if (!catalogId) {
      const mounts = db
        .prepare(`SELECT id, catalog_id FROM profile_mount WHERE profile_id = ?`)
        .all(profileId) as Array<{ id: string; catalog_id: string }>;
      if (mounts.length === 1) {
        locationId = mounts[0]!.id;
        catalogId = mounts[0]!.catalog_id;
      }
    }
    if (!catalogId) {
      return {
        ok: false,
        message: "Pick a library location first, then ask me to analyze that folder.",
      };
    }
    const res = await workers.ai("/jobs/analyze", {
      method: "POST",
      body: JSON.stringify({
        profileId,
        catalogId,
        locationId,
        steps: { faces: true, embeddings: true, tags: true, captions: false },
      }),
    });
    const body = (await res.json()) as { task?: { id: string } };
    return res.ok
      ? { ok: true, message: "Location analysis started. Progress shows in Tasks.", taskId: body.task?.id }
      : { ok: false, message: "Analysis could not be started." };
  }
  if (action === "animate") {
    const settings = profileSettings(db, profileId);
    const endpoint =
      String(settings.comfyVideoUrl || "").trim() || "http://127.0.0.1:8188";
    const res = await workers.ai("/jobs/generate", {
      method: "POST",
      body: JSON.stringify({
        profileId,
        mode: "video",
        prompt: "Animate the selected photo",
        useLastGenerated: false,
        provider: String(settings.videoGenProvider || "comfyui"),
        endpoint,
        model: String(settings.comfyVideoModel || "").trim() || "minimax-h3",
        workflowPreset: String(settings.comfyVideoModel || "").trim() || "minimax-h3",
        checkpoint: String(settings.comfyVideoCheckpoint || "").trim() || undefined,
        referenceCheckpoint:
          String(settings.comfyVideoReferenceCheckpoint || "").trim() || undefined,
        clipName: String(settings.comfyVideoClip || "").trim() || undefined,
        vaeName: String(settings.comfyVideoVae || "").trim() || undefined,
        clipVisionName: String(settings.comfyVideoClipVision || "").trim() || undefined,
        customWorkflowPath: String(settings.comfyVideoWorkflowPath || "").trim() || undefined,
      }),
    });
    const body = (await res.json()) as { task?: { id: string } };
    return res.ok
      ? { ok: true, message: "Animate job started. Progress shows in Tasks.", taskId: body.task?.id }
      : { ok: false, message: "Animate could not be started." };
  }

  const mount = db
    .prepare(
      `SELECT id, catalog_id FROM profile_mount
       WHERE profile_id = ? AND kind = 'folder'
       ORDER BY sort_order LIMIT 1`,
    )
    .get(profileId) as { id: string; catalog_id: string } | undefined;
  const fallback = mount
    ? mount
    : (db
        .prepare(`SELECT id, catalog_id FROM profile_mount WHERE profile_id = ? ORDER BY sort_order LIMIT 1`)
        .get(profileId) as { id: string; catalog_id: string } | undefined);
  if (!fallback) return { ok: false, message: "Add a library folder before running that action." };

  if (action === "duplicates") {
    const res = await workers.catalogue("/duplicates/scan", {
      method: "POST",
      body: JSON.stringify({ catalogId: fallback.catalog_id }),
    });
    const body = (await res.json()) as { groups?: unknown[] };
    const groups = body.groups?.length ?? 0;
    return res.ok
      ? { ok: true, message: `Duplicate scan finished with ${groups} group${groups === 1 ? "" : "s"}.`, groups }
      : { ok: false, message: "Duplicate scan failed." };
  }

  const planRes = await workers.catalogue("/organize/plan", {
    method: "POST",
    body: JSON.stringify({ catalogId: fallback.catalog_id, mode: "year-month" }),
  });
  if (!planRes.ok) return { ok: false, message: "Could not build an organize plan." };
  const planBody = (await planRes.json()) as { plan?: unknown };
  const applyRes = await workers.catalogue("/organize/apply", {
    method: "POST",
    body: JSON.stringify({
      profileId,
      catalogId: fallback.catalog_id,
      plan: planBody.plan,
    }),
  });
  const applied = (await applyRes.json()) as { moved?: number; errors?: string[] };
  if (!applyRes.ok) return { ok: false, message: "Organize could not be applied." };
  const moved = applied.moved ?? 0;
  return {
    ok: true,
    moved,
    message: `Organized ${moved} file${moved === 1 ? "" : "s"} into year and month folders.`,
  };
}
