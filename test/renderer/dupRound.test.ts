import { describe, expect, it } from "vitest";
import {
    dupAtEnd,
    dupDrop,
    dupFinish,
    dupKeep,
    dupKeepBoth,
    dupPair,
    dupSummary,
    dupToggleSpared,
    startDupRound,
} from "@renderer/lib/dupRound";
import type { DbFile } from "@renderer/shared/types/types";

// A duplicates round: two at a time, winner stays.

const f = (id: number) => ({ id }) as DbFile;
const ids = (p: [DbFile, DbFile] | null) => p && p.map((x) => x.id);

describe("duplicates round", () => {
    it("winner stays: a group of n takes n − 1 picks", () => {
        let r = startDupRound([[f(1), f(2), f(3)], [f(4), f(5)]]);
        expect(ids(dupPair(r))).toEqual([1, 2]);
        r = dupKeep(r, 2);
        expect(ids(dupPair(r))).toEqual([2, 3]);
        r = dupKeep(r, 2);
        expect(ids(dupPair(r))).toEqual([4, 5]);
        r = dupKeep(r, 4);
        expect(dupAtEnd(r)).toBe(true);
        // Everything going leaves its answers to its group's last copy standing.
        expect(dupFinish(r).merges).toEqual([
            { keep: 2, drop: 1 },
            { keep: 2, drop: 3 },
            { keep: 4, drop: 5 },
        ]);
    });

    it("the winner changing carries earlier copies to the new one", () => {
        let r = startDupRound([[f(1), f(2), f(3)]]);
        r = dupKeep(r, 1);
        r = dupKeep(r, 3);
        expect(dupFinish(r).merges).toEqual([
            { keep: 3, drop: 2 },
            { keep: 3, drop: 1 },
        ]);
    });

    it("keep both: not a copy, it stays and is set aside with the copy it met", () => {
        let r = startDupRound([[f(1), f(2), f(3)]]);
        r = dupKeepBoth(r);
        expect(ids(dupPair(r))).toEqual([1, 3]);
        r = dupKeep(r, 1);
        expect(dupFinish(r)).toEqual({ merges: [{ keep: 1, drop: 3 }], apart: [[1, 2]] });
        expect(dupSummary(r)).toEqual({ going: 1, apart: 1, groups: 1 });
    });

    it("a copy spared in the review stays and merges nothing", () => {
        let r = startDupRound([[f(1), f(2)]]);
        r = dupKeep(r, 1);
        r = dupToggleSpared(r, 2);
        expect(dupFinish(r).merges).toEqual([]);
        expect(dupSummary(r).going).toBe(0);
        r = dupToggleSpared(r, 2);
        expect(dupFinish(r).merges).toEqual([{ keep: 1, drop: 2 }]);
    });

    it("a file gone elsewhere leaves its group", () => {
        let r = startDupRound([[f(1), f(2), f(3)], [f(4), f(5)]]);
        // The kept copy so far goes: the one it met takes its place.
        r = dupDrop(r, 1);
        expect(ids(dupPair(r))).toEqual([2, 3]);
        // A pair losing one is done.
        r = dupDrop(r, 3);
        expect(ids(dupPair(r))).toEqual([4, 5]);
    });

    it("groups of one are left out", () => {
        expect(startDupRound([[f(1)], [f(2), f(3)]]).groups).toHaveLength(1);
    });
});
