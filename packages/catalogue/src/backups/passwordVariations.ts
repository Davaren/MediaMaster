/**
 * Brute-force password variation tiers (spec §5.3).
 * Exact → moderate → aggressive. Never stream raw candidates to the UI as a clear list.
 */

export type BruteTier = "exact" | "moderate" | "aggressive";

const LEET: Record<string, string[]> = {
  a: ["a", "A", "@", "4"],
  e: ["e", "E", "3"],
  i: ["i", "I", "1", "!"],
  o: ["o", "O", "0"],
  s: ["s", "S", "$", "5"],
  t: ["t", "T", "7"],
};

export function variationsForTier(seeds: string[], tier: BruteTier, cap: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (p: string) => {
    if (!p || seen.has(p) || out.length >= cap) return;
    seen.add(p);
    out.push(p);
  };

  for (const seed of seeds) {
    const s = seed.trim();
    if (!s) continue;
    add(s);
    if (tier === "exact") continue;

    add(s.toLowerCase());
    add(s.toUpperCase());
    add(s[0]!.toUpperCase() + s.slice(1).toLowerCase());
    for (const year of yearSuffixes()) add(s + year);
    for (const suf of ["!", "1", "123", "#"]) add(s + suf);

    if (tier === "moderate") continue;

    for (const v of leetVariants(s, 24)) add(v);
    for (const year of yearSuffixes()) {
      add(s.toLowerCase() + year);
      add(s[0]!.toUpperCase() + s.slice(1).toLowerCase() + year);
    }
    for (const pre of ["", "!"]) for (const suf of ["!", "@", "#", "1", "12", "123"]) {
      add(pre + s + suf);
    }
  }
  return out;
}

function yearSuffixes(): string[] {
  const y = new Date().getFullYear();
  const years: string[] = [];
  for (let i = 0; i < 30; i++) years.push(String(y - i));
  return years;
}

function leetVariants(seed: string, cap: number): string[] {
  const chars = [...seed.toLowerCase()];
  const results: string[] = [];
  function walk(i: number, acc: string) {
    if (results.length >= cap) return;
    if (i >= chars.length) {
      results.push(acc);
      return;
    }
    const c = chars[i]!;
    const opts = LEET[c] || [c, c.toUpperCase()];
    for (const o of opts) walk(i + 1, acc + o);
  }
  walk(0, "");
  return results;
}

export function obfuscateSample(password: string): string {
  if (password.length <= 2) return "*".repeat(password.length);
  return `${password[0]}${"*".repeat(Math.min(password.length - 2, 6))}${password[password.length - 1]}`;
}

export const TIER_CAPS: Record<BruteTier, number> = {
  exact: 64,
  moderate: 2_000,
  aggressive: 20_000,
};
