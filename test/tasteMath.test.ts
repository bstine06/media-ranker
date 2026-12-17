import { describe, expect, it } from "vitest";
import { along, fitPairs, isNoise, pickAccuracy, tagLeans, wordLeans, type Pair, type Ranked } from "../src/main/tasteMath";

// Taste: learning from picks, and what words and tags say about ranking.

const DIM = 16;
/** A seeded random number in [-1, 1). */
function rng(seed: number): () => number {
    let s = seed;
    return () => {
        s = (s * 1103515245 + 12345) & 0x7fffffff;
        return (s / 0x7fffffff) * 2 - 1;
    };
}
const unit = (v: Float32Array): Float32Array => {
    const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
    return v.map((x) => x / n);
};
/** Files where dimension 0 is what the picker likes. */
function files(n: number, seed: number): Float32Array[] {
    const r = rng(seed);
    return Array.from({ length: n }, () => unit(Float32Array.from({ length: DIM }, () => r())));
}

describe("learning from picks", () => {
    it("learns what the picks favour and guesses held-out picks", () => {
        const fs = files(80, 1);
        const r = rng(2);
        const pairs: Pair[] = [];
        for (let k = 0; k < 300; k++) {
            const a = fs[Math.floor(((r() + 1) / 2) * fs.length)];
            const b = fs[Math.floor(((r() + 1) / 2) * fs.length)];
            if (a === b) continue;
            pairs.push(a[0] > b[0] ? [a, b] : [b, a]);
        }
        const w = fitPairs(pairs);
        const top = fs.reduce((x, y) => (x[0] > y[0] ? x : y));
        const bottom = fs.reduce((x, y) => (x[0] < y[0] ? x : y));
        expect(along(w, top)).toBeGreaterThan(along(w, bottom));
        const acc = pickAccuracy(pairs);
        expect(acc).toBeGreaterThan(0.8);
        expect(isNoise(acc, pairs.length)).toBe(false);
    });

    it("calls coin-flip picks noise", () => {
        const fs = files(80, 3);
        const r = rng(4);
        const pairs: Pair[] = [];
        for (let k = 0; k < 300; k++) {
            const a = fs[Math.floor(((r() + 1) / 2) * fs.length)];
            const b = fs[Math.floor(((r() + 1) / 2) * fs.length)];
            if (a !== b) pairs.push(r() > 0 ? [a, b] : [b, a]);
        }
        expect(isNoise(pickAccuracy(pairs), pairs.length)).toBe(true);
    });
});

describe("words and tags", () => {
    it("finds the word that goes with ranking high, and the one with ranking low", () => {
        const fs = files(100, 5);
        const ranked: Ranked[] = fs.map((vec, id) => ({ id, vec, score: 1000 + 400 * vec[0] }));
        const along0 = unit(Float32Array.from({ length: DIM }, (_, i) => (i === 0 ? 1 : 0)));
        const against = along0.map((x) => -x);
        const other = unit(Float32Array.from({ length: DIM }, (_, i) => (i === 5 ? 1 : 0)));
        const words = [
            { text: "good", vec: along0 },
            { text: "bad", vec: against },
            { text: "unrelated", vec: other },
        ];
        const out = wordLeans(words, new Set(["unrelated"]), ranked);
        expect(out.high.map((w) => w.text)).toEqual(["good"]);
        expect(out.low.map((w) => w.text)).toEqual(["bad"]);
        expect(out.own.map((w) => w.text)).toEqual(["unrelated"]);
        // Proof comes from its own side of the ranking.
        const median = [...ranked].sort((a, b) => a.score - b.score)[50].score;
        for (const id of out.high[0].files) expect(ranked[id].score).toBeGreaterThanOrEqual(median);
    });

    it("finds tags whose files rank high or low, not ones spread evenly", () => {
        const ranked = Array.from({ length: 100 }, (_, i) => i); // 0 is best
        const tags = new Map<number, number[]>([
            [1, [0, 2, 4, 6, 8, 10, 12, 14]],
            [2, [99, 97, 95, 93, 91, 89, 87, 85]],
            [3, [0, 12, 25, 37, 50, 62, 75, 87, 99]],
            [4, [0, 1]], // too few
        ]);
        const out = tagLeans(ranked, tags);
        expect(out.high.map((t) => t.tagId)).toEqual([1]);
        expect(out.low.map((t) => t.tagId)).toEqual([2]);
        expect(out.high[0].place).toBeLessThan(0.1);
    });
});
