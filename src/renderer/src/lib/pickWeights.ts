// How much each thing has been picked from a search, per job ("context"),
// so searches put what's picked more often higher. The fade counts picks,
// not time: each pick in a context shrinks every older pick there a
// little, so one made HALF_AFTER picks ago counts half (time away changes
// nothing). Kept per library (ids are a library's own), across restarts.

/** Search jobs, each with its own picks: tagging files (pointer, file
 *  view box, Pass setup, folder panel), filtering (top bar), managing
 *  (Tag Manager). */
export type PickContext = "tagging" | "filtering" | "managing";

/** After this many picks in a context, an older pick counts half. */
export const HALF_AFTER = 15;
const FADE = Math.pow(0.5, 1 / HALF_AFTER);
/** Weights below this are forgotten. */
const FLOOR = 0.01;

export type Weights = Record<string, number>;

/** The weights after picking `key`: the rest fade one step, it gains 1. */
export function withPick(weights: Weights, key: string): Weights {
    const out: Weights = {};
    for (const [k, w] of Object.entries(weights)) {
        const faded = w * FADE;
        if (faded >= FLOOR) out[k] = faded;
    }
    out[key] = (out[key] ?? 0) + 1;
    return out;
}

const storeKey = (context: PickContext, rootPath: string): string => `sift.picks.${context}.${rootPath}`;

export function pickWeights(context: PickContext, rootPath: string | null): Weights {
    if (!rootPath) return {};
    try {
        const w = JSON.parse(localStorage.getItem(storeKey(context, rootPath)) ?? "{}");
        return w && typeof w === "object" ? (w as Weights) : {};
    } catch {
        return {};
    }
}

/** `key` was just picked from a search in `context`. */
export function notePick(context: PickContext, rootPath: string | null, key: string): void {
    if (!rootPath) return;
    try {
        localStorage.setItem(storeKey(context, rootPath), JSON.stringify(withPick(pickWeights(context, rootPath), key)));
    } catch {
        // (Storage full or off: the order just doesn't learn.)
    }
}
