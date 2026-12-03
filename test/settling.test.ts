import { describe, expect, it } from "vitest";
import { getDb } from "../src/main/db";
import { recordPick, type PoolFilter } from "../src/main/elo";
import { refitScores } from "../src/main/scores";
import { newLibrary, addFile, tag, fileRow } from "./helpers";

// A file is settled once its score is sure AND it has faced about 5 files
// from other collections. Picks made with a tag filter on count in full for
// the score but never as picks against other collections: the files there
// all share the tag, so they say little about where the file sits.

/** A from "cats" against six from "dogs", winning and losing in turn. */
function pickMany(from?: PoolFilter): number {
    const a = addFile("cats/a.jpg");
    addFile("cats/b.jpg");
    const dogs = Array.from({ length: 6 }, (_, i) => addFile(`dogs/d${i}.jpg`));
    for (let k = 0; k < 30; k++) {
        const d = dogs[k % dogs.length].id;
        recordPick(k % 2 === 0 ? [a.id, d] : [d, a.id], from);
    }
    return a.id;
}

const outsideFlags = (): number[] =>
    (getDb().prepare(`SELECT outside FROM comparisons ORDER BY id`).all() as { outside: number }[]).map((r) => r.outside);

describe("settling", () => {
    it("picks across collections with no filter settle a file", async () => {
        newLibrary();
        const a = pickMany({ folderPrefixes: null, filter: null });
        await refitScores();
        expect(outsideFlags().every((o) => o === 1)).toBe(true);
        expect(fileRow(a).settled).toBe(1);
    });

    it("the same picks with a tag filter on don't settle it", async () => {
        newLibrary();
        const beach = tag("beach");
        const a = pickMany({ folderPrefixes: null, filter: { kind: "tag", id: beach } });
        await refitScores();
        expect(outsideFlags().every((o) => o === 0)).toBe(true);
        expect(fileRow(a).settled).toBe(0);
    });

    it("they still move scores just the same", async () => {
        newLibrary();
        const plain = pickMany({ folderPrefixes: null, filter: null });
        await refitScores();
        const plainScore = fileRow(plain).elo_score;
        newLibrary();
        const filtered = pickMany({ folderPrefixes: null, filter: { kind: "tag", id: tag("beach") } });
        await refitScores();
        expect(fileRow(filtered).elo_score).toBeCloseTo(plainScore, 6);
    });

    it("a filter of only empty groups is no filter", () => {
        newLibrary();
        pickMany({ folderPrefixes: null, filter: { kind: "group", op: "and", items: [] } });
        expect(outsideFlags().every((o) => o === 1)).toBe(true);
    });

    it("a collection filter alone is no tag filter (collections already count)", () => {
        newLibrary();
        pickMany({ folderPrefixes: ["cats", "dogs"], filter: null });
        expect(outsideFlags().every((o) => o === 1)).toBe(true);
    });
});
