// main/tiers.ts
// The top and bottom of the library, for Compare's Top / Bottom toggles.
// Each is a size (a % of the library or a number of files, whichever was
// typed last, settings) that turns into a score line over the WHOLE library
// (every active file), whatever Compare is filtered to.
//
// Bottom: only which side of the line a file is on matters. A file whose
// chance of being on the wrong side is under KNOWN is known, however unsure
// its exact score: a terrible file needs only a few losses.
// Top: order matters there, so a file that could be in the top group and is
// still unsettled gets worked, against nearby scores (elo.ts).

export interface TierSize {
    unit: "percent" | "files";
    value: number;
}

/** null: that toggle is off. */
export interface Tiers {
    top: TierSize | null;
    bottom: TierSize | null;
}

export const NO_TIERS: Tiers = { top: null, bottom: null };

/** Each end is at most half the library, so they never overlap. */
export const MAX_PERCENT = 50;

/** Under this chance of being on the wrong side of the bottom line: known. */
export const KNOWN = 0.1;

/** How many files a size means in a library of `n` (at most half of it). */
export function tierCount(size: TierSize, n: number): number {
    const want = size.unit === "percent" ? Math.round((n * size.value) / 100) : Math.round(size.value);
    return Math.max(0, Math.min(Math.floor(n / 2), want));
}

type Scored = { elo_score: number };

/** The score lines: halfway between the last file in a group and the first
 *  outside it. null: off, or the library is too small for one. */
export function tierLines(files: Scored[], tiers: Tiers): { top: number | null; bottom: number | null } {
    const scores = files.map((f) => f.elo_score).sort((a, b) => b - a);
    const n = scores.length;
    const line = (size: TierSize | null, fromTop: boolean): number | null => {
        if (!size) return null;
        const k = tierCount(size, n);
        if (k < 1 || k >= n) return null;
        const i = fromTop ? k - 1 : n - k;
        const j = fromTop ? k : n - k - 1;
        return (scores[i] + scores[j]) / 2;
    };
    return { top: line(tiers.top, true), bottom: line(tiers.bottom, false) };
}

/** The standard normal CDF (Abramowitz–Stegun 7.1.26, error < 1.5e-7). */
export function normalCdf(z: number): number {
    const x = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * x);
    const erf =
        1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** The chance its true score is above `line`. */
export const chanceAbove = (score: number, sd: number, line: number): number => normalCdf((score - line) / Math.max(sd, 1));

/** The chance it's on the other side of `line` than its score says (0–0.5). */
export const wrongSide = (score: number, sd: number, line: number): number =>
    normalCdf(-Math.abs(score - line) / Math.max(sd, 1));
