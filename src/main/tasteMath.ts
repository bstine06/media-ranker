// main/tasteMath.ts
// Taste: what the Model can learn from Compare's picks (taste.ts runs it,
// modelLearner.ts does the heavy part). Kept apart from the processes so
// it can be tested.
//
// Each pick says the winner looks better than the loser: learned as a
// direction in embedding space that the winner sits further along
// (pairwise logistic regression on the two files' difference). Tested on
// picks it wasn't shown: how often it guesses the pick.
//
// What the words and tags say needs no learning: how a word's match with
// each ranked file goes along with that file's score (a correlation), and
// where a tag's files sit in the ranking on average.

/** Fewer picks than this (both files read): too few to say anything. */
export const MIN_PICKS = 60;
const FOLDS = 5;
/** Words shown per side. */
export const WORDS_EACH = 8;
/** Tags shown per side. */
export const TAGS_EACH = 8;
/** Proof pictures per word. */
const PROOF = 3;

const dot = (a: Float32Array, b: Float32Array): number => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
};

/** Picks it learns from: winner and loser, as file embeddings. */
export type Pair = [Float32Array, Float32Array];

/** The direction winners sit further along. No offset: a pick says
 *  nothing about which side of the screen a file was on. */
export function fitPairs(pairs: Pair[]): Float32Array {
    const dim = pairs[0]?.[0].length ?? 0;
    // Embeddings are length 1, so differences are small: scaled up to learn.
    const S = Math.sqrt(dim);
    const diffs = pairs.map(([w, l]) => Float32Array.from(w, (x, i) => (x - l[i]) * S));
    const w = new Float32Array(dim);
    const g = new Float32Array(dim);
    const lr = 0.5;
    // Held toward nothing fairly firmly: a few hundred picks against 768
    // numbers would otherwise learn the picks, not the taste.
    const l2 = 2e-2;
    for (let it = 0; it < 200; it++) {
        g.fill(0);
        for (const d of diffs) {
            const p = 1 / (1 + Math.exp(-dot(w, d)));
            const k = (p - 1) / diffs.length;
            for (let i = 0; i < dim; i++) g[i] += k * d[i];
        }
        for (let i = 0; i < dim; i++) w[i] -= lr * (g[i] + l2 * w[i]);
    }
    for (let i = 0; i < dim; i++) w[i] *= S;
    return w;
}

/** How a file scores along a learned direction. */
export const along = (w: Float32Array, v: Float32Array): number => dot(w, v);

/** Learned on most picks, tested on the rest, five times over: the share
 *  of picks it guessed (ties count half). `onFold` after each. */
export function pickAccuracy(pairs: Pair[], onFold?: () => void): number {
    const order = shuffled(pairs.length);
    const folds = Math.min(FOLDS, pairs.length);
    let right = 0;
    for (let k = 0; k < folds; k++) {
        const train = order.filter((_, j) => j % folds !== k).map((i) => pairs[i]);
        const w = fitPairs(train);
        order.forEach((i, j) => {
            if (j % folds !== k) return;
            const d = along(w, pairs[i][0]) - along(w, pairs[i][1]);
            right += d > 0 ? 1 : d === 0 ? 0.5 : 0;
        });
        onFold?.();
    }
    return right / pairs.length;
}

/** Whether a share right of `n` picks is no better than a coin flip, as
 *  far as can be told (or barely better: nothing to read words from). */
export const isNoise = (accuracy: number, n: number): boolean =>
    accuracy < 0.55 || (accuracy - 0.5) / Math.sqrt(0.25 / n) < 2;

/** Pearson correlation; 0 when either side doesn't vary. */
export function correlation(x: number[], y: number[]): number {
    const n = x.length;
    if (n < 2) return 0;
    const mx = x.reduce((a, v) => a + v, 0) / n;
    const my = y.reduce((a, v) => a + v, 0) / n;
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (let i = 0; i < n; i++) {
        sxy += (x[i] - mx) * (y[i] - my);
        sxx += (x[i] - mx) ** 2;
        syy += (y[i] - my) ** 2;
    }
    return sxx === 0 || syy === 0 ? 0 : sxy / Math.sqrt(sxx * syy);
}

/** A straight line from `x` to `y` (least squares): guesses a score from a
 *  file's place along the learned direction. Leaning toward the middle by
 *  itself as the two go together less. */
export function line(x: number[], y: number[]): { a: number; b: number } {
    const n = x.length;
    const mx = x.reduce((a, v) => a + v, 0) / n;
    const my = y.reduce((a, v) => a + v, 0) / n;
    let sxy = 0;
    let sxx = 0;
    for (let i = 0; i < n; i++) {
        sxy += (x[i] - mx) * (y[i] - my);
        sxx += (x[i] - mx) ** 2;
    }
    const b = sxx === 0 ? 0 : sxy / sxx;
    return { a: my - b * mx, b };
}

export interface WordLean {
    text: string;
    /** How the word's match goes along with the score (-1 to 1). */
    r: number;
    /** Ranked files that show it best, on its side of the ranking. */
    files: number[];
}

/** Ranked files: their embedding and score. */
export interface Ranked {
    id: number;
    vec: Float32Array;
    score: number;
}

/** How strongly a word must go along with the scores to be shown, for this
 *  many files (beyond what chance gives among a few hundred words). */
export const minLean = (n: number): number => Math.max(0.12, 3 / Math.sqrt(Math.max(1, n)));

/**
 * The words that go along with ranking high and with ranking low, strongest
 * first, leaving out ones that mean nearly the same as one already shown;
 * and every one of `own` (phrases added to test), whatever it says.
 */
export function wordLeans(
    words: { text: string; vec: Float32Array }[],
    own: Set<string>,
    files: Ranked[],
): { high: WordLean[]; low: WordLean[]; own: WordLean[] } {
    const scores = files.map((f) => f.score);
    const sorted = [...scores].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    const leans = words.map((w) => {
        const match = files.map((f) => dot(w.vec, f.vec));
        const r = correlation(match, scores);
        return { ...w, r, match };
    });
    const proof = (x: (typeof leans)[number]): number[] =>
        files
            .map((f, i) => ({ id: f.id, m: x.match[i], high: f.score >= median }))
            .filter((f) => f.high === x.r >= 0)
            .sort((a, b) => b.m - a.m)
            .slice(0, PROOF)
            .map((f) => f.id);
    const shown = (x: (typeof leans)[number]): WordLean => ({ text: x.text, r: x.r, files: proof(x) });
    const min = minLean(files.length);
    const side = (sign: 1 | -1): WordLean[] => {
        const chosen: (typeof leans)[number][] = [];
        for (const x of leans.filter((x) => !own.has(x.text) && sign * x.r >= min).sort((a, b) => sign * (b.r - a.r))) {
            if (chosen.some((c) => dot(c.vec, x.vec) > 0.92)) continue;
            chosen.push(x);
            if (chosen.length >= WORDS_EACH) break;
        }
        return chosen.map(shown);
    };
    return { high: side(1), low: side(-1), own: leans.filter((x) => own.has(x.text)).map(shown) };
}

export interface TagLean {
    tagId: number;
    /** Ranked files with it. */
    files: number;
    /** Where they sit on average: 0 the best place, 1 the worst. */
    place: number;
}

/**
 * Tags whose files rank higher or lower than chance would put them, the
 * clearest first. `ranked`: file ids best first. Tags on nearly every file
 * say nothing and are left out.
 */
export function tagLeans(ranked: number[], tagFiles: Map<number, number[]>): { high: TagLean[]; low: TagLean[] } {
    const n = ranked.length;
    const placeOf = new Map(ranked.map((id, i) => [id, n > 1 ? i / (n - 1) : 0.5]));
    const all: (TagLean & { z: number })[] = [];
    for (const [tagId, ids] of tagFiles) {
        const places = ids.map((id) => placeOf.get(id)).filter((p): p is number => p !== undefined);
        const k = places.length;
        if (k < 5 || k > 0.9 * n) continue;
        const place = places.reduce((a, p) => a + p, 0) / k;
        // How far from the middle, against what k random files would give.
        const z = (0.5 - place) / Math.sqrt(1 / 12 / k);
        if (Math.abs(z) < 2.5) continue;
        all.push({ tagId, files: k, place, z });
    }
    const pick = (sign: 1 | -1) =>
        all
            .filter((t) => sign * t.z > 0)
            .sort((a, b) => sign * (b.z - a.z))
            .slice(0, TAGS_EACH)
            .map(({ z: _, ...t }) => t);
    return { high: pick(1), low: pick(-1) };
}

/** 0..n-1, shuffled the same way every time (results don't wobble). */
function shuffled(n: number): number[] {
    const a = Array.from({ length: n }, (_, i) => i);
    let seed = 12345;
    for (let i = n - 1; i > 0; i--) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const j = seed % (i + 1);
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}
