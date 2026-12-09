/**
 * Name search, app-wide (tags everywhere, collections, measurers): items
 * whose name matches `q`, case ignored, best first, at most `max`.
 * Forgiving, since only things that exist can be picked:
 *   0  the name starts with it       1  a word in it starts with it
 *   2  it's somewhere in the name    3+ a typo or two away from the start
 *   of the name or a word (from 3 letters typed; 2 typos from 6)
 *   6  its letters appear in order (from 2 letters typed)
 * Ties: shorter names first, then alphabetical.
 *
 * `weight`: how much each has been picked from this search lately
 * (lib/pickWeights). A pick lifts an item PICK_LIFT places in the order
 * above, across the kinds of match; a name exactly what's typed still
 * comes first.
 */
export function searchTags<T extends { name: string }>(
    query: string,
    tags: T[],
    max = 8,
    weight?: (item: T) => number,
): T[] {
    const q = query.toLowerCase();
    if (!q) return [];
    const maxTypos = q.length >= 6 ? 2 : q.length >= 3 ? 1 : 0;
    const scored: { tag: T; score: number }[] = [];
    for (const tag of tags) {
        const name = tag.name.toLowerCase();
        const words = name.split(/[\s\-_]+/).filter(Boolean);
        let score = Infinity;
        if (name.startsWith(q)) score = 0;
        else if (words.some((w) => w.startsWith(q))) score = 1;
        else if (name.includes(q)) score = 2;
        else {
            if (maxTypos > 0) {
                // Against the start of the name and of each word, a letter
                // shorter or longer too (a dropped or doubled letter).
                let best = Infinity;
                for (const w of [name, ...words]) {
                    for (const len of [q.length - 1, q.length, q.length + 1]) {
                        if (len < 1 || len > w.length) continue;
                        best = Math.min(best, typos(q, w.slice(0, len)));
                    }
                }
                if (best <= maxTypos) score = 3 + best;
            }
            if (score === Infinity && q.length >= 2 && inOrder(q, name)) score = 6;
        }
        if (score !== Infinity) {
            const exact = name === q;
            scored.push({ tag, score: exact ? -Infinity : score - PICK_LIFT * (weight?.(tag) ?? 0) });
        }
    }
    return scored
        .sort(
            (a, b) =>
                a.score - b.score ||
                a.tag.name.length - b.tag.name.length ||
                a.tag.name.localeCompare(b.tag.name),
        )
        .slice(0, max)
        .map((s) => s.tag);
}

/** How far one fresh pick lifts an item: past this many kinds of match
 *  (starts with → word starts → somewhere → typos → letters in order). */
const PICK_LIFT = 3;

/** Edits (insert, delete, change, swap two neighbours) to turn a into b. */
function typos(a: string, b: string): number {
    const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
        Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
    );
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
                d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
            }
        }
    }
    return d[a.length][b.length];
}

/** Whether all of q's letters appear in s, in order. */
function inOrder(q: string, s: string): boolean {
    let i = 0;
    for (const c of s) if (c === q[i]) i++;
    return i === q.length;
}
