// A spot's player settings, kept as the same object while only functions'
// identities change (see MediaSpot: the layer redraws on every change).

type Fn = (...args: unknown[]) => unknown;

/**
 * `next` with each function swapped for `standIn(key)`; `last` itself when
 * that holds the same (same keys, same values, functions coming or going
 * count as a change).
 */
export function steadied<T extends object>(last: T | null, next: T, standIn: (key: string) => Fn): T {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(next)) out[k] = typeof v === "function" ? standIn(k) : v;
    if (last) {
        const prev = last as Record<string, unknown>;
        const keys = Object.keys(out);
        if (keys.length === Object.keys(prev).length && keys.every((k) => k in prev && prev[k] === out[k])) return last;
    }
    return out as T;
}
