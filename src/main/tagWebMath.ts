// The tag web's counting (Stats → Tags): for each tag in a selection, how
// many files have it and how many are answered for it; for each pair, how
// many have both and what that's measured against. Pure, so it's tested on
// its own (test/tagWeb.test.ts); db/tagWeb.ts feeds it.
//
// Unanswered isn't a no: a pair is measured only over the files answered
// for both tags (yes or a firm no). A tag that isn't meant for full coverage
// (off) is never really answered, so for it every file counts, the ones
// without it as no.

export interface WebTag {
    tagId: number;
    /** Files with it (own or inherited). */
    yes: number;
    /** Files answered for it: yes or a firm no (every file for an off tag). */
    answered: number;
}

export interface WebPair {
    /** a < b. */
    a: number;
    b: number;
    /** Files with both. */
    both: number;
    /** Files answered for both (what the pair is measured over). */
    over: number;
    /** Of those, with a; with b. */
    withA: number;
    withB: number;
}

export interface WebCounts {
    files: number;
    tags: WebTag[];
    pairs: WebPair[];
}

/** Pairs with fewer files together than this aren't kept (too few to say). */
export const MIN_TOGETHER = 2;
/** Pairs that never meet are kept when at least this many were to be
 *  expected (for "never with"). */
export const MIN_EXPECTED_APART = 4;

function popcount(x: number): number {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/** Bits set in a AND b (AND c, if given). */
function andCount(a: Uint32Array, b: Uint32Array, c?: Uint32Array): number {
    let n = 0;
    if (c) for (let i = 0; i < a.length; i++) n += popcount(a[i] & b[i] & c[i]);
    else for (let i = 0; i < a.length; i++) n += popcount(a[i] & b[i]);
    return n;
}

/**
 * fileIds: the selection. yes / no: (file, tag) answers (no = firm no on a
 * file without the tag; anything outside the selection is ignored). off:
 * tags not meant for full coverage.
 */
export function countWeb(
    fileIds: number[],
    yes: { fileId: number; tagId: number }[],
    no: { fileId: number; tagId: number }[],
    off: Set<number>,
): WebCounts {
    const index = new Map(fileIds.map((id, i) => [id, i]));
    const words = Math.ceil(fileIds.length / 32);
    const all = new Uint32Array(words);
    for (let i = 0; i < fileIds.length; i++) all[i >>> 5] |= 1 << (i & 31);
    const yesSets = new Map<number, Uint32Array>();
    const noSets = new Map<number, Uint32Array>();
    const put = (sets: Map<number, Uint32Array>, fileId: number, tagId: number): void => {
        const i = index.get(fileId);
        if (i === undefined) return;
        let s = sets.get(tagId);
        if (!s) sets.set(tagId, (s = new Uint32Array(words)));
        s[i >>> 5] |= 1 << (i & 31);
    };
    for (const r of yes) put(yesSets, r.fileId, r.tagId);
    for (const r of no) put(noSets, r.fileId, r.tagId);

    const ids = [...yesSets.keys()].sort((x, y) => x - y);
    const answeredSets = new Map<number, Uint32Array>();
    const tags: WebTag[] = ids.map((tagId) => {
        const y = yesSets.get(tagId)!;
        let ans: Uint32Array;
        if (off.has(tagId)) ans = all;
        else {
            ans = new Uint32Array(y);
            const n = noSets.get(tagId);
            // Yes beats no.
            if (n) for (let i = 0; i < words; i++) ans[i] |= n[i];
        }
        answeredSets.set(tagId, ans);
        return { tagId, yes: andCount(y, all), answered: andCount(ans, all) };
    });

    const pairs: WebPair[] = [];
    for (let i = 0; i < ids.length; i++) {
        const a = ids[i];
        const ya = yesSets.get(a)!;
        const aa = answeredSets.get(a)!;
        for (let j = i + 1; j < ids.length; j++) {
            const b = ids[j];
            const yb = yesSets.get(b)!;
            const ab = answeredSets.get(b)!;
            const both = andCount(ya, yb);
            const over = andCount(aa, ab);
            if (over === 0) continue;
            const withA = andCount(ya, ab);
            const withB = andCount(yb, aa);
            const keep = both >= MIN_TOGETHER || (both === 0 && (withA * withB) / over >= MIN_EXPECTED_APART);
            if (keep) pairs.push({ a, b, both, over, withA, withB });
        }
    }
    return { files: fileIds.length, tags, pairs };
}

/** How much more often a pair turns up together than if the two tags were
 *  unrelated (1 = no pull, 0 = never together). */
export function lift(p: WebPair): number {
    return p.withA && p.withB ? (p.both * p.over) / (p.withA * p.withB) : 0;
}
