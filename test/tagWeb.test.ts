import { describe, expect, it } from "vitest";
import { countWeb, lift } from "../src/main/tagWebMath";

// The tag web's counting: pairs measured over files answered for both.

const ids = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);
const rows = (tagId: number, files: number[]): { fileId: number; tagId: number }[] =>
    files.map((fileId) => ({ fileId, tagId }));
const range = (from: number, to: number): number[] => ids(to - from + 1).map((i) => i + from - 1);

describe("tag web counts", () => {
    it("counts yes and answered per tag; yes beats no", () => {
        const w = countWeb(ids(10), rows(1, [1, 2, 3]), rows(1, [3, 4, 5]), new Set());
        expect(w.tags).toEqual([{ tagId: 1, yes: 3, answered: 5 }]);
    });

    it("an off tag counts every file as answered", () => {
        const w = countWeb(ids(10), rows(1, [1, 2]), [], new Set([1]));
        expect(w.tags[0].answered).toBe(10);
    });

    it("ignores answers outside the selection", () => {
        const w = countWeb(ids(4), rows(1, [1, 99]), rows(1, [100]), new Set());
        expect(w.tags).toEqual([{ tagId: 1, yes: 1, answered: 1 }]);
    });

    it("measures a pair over files answered for both", () => {
        // 100 files, all answered for both. Tag 1 on 1–40, tag 2 on 1–20 + 41–50.
        const all = ids(100);
        const yes = [...rows(1, range(1, 40)), ...rows(2, [...range(1, 20), ...range(41, 50)])];
        const no = [...rows(1, range(41, 100)), ...rows(2, [...range(21, 40), ...range(51, 100)])];
        const w = countWeb(all, yes, no, new Set());
        const p = w.pairs[0];
        expect(p).toEqual({ a: 1, b: 2, both: 20, over: 100, withA: 40, withB: 30 });
        // 20 together where 40 × 30 / 100 = 12 were to be expected.
        expect(lift(p)).toBeCloseTo(20 / 12);
    });

    it("leaves unanswered files out of a pair", () => {
        // Tag 2 answered only on 1–20 (all yes): over the answered files,
        // tag 1 is everywhere tag 2 is, so no pull either way.
        const w = countWeb(ids(100), [...rows(1, range(1, 50)), ...rows(2, range(1, 20))], rows(1, range(51, 100)), new Set());
        const p = w.pairs[0];
        expect(p.over).toBe(20);
        expect(lift(p)).toBeCloseTo(1);
    });

    it("keeps pairs that never meet only when they were expected to", () => {
        const all = ids(100);
        const allNo = (t: number, yes: number[]) => rows(t, all.filter((f) => !yes.includes(f)));
        const a = range(1, 30);
        const b = range(31, 60);
        const c = [99];
        const w = countWeb(all, [...rows(1, a), ...rows(2, b), ...rows(3, c)], [...allNo(1, a), ...allNo(2, b), ...allNo(3, c)], new Set());
        // 1 and 2: 30 × 30 / 100 = 9 expected, none together: kept.
        expect(w.pairs.find((p) => p.a === 1 && p.b === 2)?.both).toBe(0);
        // 1 and 3: under one expected: dropped.
        expect(w.pairs.find((p) => p.a === 1 && p.b === 3)).toBeUndefined();
    });

    it("drops pairs with a single file together", () => {
        const w = countWeb(ids(10), [...rows(1, [1]), ...rows(2, [1])], [], new Set([1, 2]));
        expect(w.pairs).toEqual([]);
    });
});
