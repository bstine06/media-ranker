// main/doubtMath.ts
// The Model's doubts about answers (Pass's Doubts round). When the learner
// checks itself (modelLearner.ts), each answer gets a guess from a learning
// that never saw it; an answer whose guess sides with the other answer may
// be a slip: a yes guessed lower than most noes, a no higher than most
// yeses. How far it sides with the other answer is `d`, and the lobby's
// Strict · Normal · Loose decide how far is enough to ask again. The same
// bars pick Suggestions: unanswered files that look as much like the tag as
// a doubted no does.

/** An answer the Model doubts. `d`: the share of the other side's answers
 *  that look more like this answer's side than it does (0.9 for a yes:
 *  it looks less like the tag than 90% of the noes). */
export interface Doubt {
    fileId: number;
    side: "yes" | "no";
    d: number;
    /** A doubted no video: where it looks most like the tag (seconds). */
    at?: number;
}

export type DoubtLevel = "strict" | "normal" | "loose";
export const DOUBT_LEVELS: DoubtLevel[] = ["strict", "normal", "loose"];

/** The share of the other side it must beat, per level. */
export const DOUBT_BAR: Record<DoubtLevel, number> = { strict: 0.9, normal: 0.75, loose: 0.5 };

/** Doubts kept: from Loose's bar up, at most this many per tag. */
const DOUBT_MAX = 2000;

/** The doubts among a tag's answers: each yes and no file with its guess.
 *  Likeliest slip first. */
export function doubtsOf(yes: [number, number][], no: [number, number][]): Doubt[] {
    if (yes.length === 0 || no.length === 0) return [];
    const ys = yes.map((x) => x[1]).sort((a, b) => a - b);
    const ns = no.map((x) => x[1]).sort((a, b) => a - b);
    const min = DOUBT_BAR.loose;
    const out: Doubt[] = [];
    for (const [fileId, s] of yes) {
        // Noes guessed at least as high as this yes (ties count half).
        const [lo, eq] = below(ns, s);
        const d = (ns.length - lo - eq / 2) / ns.length;
        if (d >= min) out.push({ fileId, side: "yes", d });
    }
    for (const [fileId, s] of no) {
        // Yeses guessed at most as high as this no.
        const [lo, eq] = below(ys, s);
        const d = (lo + eq / 2) / ys.length;
        if (d >= min) out.push({ fileId, side: "no", d });
    }
    out.sort((a, b) => b.d - a.d);
    return out.slice(0, DOUBT_MAX).map((x) => ({ ...x, d: Math.round(x.d * 1000) / 1000 }));
}

/** A file without an answer that the Model thinks should have the tag
 *  (Pass's Suggestions). `d`: the share of the yeses it looks more like
 *  the tag than, as for a doubted no (0.9: more than 90% of them). */
export interface Suggestion {
    fileId: number;
    d: number;
    /** A video: where it looks most like the tag (seconds). */
    at?: number;
}

/** Of these unanswered files, each with its guess (and a video's best
 *  moment), the ones that look like a yes, measured against the yeses'
 *  held-out guesses. Likeliest first, from Loose's bar up. */
export function suggestionsOf(guesses: [number, number, number?][], yesGuesses: number[]): Suggestion[] {
    if (yesGuesses.length === 0) return [];
    const ys = [...yesGuesses].sort((a, b) => a - b);
    const out: Suggestion[] = [];
    for (const [fileId, s, at] of guesses) {
        const [lo, eq] = below(ys, s);
        const d = (lo + eq / 2) / ys.length;
        if (d >= DOUBT_BAR.loose) out.push(at == null ? { fileId, d } : { fileId, d, at });
    }
    out.sort((a, b) => b.d - a.d);
    return out.slice(0, DOUBT_MAX).map((x) => ({ ...x, d: Math.round(x.d * 1000) / 1000 }));
}

/** Of a sorted list: how many are below s, and how many equal it. */
function below(list: number[], s: number): [number, number] {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid] < s) lo = mid + 1;
        else hi = mid;
    }
    let eq = 0;
    while (lo + eq < list.length && list[lo + eq] === s) eq++;
    return [lo, eq];
}
