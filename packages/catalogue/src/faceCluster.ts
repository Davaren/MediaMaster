/**
 * Pure face clustering by cosine similarity against likeness presets.
 * Catalogue writers apply the plan; this module has no DB dependency.
 */

export type LikenessThresholds = {
  cluster: number;
  match: number;
  margin: number;
};

export const LIKENESS_PRESETS = {
  strict: { cluster: 0.62, match: 0.55, margin: 0.18 },
  balanced: { cluster: 0.55, match: 0.48, margin: 0.12 },
  lenient: { cluster: 0.48, match: 0.38, margin: 0.06 },
} as const;

/** Max capture-time gap for single-link leftover clustering (2 years). */
export const TEMPORAL_LINK_MS = 2 * 365.25 * 24 * 60 * 60 * 1000;

export type ClusterFaceInput = {
  id: string;
  embedding: Float32Array;
  status: string;
  personId: string | null;
  excludedPersonIds: string[];
  /** Effective capture time (ms) for temporal linking deltas. */
  sortMs?: number;
};

export type ClusterSuggestion = {
  faceId: string;
  personId: string;
  status: "suggested" | "uncertain";
  score: number;
};

export type NewPersonCluster = {
  tempKey: string;
  faceIds: string[];
  thumbnailFaceId: string;
  scores: Record<string, number>;
};

export type ClusterPlan = {
  suggestions: ClusterSuggestion[];
  newPeople: NewPersonCluster[];
  wouldAssign: number;
  wouldCreate: number;
  uncertain: number;
};

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (denom < 1e-12) return 0;
  return dot / denom;
}

/** Max cosine similarity of query against a list of exemplar embeddings. */
export function maxExemplarSimilarity(
  query: Float32Array,
  exemplars: Float32Array[],
): number {
  let best = 0;
  for (const e of exemplars) {
    if (!e.length) continue;
    const s = cosineSimilarity(query, e);
    if (s > best) best = s;
  }
  return best;
}

export function meanEmbedding(vectors: Float32Array[]): Float32Array | null {
  if (!vectors.length) return null;
  const dim = vectors[0]!.length;
  const out = new Float32Array(dim);
  for (const v of vectors) {
    for (let i = 0; i < dim; i++) out[i]! += v[i] ?? 0;
  }
  for (let i = 0; i < dim; i++) out[i]! /= vectors.length;
  let sum = 0;
  for (let i = 0; i < dim; i++) sum += out[i]! * out[i]!;
  const norm = Math.sqrt(sum);
  if (norm > 1e-12) {
    for (let i = 0; i < dim; i++) out[i]! /= norm;
  }
  return out;
}

/** Person centroid = mean of assigned face embeddings plus optional durable avatar seed (one vote). */
export function personCentroid(
  assigned: Float32Array[],
  seed?: Float32Array | null,
): Float32Array | null {
  const vectors = assigned.filter((v) => v.length > 0);
  if (seed && seed.length > 0) vectors.push(seed);
  return meanEmbedding(vectors);
}

export function embeddingToBuffer(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

/** Cluster-generated placeholder names: "Unnamed" or "Unnamed 12". */
export function isUnnamedPersonName(name: string): boolean {
  return /^Unnamed(?:\s+\d+)?$/i.test(name.trim());
}

function nextUnnamedLabel(existingNames: string[]): string {
  const used = new Set<number>();
  for (const name of existingNames) {
    const m = /^Unnamed\s+(\d+)$/i.exec(name.trim());
    if (m) used.add(Number(m[1]));
  }
  let n = 1;
  while (used.has(n)) n += 1;
  return `Unnamed ${n}`;
}

export function planUnnamedNames(count: number, existingNames: string[]): string[] {
  const names = [...existingNames];
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const label = nextUnnamedLabel(names);
    out.push(label);
    names.push(label);
  }
  return out;
}

/**
 * Build a clustering plan from faces that already have embeddings.
 * Assigned faces are anchors and are never rewritten.
 */
export function planFaceClusters(
  faces: ClusterFaceInput[],
  thresholds: LikenessThresholds,
  existingPeople: Array<{ id: string; name: string }>,
  opts: {
    autoAssign?: boolean;
    /** Durable avatar / seed embeddings keyed by person id (included in centroids). */
    seedEmbeddings?: Map<string, Float32Array>;
  } = {},
): ClusterPlan {
  const withEmb = faces.filter((f) => f.embedding && f.embedding.length > 0);
  const assignedByPerson = new Map<string, Float32Array[]>();
  for (const f of withEmb) {
    if (f.status === "assigned" && f.personId) {
      const list = assignedByPerson.get(f.personId) ?? [];
      list.push(f.embedding);
      assignedByPerson.set(f.personId, list);
    }
  }

  const seeds = opts.seedEmbeddings ?? new Map<string, Float32Array>();
  const exemplarsByPerson = new Map<string, Float32Array[]>();
  const personIds = new Set<string>([...assignedByPerson.keys(), ...seeds.keys()]);
  for (const personId of personIds) {
    const exemplars = [...(assignedByPerson.get(personId) ?? [])];
    const seed = seeds.get(personId);
    if (seed && seed.length > 0) exemplars.push(seed);
    if (exemplars.length) exemplarsByPerson.set(personId, exemplars);
  }

  const movable = withEmb.filter((f) => f.status !== "assigned" && f.status !== "reviewed");
  const suggestions: ClusterSuggestion[] = [];
  const leftover: ClusterFaceInput[] = [];

  for (const face of movable) {
    const candidates: Array<{ personId: string; score: number }> = [];
    for (const [personId, exemplars] of exemplarsByPerson) {
      if (face.excludedPersonIds.includes(personId)) continue;
      candidates.push({
        personId,
        score: maxExemplarSimilarity(face.embedding, exemplars),
      });
    }
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    const second = candidates[1];
    if (best && best.score >= thresholds.match) {
      const marginOk = !second || best.score - second.score >= thresholds.margin;
      if (marginOk) {
        suggestions.push({
          faceId: face.id,
          personId: best.personId,
          status: "suggested",
          score: best.score,
        });
        continue;
      }
      suggestions.push({
        faceId: face.id,
        personId: best.personId,
        status: "uncertain",
        score: best.score,
      });
      continue;
    }
    leftover.push(face);
  }

  // Temporal single-link clustering on leftovers (sim + capture-time window)
  const groups: ClusterFaceInput[][] = [];
  const used = new Set<string>();
  for (const seed of leftover) {
    if (used.has(seed.id)) continue;
    const group = [seed];
    used.add(seed.id);
    let grew = true;
    while (grew) {
      grew = false;
      for (const other of leftover) {
        if (used.has(other.id)) continue;
        const linked = group.some(
          (g) =>
            cosineSimilarity(g.embedding, other.embedding) >= thresholds.cluster &&
            Math.abs((g.sortMs ?? 0) - (other.sortMs ?? 0)) <= TEMPORAL_LINK_MS,
        );
        if (linked) {
          group.push(other);
          used.add(other.id);
          grew = true;
        }
      }
    }
    groups.push(group);
  }

  const newPeople: NewPersonCluster[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const group = groups[gi]!;
    const mean = meanEmbedding(group.map((g) => g.embedding));
    if (!mean) continue;
    let thumb = group[0]!;
    let thumbScore = cosineSimilarity(thumb.embedding, mean);
    const scores: Record<string, number> = {};
    for (const g of group) {
      const s = cosineSimilarity(g.embedding, mean);
      scores[g.id] = s;
      if (s > thumbScore) {
        thumb = g;
        thumbScore = s;
      }
    }
    newPeople.push({
      tempKey: `new-${gi}`,
      faceIds: group.map((g) => g.id),
      thumbnailFaceId: thumb.id,
      scores,
    });
  }

  const uncertain = suggestions.filter((s) => s.status === "uncertain").length;
  const wouldCreate = newPeople.length;
  let wouldAssign = suggestions.filter((s) => s.status === "suggested").length + wouldCreate;
  if (opts.autoAssign) {
    wouldAssign = suggestions.filter(
      (s) => s.status === "suggested" && s.score >= thresholds.match,
    ).length;
  }

  void existingPeople;
  return {
    suggestions,
    newPeople,
    wouldAssign,
    wouldCreate,
    uncertain,
  };
}

export type PersonMatchCandidate = {
  personId: string;
  personName: string;
  score: number;
  certain: boolean;
  margin?: number;
};

const REVIEW_TOP_MATCH_LIMIT = 5;
const REVIEW_SUGGESTION_SCORE_RELAXATION = 0.15;
const REVIEW_SUGGESTION_MIN_SCORE_FLOOR = 0.28;

/** Minimum score to surface a face as similar to a person (review / pull-in). */
export function minReviewSuggestScore(
  thresholds: LikenessThresholds = LIKENESS_PRESETS.balanced,
): number {
  return Math.max(
    REVIEW_SUGGESTION_MIN_SCORE_FLOOR,
    thresholds.match - REVIEW_SUGGESTION_SCORE_RELAXATION,
  );
}

/**
 * Rank people by max cosine similarity of a query embedding against assigned exemplars
 * (and optional avatar seed included in each person's exemplar list by the caller).
 * Used by the assign-face dialog "Best match" / "Other matches" chips.
 */
export function rankFaceMatches(
  query: Float32Array,
  people: Array<{ id: string; name: string; exemplars: Float32Array[] }>,
  thresholds: LikenessThresholds = LIKENESS_PRESETS.balanced,
  opts: { excludedPersonIds?: string[]; limit?: number } = {},
): PersonMatchCandidate[] {
  if (!query.length || !people.length) return [];
  const excluded = new Set(opts.excludedPersonIds ?? []);
  const minSuggest = minReviewSuggestScore(thresholds);
  const scored: Array<{ personId: string; personName: string; score: number }> = [];
  for (const person of people) {
    if (excluded.has(person.id)) continue;
    if (!person.exemplars.length) continue;
    const score = maxExemplarSimilarity(query, person.exemplars);
    if (score < minSuggest) continue;
    scored.push({ personId: person.id, personName: person.name, score });
  }
  scored.sort((a, b) => b.score - a.score);
  const limit = opts.limit ?? REVIEW_TOP_MATCH_LIMIT;
  const top = scored.slice(0, limit);
  return top.map((row, i) => {
    const second = top[i + 1] ?? scored[i + 1];
    const margin = second ? row.score - second.score : undefined;
    const certain =
      row.score >= thresholds.match && (margin == null || margin >= thresholds.margin);
    return {
      personId: row.personId,
      personName: row.personName,
      score: row.score,
      certain,
      margin,
    };
  });
}

export function bufferToEmbedding(buf: Buffer | Uint8Array | null | undefined): Float32Array | null {
  if (!buf || !buf.byteLength || buf.byteLength % 4 !== 0) return null;
  const copy = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

export function base64ToEmbedding(b64: string | null | undefined): Float32Array | null {
  if (!b64) return null;
  try {
    return bufferToEmbedding(Buffer.from(b64, "base64"));
  } catch {
    return null;
  }
}
