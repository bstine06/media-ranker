import { describe, expect, it } from "vitest";
import { getDb } from "../src/main/db";
import type { DbFile } from "../src/main/db";
import { heartFile, heartQueue, addSweepSkips, getSweepFile, markPlaced, HEART_PICKS, HEART_MAX_PICKS } from "../src/main/hearts";
import { getSet, recordPick } from "../src/main/elo";
import { newLibrary, addFile } from "./helpers";
import { NO_TIERS } from "../src/main/tiers";

// Hearts (stamps) put files in Compare's queue until placed (3 picks since,
// and settled; or 12 picks since), and they stay out after. Skips steer Sweep's feed. Neither touches a score.

const queueIds = () => heartQueue(null, null).map((q) => q.file.id);
const set = (id: number, cols: string) => getDb().prepare(`UPDATE files SET ${cols} WHERE id = ?`).run(id);
const files = (n: number, prefix = "f"): DbFile[] => Array.from({ length: n }, (_, i) => addFile(`${prefix}${i}.jpg`));
const pool = { folderPrefixes: null, filter: null };
const opts = { tiers: NO_TIERS, avoid: [] as number[] };

describe("heart queue", () => {
    it("a heart queues the file, even a settled one", () => {
        newLibrary();
        const [a, b] = files(2);
        set(b.id, "settled = 1, comparison_count = 40");
        expect(heartFile(a.id)).toBe(true);
        expect(heartFile(b.id)).toBe(true);
        expect(queueIds()).toEqual([a.id, b.id]);
    });

    it("hearting a waiting file again in the same session changes nothing", () => {
        newLibrary();
        const [a] = files(1);
        heartFile(a.id);
        expect(heartFile(a.id)).toBe(false);
    });

    it(`leaves after ${HEART_PICKS} picks since the heart AND settled`, () => {
        newLibrary();
        const [a] = files(1);
        set(a.id, "comparison_count = 10");
        heartFile(a.id);
        set(a.id, `comparison_count = ${10 + HEART_PICKS}`);
        expect(queueIds()).toEqual([a.id]); // picks, not settled
        set(a.id, `comparison_count = ${10 + HEART_PICKS - 1}, settled = 1`);
        expect(queueIds()).toEqual([a.id]); // settled, too few picks
        set(a.id, `comparison_count = ${10 + HEART_PICKS}`);
        expect(queueIds()).toEqual([]);
    });

    it("hearting a placed file puts it back, with fresh picks to come", () => {
        newLibrary();
        const [a] = files(1);
        heartFile(a.id);
        set(a.id, `comparison_count = ${HEART_PICKS}, settled = 1`);
        expect(queueIds()).toEqual([]);
        expect(heartFile(a.id)).toBe(true);
        expect(queueIds()).toEqual([a.id]);
        set(a.id, `comparison_count = ${2 * HEART_PICKS}`);
        expect(queueIds()).toEqual([]);
    });

    it("once placed, stays out even if it falls out of settled", () => {
        newLibrary();
        const [a] = files(1);
        heartFile(a.id);
        set(a.id, `comparison_count = ${HEART_PICKS}, settled = 1`);
        expect(markPlaced()).toEqual([a.id]);
        set(a.id, "settled = 0");
        expect(queueIds()).toEqual([]);
        expect(heartFile(a.id)).toBe(true); // a new stamp: back in
        expect(queueIds()).toEqual([a.id]);
    });

    it(`leaves after ${HEART_MAX_PICKS} picks since the heart, settled or not`, () => {
        newLibrary();
        const [a] = files(1);
        heartFile(a.id);
        set(a.id, `comparison_count = ${HEART_MAX_PICKS - 1}`);
        expect(queueIds()).toEqual([a.id]);
        set(a.id, `comparison_count = ${HEART_MAX_PICKS}`);
        expect(queueIds()).toEqual([]);
    });

    it("a pick that places a stamped file says so, with its place", () => {
        newLibrary();
        const [a, b, c] = files(3);
        recordPick([c.id, b.id]);
        heartFile(a.id);
        set(a.id, `comparison_count = ${HEART_MAX_PICKS - 1}`);
        const res = recordPick([a.id, b.id])!;
        expect(res.files.map((f) => f.id)).toEqual([a.id, b.id]);
        expect(res.placed.map((p) => p.id)).toEqual([a.id]);
        expect(res.placed[0].rank).toBeGreaterThanOrEqual(1);
        expect(recordPick([c.id, b.id])!.placed).toEqual([]);
    });

    it("files hearted in more sessions go first, then the oldest heart", () => {
        newLibrary();
        const [a, b, c] = files(3);
        heartFile(a.id);
        heartFile(b.id);
        heartFile(c.id);
        // c was hearted in an earlier session too.
        getDb().prepare(`UPDATE hearts SET last_session = 'earlier' WHERE file_id = ?`).run(c.id);
        heartFile(c.id);
        expect(queueIds()).toEqual([c.id, a.id, b.id]);
        expect(heartQueue(null, null)[0].sessions).toBe(2);
    });

    it("a missing file isn't hearted", () => {
        newLibrary();
        const [a] = files(1);
        set(a.id, "status = 'missing'");
        expect(heartFile(a.id)).toBe(false);
        expect(heartFile(9999)).toBe(false);
    });

    it("only queues files in the pool's folders", () => {
        newLibrary();
        const a = addFile("cats/a.jpg");
        const b = addFile("dogs/b.jpg");
        heartFile(a.id);
        heartFile(b.id);
        expect(heartQueue(["cats"], null).map((q) => q.file.id)).toEqual([a.id]);
    });

    it("a heart doesn't change a score", () => {
        newLibrary();
        const [a] = files(1);
        const before = getDb().prepare(`SELECT elo_score, comparison_count, settled FROM files WHERE id = ?`).get(a.id);
        heartFile(a.id);
        expect(getDb().prepare(`SELECT elo_score, comparison_count, settled FROM files WHERE id = ?`).get(a.id)).toEqual(
            before,
        );
    });
});

describe("Compare with a queue", () => {
    it("a queued file is in every set", () => {
        newLibrary();
        const all = files(20);
        heartFile(all[5].id);
        for (let i = 0; i < 30; i++) {
            expect(getSet(pool, 2, opts)!.map((f) => f.id)).toContain(all[5].id);
        }
    });

    it("queued files mostly face other files, now and then each other", () => {
        newLibrary();
        const all = files(20);
        const hearted = all.slice(0, 4).map((f) => f.id);
        for (const id of hearted) heartFile(id);
        let each = 0;
        for (let i = 0; i < 300; i++) {
            const ids = getSet(pool, 2, opts)!.map((f) => f.id);
            if (ids.every((id) => hearted.includes(id))) each++;
        }
        expect(each).toBeGreaterThan(60);
        expect(each).toBeLessThan(180);
    });

    it("works a few at a time, first stamped first", () => {
        newLibrary();
        const all = files(30);
        const hearted = all.slice(0, 12).map((f) => f.id);
        for (const id of hearted) heartFile(id);
        for (let i = 0; i < 100; i++) {
            const ids = getSet(pool, 2, opts)!.map((f) => f.id);
            expect(ids.some((id) => hearted.slice(0, 6).includes(id))).toBe(true);
        }
    });

    it("paused: Compare as if the queue were empty", () => {
        newLibrary();
        const all = files(20);
        heartFile(all[5].id);
        let shown = 0;
        for (let i = 0; i < 30; i++) {
            if (getSet(pool, 2, { ...opts, queue: false })!.some((f) => f.id === all[5].id)) shown++;
        }
        expect(shown).toBeLessThan(20);
    });

    it("the file just on screen isn't straight back (avoid)", () => {
        newLibrary();
        const all = files(20);
        const [a, b] = [all[0].id, all[1].id];
        heartFile(a);
        heartFile(b);
        for (let i = 0; i < 20; i++) {
            const ids = getSet(pool, 2, { tiers: NO_TIERS, avoid: [a] })!.map((f) => f.id);
            expect(ids).toContain(b);
            expect(ids).not.toContain(a);
        }
    });

    it("the queue comes first even with Top and Bottom on", () => {
        newLibrary();
        const all = files(30);
        heartFile(all[0].id);
        const tiers = { top: { unit: "percent", value: 10 }, bottom: { unit: "percent", value: 10 } } as const;
        for (let i = 0; i < 30; i++) {
            expect(getSet(pool, 2, { tiers, avoid: [] })!.map((f) => f.id)).toContain(all[0].id);
        }
    });

    it("a pinned file wins over the queue", () => {
        newLibrary();
        const all = files(10);
        heartFile(all[0].id);
        heartFile(all[1].id);
        heartFile(all[2].id);
        heartFile(all[3].id);
        expect(getSet(pool, 2, opts, [], all[9].id)!.map((f) => f.id)).toContain(all[9].id);
    });

    it("an empty queue: Compare as ever", () => {
        newLibrary();
        files(5);
        expect(getSet(pool, 2, opts)).toHaveLength(2);
    });
});

describe("Sweep feed", () => {
    const draws = (n: number, plain = false, exclude: number[] = []) => {
        const count = new Map<number, number>();
        for (let i = 0; i < n; i++) {
            const f = getSweepFile(null, null, exclude, plain)!;
            count.set(f.id, (count.get(f.id) ?? 0) + 1);
        }
        return count;
    };

    it("skips add up; zero, negative and unknown files are ignored", () => {
        newLibrary();
        const [a] = files(1);
        addSweepSkips([{ fileId: a.id, weight: 2 }]);
        addSweepSkips([
            { fileId: a.id, weight: 3 },
            { fileId: a.id, weight: 0 },
            { fileId: a.id, weight: -5 },
            { fileId: 9999, weight: 4 },
        ]);
        expect(getDb().prepare(`SELECT file_id, weight FROM sweep_skips`).all()).toEqual([{ file_id: a.id, weight: 5 }]);
    });

    it("heavily skipped files come up rarely, but still come up", () => {
        newLibrary();
        const [fresh, skipped] = files(2);
        addSweepSkips([{ fileId: skipped.id, weight: 1000 }]);
        const n = draws(3000).get(skipped.id) ?? 0;
        expect(n).toBeGreaterThan(20);
        expect(n).toBeLessThan(300);
        void fresh;
    });

    it("settled files come up less often", () => {
        newLibrary();
        const [open, settled] = files(2);
        set(settled.id, "settled = 1");
        const n = draws(3000).get(settled.id) ?? 0;
        expect(n).toBeGreaterThan(150);
        expect(n).toBeLessThan(700);
        void open;
    });

    it("overlay hidden: a plain random slideshow, skips ignored", () => {
        newLibrary();
        const [, skipped] = files(2);
        addSweepSkips([{ fileId: skipped.id, weight: 1000 }]);
        set(skipped.id, "settled = 1");
        const n = draws(3000, true).get(skipped.id) ?? 0;
        expect(n).toBeGreaterThan(1200);
        expect(n).toBeLessThan(1800);
    });

    it("never returns an excluded file; null when none are left", () => {
        newLibrary();
        const [a, b] = files(2);
        expect([...draws(200, false, [a.id]).keys()]).toEqual([b.id]);
        expect(getSweepFile(null, null, [a.id, b.id], false)).toBeNull();
    });
});
