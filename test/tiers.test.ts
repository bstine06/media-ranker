import { describe, expect, it } from "vitest";
import { getDb } from "../src/main/db";
import type { DbFile } from "../src/main/db";
import { getSet, TOP_SD } from "../src/main/elo";
import { KNOWN, NO_TIERS, chanceAbove, normalCdf, tierCount, tierLines, wrongSide, type Tiers } from "../src/main/tiers";
import { newLibrary, addFile } from "./helpers";

// Compare's Top / Bottom toggles: sizes become score lines over the whole
// library; the files whose side (bottom) or order (top) is still open get
// worked, and the rest of the library still shows up now and then.

const pct = (value: number) => ({ unit: "percent" as const, value });
const count = (value: number) => ({ unit: "files" as const, value });
const pool = { folderPrefixes: null, filter: null };
const setScore = (id: number, score: number, sd: number, settled = 0, compared = 10) =>
    getDb()
        .prepare(`UPDATE files SET elo_score = ?, score_sd = ?, settled = ?, comparison_count = ? WHERE id = ?`)
        .run(score, sd, settled, compared, id);

describe("sizes and lines", () => {
    it("a % or a number of files, never more than half the library", () => {
        expect(tierCount(pct(10), 1000)).toBe(100);
        expect(tierCount(pct(2.5), 1000)).toBe(25);
        expect(tierCount(count(200), 1000)).toBe(200);
        expect(tierCount(count(800), 1000)).toBe(500);
        expect(tierCount(pct(50), 7)).toBe(3);
        expect(tierCount(pct(10), 1)).toBe(0);
    });

    it("the line sits halfway between the last file in and the first out", () => {
        const files = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000].map((elo_score) => ({ elo_score }));
        expect(tierLines(files, { top: pct(20), bottom: count(3) })).toEqual({ top: 850, bottom: 350 });
        expect(tierLines(files, NO_TIERS)).toEqual({ top: null, bottom: null });
        expect(tierLines([{ elo_score: 1 }], { top: pct(50), bottom: null })).toEqual({ top: null, bottom: null });
    });

    it("chances: the normal curve", () => {
        expect(normalCdf(0)).toBeCloseTo(0.5, 6);
        expect(normalCdf(1.6449)).toBeCloseTo(0.95, 3);
        expect(normalCdf(-1.6449)).toBeCloseTo(0.05, 3);
        expect(wrongSide(700, 100, 700)).toBeCloseTo(0.5, 6);
        expect(wrongSide(500, 100, 700)).toBeCloseTo(wrongSide(900, 100, 700), 9);
        expect(wrongSide(500, 100, 700)).toBeLessThan(KNOWN);
        expect(wrongSide(500, 300, 700)).toBeGreaterThan(KNOWN); // far, but very unsure
        expect(chanceAbove(800, 100, 700)).toBeCloseTo(normalCdf(1), 6);
    });
});

describe("Compare with Top / Bottom on", () => {
    /** 100 files spread from 400 to 1600, all settled (sd 60), from two
     *  collections so they can face each other. */
    function library(): DbFile[] {
        newLibrary();
        const all = Array.from({ length: 100 }, (_, i) => addFile(`${i % 2 ? "a" : "b"}/f${i}.jpg`));
        all.forEach((f, i) => setScore(f.id, 400 + i * 12, 60, 1, 30));
        return all;
    }
    /** How often each file is in a set, over `n` sets in a row (each
     *  avoiding the one before, as on screen). */
    function shown(tiers: Tiers, n = 400): Map<number, number> {
        const seen = new Map<number, number>();
        let avoid: number[] = [];
        for (let i = 0; i < n; i++) {
            const set = getSet(pool, 2, { tiers, avoid })!;
            for (const f of set) seen.set(f.id, (seen.get(f.id) ?? 0) + 1);
            avoid = set.map((f) => f.id);
        }
        return seen;
    }

    it("Bottom: an unsure file near the line comes up far more than a known one", () => {
        const all = library();
        // The line (bottom 10%) is between file 9 and 10, about 514.
        const open = all[20]; // 640, but very unsure: could be either side
        const known = all[3]; // 436, sure: clearly bottom
        setScore(open.id, 640, 250, 0, 4);
        const seen = shown({ top: null, bottom: pct(10) });
        expect(seen.get(open.id) ?? 0).toBeGreaterThan(150);
        expect(seen.get(known.id) ?? 0).toBeLessThan(40);
    });

    it("Bottom: its opponents sit near the line", () => {
        const all = library();
        const open = all[20];
        setScore(open.id, 640, 250, 0, 4);
        const near: number[] = [];
        for (let i = 0; i < 200; i++) {
            const set = getSet(pool, 2, { tiers: { top: null, bottom: pct(10) }, avoid: [] })!;
            const other = set.find((f) => f.id !== open.id);
            if (set.some((f) => f.id === open.id) && other) near.push(Math.abs(other.elo_score - 514));
        }
        near.sort((a, b) => a - b);
        expect(near[Math.floor(near.length / 2)]).toBeLessThan(150); // median within ~12 files of the line
    });

    it("Top: an unsettled file that could be in the top group comes up most", () => {
        const all = library();
        const open = all[95]; // near the top, unsettled
        setScore(open.id, 1540, 200, 0, 4);
        const low = all[30]; // unsettled too, but nowhere near the top
        setScore(low.id, 760, 130, 0, 4);
        const seen = shown({ top: pct(10), bottom: null });
        expect(seen.get(open.id) ?? 0).toBeGreaterThan(150);
        expect(seen.get(low.id) ?? 0).toBeLessThan(seen.get(open.id)! / 3);
    });

    it("Bottom: a settled file right on the line is left alone (borderline)", () => {
        const all = library();
        // File 9 (508) sits next to the line (514), settled: no work, only
        // the odd longest-unseen set.
        const seen = shown({ top: null, bottom: pct(10) });
        expect(seen.get(all[9].id) ?? 0).toBeLessThan(40);
    });

    it(`Top: settled isn't enough there; worked until sure to ${TOP_SD} points`, () => {
        const all = library();
        const top = all[96]; // 1552: settled at sd 100, still rough for the top
        setScore(top.id, 1552, 100, 1, 30);
        expect(shown({ top: pct(10), bottom: null }).get(top.id) ?? 0).toBeGreaterThan(80);
        setScore(top.id, 1552, TOP_SD - 5, 1, 30);
        expect(shown({ top: pct(10), bottom: null }).get(top.id) ?? 0).toBeLessThan(40);
    });

    it("Both: works whichever end is less sure", () => {
        const all = library();
        const top = all[95];
        const bottom = all[12];
        setScore(top.id, 1540, 200, 0, 4);
        setScore(bottom.id, 520, 200, 0, 4);
        const seen = shown({ top: pct(10), bottom: pct(10) });
        expect(seen.get(top.id) ?? 0).toBeGreaterThan(80);
        expect(seen.get(bottom.id) ?? 0).toBeGreaterThan(80);
    });

    it("the rest still shows up: about 1 in 5 sets start anywhere", () => {
        const all = library();
        setScore(all[20].id, 640, 250, 0, 4);
        const seen = shown({ top: null, bottom: pct(10) }, 600);
        // Middle files (well above the line, settled) still appear.
        const middle = all.slice(40, 80).filter((f) => (seen.get(f.id) ?? 0) > 0);
        expect(middle.length).toBeGreaterThan(10);
    });

    it("nothing open at either end: Compare as with both off", () => {
        library();
        expect(getSet(pool, 2, { tiers: { top: pct(10), bottom: pct(10) }, avoid: [] })).toHaveLength(2);
    });
});
