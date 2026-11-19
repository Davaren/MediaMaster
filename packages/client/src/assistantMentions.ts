import type { AssistantSelectedMedia } from "@mediamaster/shared/browser";
import type { AssistantImageFrame } from "./imageFrames";

export type AssistantMentionCandidate = {
  frameId: string;
  kind: "library" | "generated";
  mediaId?: string;
  label: string;
  /** Token inserted into the prompt, including the leading @. */
  token: string;
  thumbSrc?: string;
};

export type ComposerMention = {
  token: string;
  frameId: string;
  kind: "library" | "generated";
  mediaId?: string;
  label: string;
};

export type ActiveMentionQuery = {
  start: number;
  end: number;
  query: string;
};

function sanitizeLabel(label: string): string {
  return label.replace(/[\[\]]/g, "").replace(/\s+/g, " ").trim() || "image";
}

/** Build an insertable @token from a display label. */
export function mentionTokenFromLabel(label: string): string {
  const clean = sanitizeLabel(label);
  if (/^[\w.\-]+$/.test(clean)) return `@${clean}`;
  return `@[${clean}]`;
}

export function buildMentionCandidates(
  frames: AssistantImageFrame[],
  selectedMedia: AssistantSelectedMedia[],
  mediaUrl: (id: string, variant: "thumb") => string,
): AssistantMentionCandidate[] {
  const byId = new Map(selectedMedia.map((m) => [m.id, m]));
  let generatedIndex = 0;
  const usedTokens = new Set<string>();

  return frames.map((frame) => {
    let label: string;
    let mediaId: string | undefined;
    let thumbSrc: string | undefined;
    if (frame.kind === "library") {
      mediaId = frame.mediaId;
      const media = byId.get(frame.mediaId);
      label = media?.name?.trim() || `Photo ${frame.mediaId.slice(0, 8)}`;
      thumbSrc = mediaUrl(frame.mediaId, "thumb");
    } else {
      generatedIndex += 1;
      label = `Generated ${generatedIndex}`;
      thumbSrc = frame.url;
    }

    let token = mentionTokenFromLabel(label);
    if (usedTokens.has(token.toLowerCase())) {
      const suffix = frame.kind === "library" ? frame.mediaId.slice(0, 6) : String(generatedIndex);
      token = mentionTokenFromLabel(`${sanitizeLabel(label)}-${suffix}`);
    }
    usedTokens.add(token.toLowerCase());

    return {
      frameId: frame.id,
      kind: frame.kind,
      mediaId,
      label: sanitizeLabel(label),
      token,
      thumbSrc,
    };
  });
}

/**
 * Detect an unfinished @mention at the caret.
 * Triggers after `@` at start or after whitespace; query is text until caret.
 */
export function findActiveMentionQuery(text: string, caret: number): ActiveMentionQuery | null {
  const end = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, end);
  const match = before.match(/(^|[\s([{])@([^\s@[\]]*|\[[^\]]*)$/);
  if (!match || match.index == null) return null;
  const atIndex = match.index + match[1]!.length;
  const rawQuery = match[2] ?? "";
  const query = rawQuery.startsWith("[") ? rawQuery.slice(1) : rawQuery;
  return { start: atIndex, end, query };
}

export function filterMentionCandidates(
  candidates: AssistantMentionCandidate[],
  query: string,
): AssistantMentionCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) return candidates;
  return candidates.filter((c) => {
    const hay = `${c.label} ${c.token} ${c.mediaId ?? ""}`.toLowerCase();
    return hay.includes(q);
  });
}

/** Replace the active @query span with the chosen token (plus a trailing space). */
export function insertMentionCandidate(
  text: string,
  query: ActiveMentionQuery,
  candidate: AssistantMentionCandidate,
): { text: string; caret: number; mention: ComposerMention } {
  const insertion = `${candidate.token} `;
  const next = `${text.slice(0, query.start)}${insertion}${text.slice(query.end)}`;
  const caret = query.start + insertion.length;
  return {
    text: next,
    caret,
    mention: {
      token: candidate.token,
      frameId: candidate.frameId,
      kind: candidate.kind,
      mediaId: candidate.mediaId,
      label: candidate.label,
    },
  };
}

/** Keep only mentions whose tokens still appear in the prompt. */
export function mentionsStillInText(text: string, mentions: ComposerMention[]): ComposerMention[] {
  return mentions.filter((m) => text.includes(m.token));
}

/**
 * Resolve @tokens in text against filmstrip candidates, merging with tracked picks.
 * Longer tokens win so `@room.jpg` beats a hypothetical `@room`.
 */
export function resolveMentionsInText(
  text: string,
  tracked: ComposerMention[],
  candidates: AssistantMentionCandidate[],
): ComposerMention[] {
  const byToken = new Map<string, ComposerMention>();
  for (const mention of mentionsStillInText(text, tracked)) {
    byToken.set(mention.token.toLowerCase(), mention);
  }
  const sorted = [...candidates].sort((a, b) => b.token.length - a.token.length);
  for (const candidate of sorted) {
    if (!text.includes(candidate.token)) continue;
    const key = candidate.token.toLowerCase();
    if (byToken.has(key)) continue;
    byToken.set(key, {
      token: candidate.token,
      frameId: candidate.frameId,
      kind: candidate.kind,
      mediaId: candidate.mediaId,
      label: candidate.label,
    });
  }
  return [...byToken.values()].sort(
    (a, b) => text.indexOf(a.token) - text.indexOf(b.token),
  );
}

/** Primary edit target: last mentioned item in the prompt (rightmost token). */
export function primaryMentionInText(text: string, mentions: ComposerMention[]): ComposerMention | null {
  if (!mentions.length) return null;
  let best: ComposerMention | null = null;
  let bestIndex = -1;
  for (const mention of mentions) {
    const idx = text.lastIndexOf(mention.token);
    if (idx > bestIndex) {
      bestIndex = idx;
      best = mention;
    }
  }
  return best;
}
