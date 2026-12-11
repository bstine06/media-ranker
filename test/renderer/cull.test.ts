import { describe, expect, it } from "vitest";
import type { DbFile } from "@renderer/shared/types/types";
import {
    atEnd,
    type CullRound,
    cullFromSaved,
    cullToSaved,
    savedCullIds,
    cullBack,
    cullCompare,
    cullCount,
    cullDrop,
    cullGoing,
    cullNext,
    cullReviewToggle,
    cullSummary,
    cullToggleKeep,
    cullKeepAll,
    heldRound,
    startCull,
} from "@renderer/lib/cull";

// A cull round: stepping past deletes unless kept; Space keeps; S keeps for
// Compare; the review flips going / kept; nothing else.

const files = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, path: `a/${i + 1}.jpg` }) as DbFile);

describe("size", () => {
    it("a % of the ranked files, at least one", () => {
        expect(cullCount({ unit: "percent", value: 10 }, 240)).toBe(24);
        expect(cullCount({ unit: "percent", value: 10 }, 4)).toBe(1);
        expect(cullCount({ unit: "percent", value: 10 }, 0)).toBe(0);
    });
    it("a number of files, at most all of them", () => {
        expect(cullCount({ unit: "files", value: 20 }, 240)).toBe(20);
        expect(cullCount({ unit: "files", value: 20 }, 7)).toBe(7);
    });
    it("the round takes them from the worst end", () => {
        expect(startCull(files(10), { unit: "files", value: 3 }).files.map((f) => f.id)).toEqual([1, 2, 3]);
    });
});

describe("going through", () => {
    it("E marks the file left behind; a kept one stays kept", () => {
        let r = startCull(files(3), { unit: "files", value: 3 });
        r = cullNext(r);
        r = cullToggleKeep(r, 2);
        r = cullNext(r);
        r = cullNext(r);
        expect(atEnd(r)).toBe(true);
        expect(r.marks).toEqual({ 1: "delete", 2: "keep", 3: "delete" });
        expect(cullGoing(r).map((f) => f.id)).toEqual([1, 3]);
        expect(cullNext(r)).toBe(r);
    });
    it("Space twice: back to undecided on the current file, to delete on one stepped past", () => {
        let r = startCull(files(3), { unit: "files", value: 3 });
        r = cullToggleKeep(cullToggleKeep(r, 1), 1);
        expect(r.marks[1]).toBeUndefined();
        r = cullBack(cullNext(cullNext(r)));
        expect(r.pos).toBe(1);
        r = cullToggleKeep(r, 1);
        expect(r.marks[1]).toBe("keep");
        r = cullToggleKeep(r, 1);
        expect(r.marks[1]).toBe("delete");
    });
    it("S: kept, for Compare; Space takes that back too", () => {
        let r = cullCompare(startCull(files(2), { unit: "files", value: 2 }), 1);
        r = cullNext(r);
        expect(r.marks[1]).toBe("compare");
        expect(cullSummary(r)).toEqual({ delete: 0, keep: 0, compare: 1 });
        expect(cullToggleKeep(r, 1).marks[1]).toBe("delete");
    });
    it("Q from the start stays there", () => {
        const r = startCull(files(2), { unit: "files", value: 2 });
        expect(cullBack(r)).toBe(r);
    });
});

describe("review and changes elsewhere", () => {
    it("a click flips going and kept", () => {
        let r = cullNext(startCull(files(2), { unit: "files", value: 2 }));
        r = cullReviewToggle(r, 1);
        expect(r.marks[1]).toBe("keep");
        expect(cullReviewToggle(r, 1).marks[1]).toBe("delete");
    });
    it("a file deleted elsewhere leaves the round; the place stays on the same file", () => {
        let r = cullNext(cullNext(startCull(files(4), { unit: "files", value: 4 })));
        expect(r.files[r.pos].id).toBe(3);
        r = cullDrop(r, new Set([1]));
        expect(r.files[r.pos].id).toBe(3);
        expect(r.files.map((f) => f.id)).toEqual([2, 3, 4]);
    });
});

describe("saving a round", () => {
    const file = (id: number) => ({ id }) as DbFile;
    const round = (): CullRound => ({
        files: [1, 2, 3, 4, 5].map(file),
        pos: 3,
        marks: { 1: "delete", 2: "keep", 3: "compare" },
    });

    it("comes back as it was", () => {
        const json = cullToSaved(round());
        expect(savedCullIds(json)).toEqual([1, 2, 3, 4, 5]);
        const back = cullFromSaved(json, [5, 3, 1, 2, 4].map(file))!;
        expect(back.files.map((f) => f.id)).toEqual([1, 2, 3, 4, 5]);
        expect(back.pos).toBe(3);
        expect(back.marks).toEqual({ 1: "delete", 2: "keep", 3: "compare" });
    });

    it("files gone since drop out, and the place moves with them", () => {
        const back = cullFromSaved(cullToSaved(round()), [2, 3, 5].map(file))!;
        expect(back.files.map((f) => f.id)).toEqual([2, 3, 5]);
        expect(back.pos).toBe(2);
        expect(back.marks).toEqual({ 2: "keep", 3: "compare" });
    });

    it("nothing left, or unreadable: no round", () => {
        expect(cullFromSaved(cullToSaved(round()), [])).toBeNull();
        expect(cullFromSaved("not json", [file(1)])).toBeNull();
        expect(savedCullIds("{}")).toEqual([]);
    });
});

describe("cull first (held files)", () => {
    it("no saved round: all held files in order, nothing marked", () => {
        const r = heldRound(null, files(3))!;
        expect(r.files.map((f) => f.id)).toEqual([1, 2, 3]);
        expect(r.pos).toBe(0);
        expect(r.marks).toEqual({});
        expect(heldRound(null, [])).toBeNull();
    });
    it("a saved round comes back; files held since go at the end, gone ones drop out", () => {
        let r = heldRound(null, files(3))!;
        r = cullNext(cullNext(r));
        const json = cullToSaved(r);
        const now = [...files(4)].filter((f) => f.id !== 1);
        const back = heldRound(json, now)!;
        expect(back.files.map((f) => f.id)).toEqual([2, 3, 4]);
        expect(back.pos).toBe(1);
        expect(back.marks).toEqual({ 2: "delete" });
    });
    it("keep all takes every delete mark off", () => {
        let r = heldRound(null, files(3))!;
        r = cullNext(cullNext(r));
        r = cullToggleKeep(r, 3);
        const kept = cullKeepAll(r);
        expect(cullGoing(kept)).toEqual([]);
        expect(kept.marks).toEqual({ 1: "keep", 2: "keep", 3: "keep" });
    });
});
