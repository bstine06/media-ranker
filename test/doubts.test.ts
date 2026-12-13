import { beforeEach, describe, expect, it } from "vitest";
import { addTagToFile, addTagToFolder, doubtCounts, doubtFiles, getDb, markDoubtChecked, removeTagFromFile } from "../src/main/db";
import { setPassNo } from "../src/main/pass";
import { DOUBT_BAR, doubtsOf, type Doubt } from "../src/main/doubtMath";
import { addFile, folderId, newLibrary, tag } from "./helpers";

// The Model's doubts: which answers it doubts (from guesses made without
// them), and which of those a Doubts round still goes through.

describe("doubtsOf", () => {
    it("a yes guessed below the noes, a no above the yeses; likeliest first", () => {
        const yes: [number, number][] = [
            [1, 5],
            [2, 6],
            [3, 7],
            [4, -3], // below every no
        ];
        const no: [number, number][] = [
            [10, -2],
            [11, -1],
            [12, 0],
            [13, 6.5], // above most yeses
        ];
        const d = doubtsOf(yes, no);
        expect(d[0]).toEqual({ fileId: 4, side: "yes", d: 1 });
        expect(d[1]).toEqual({ fileId: 13, side: "no", d: 0.75 });
        expect(d.map((x) => x.fileId)).toEqual([4, 13]);
    });

    it("ties count half; below Loose's bar left out; nothing with a side empty", () => {
        const d = doubtsOf(
            [
                [1, 0], // ties no 10, below no 11: 1.5 of 2 noes above it
                [2, 9],
            ],
            [
                [10, 0], // ties yes 1: 0.5 of 2 yeses below it (left out)
                [11, 5], // above yes 1
            ],
        );
        expect(d).toEqual([
            { fileId: 1, side: "yes", d: 0.75 },
            { fileId: 11, side: "no", d: 0.5 },
        ]);
        expect(doubtsOf([[1, 0]], [])).toEqual([]);
    });
});

describe("a Doubts round's files", () => {
    let cat: number;
    beforeEach(() => {
        newLibrary();
        cat = tag("cat");
    });
    const doubt = (fileId: number, side: "yes" | "no", d = 0.95): Doubt => ({ fileId, side, d });
    const ids = (doubts: Doubt[], bar = DOUBT_BAR.loose) => doubtFiles(null, null, cat, doubts, bar).map((f) => f.id);

    it("answers still standing, in the doubts' order, from the bar up", () => {
        const a = addFile("a.jpg");
        const b = addFile("b.jpg");
        const c = addFile("c.jpg");
        addTagToFile(a.id, cat);
        setPassNo(b.id, cat);
        addTagToFile(c.id, cat);
        const doubts = [doubt(b.id, "no", 0.95), doubt(a.id, "yes", 0.8), doubt(c.id, "yes", 0.6)];
        expect(ids(doubts)).toEqual([b.id, a.id, c.id]);
        expect(ids(doubts, DOUBT_BAR.normal)).toEqual([b.id, a.id]);
        expect(ids(doubts, DOUBT_BAR.strict)).toEqual([b.id]);
        expect(doubtCounts(null, null, cat, doubts)).toEqual({ strict: 1, normal: 2, loose: 3 });
    });

    it("one half: only the yeses, or only the noes", () => {
        const a = addFile("a.jpg");
        const b = addFile("b.jpg");
        const c = addFile("c.jpg");
        addTagToFile(a.id, cat);
        setPassNo(b.id, cat);
        addTagToFile(c.id, cat);
        const doubts = [doubt(b.id, "no", 0.95), doubt(a.id, "yes", 0.8), doubt(c.id, "yes", 0.6)];
        const half = (side: "yes" | "no") => doubtFiles(null, null, cat, doubts, DOUBT_BAR.loose, side).map((f) => f.id);
        expect(half("yes")).toEqual([a.id, c.id]);
        expect(half("no")).toEqual([b.id]);
    });

    it("an answer changed since isn't doubted (a yes taken off, a no turned yes)", () => {
        const a = addFile("a.jpg");
        const b = addFile("b.jpg");
        addTagToFile(a.id, cat);
        setPassNo(b.id, cat);
        removeTagFromFile(a.id, cat);
        addTagToFile(b.id, cat);
        expect(ids([doubt(a.id, "yes"), doubt(b.id, "no")])).toEqual([]);
    });

    it("looked at in a Doubts round: gone, until the answer or the file changes", () => {
        const a = addFile("a.jpg");
        addTagToFile(a.id, cat);
        markDoubtChecked(a.id, cat);
        expect(ids([doubt(a.id, "yes")])).toEqual([]);
        // The file changed (a crop baked): doubted again.
        getDb().prepare(`UPDATE files SET content_hash = 'new' WHERE id = ?`).run(a.id);
        expect(ids([doubt(a.id, "yes")])).toEqual([a.id]);
        // Checked as a no, then turned back to yes: a yes not looked at.
        markDoubtChecked(a.id, cat);
        removeTagFromFile(a.id, cat);
        markDoubtChecked(a.id, cat);
        addTagToFile(a.id, cat);
        expect(ids([doubt(a.id, "yes")])).toEqual([a.id]);
    });

    it("what a folder decides isn't a pass's to change: left out", () => {
        const a = addFile("pets/a.jpg");
        addTagToFolder(folderId("pets"), cat);
        expect(ids([doubt(a.id, "yes")])).toEqual([]);
    });

    it("keeps to the scope", () => {
        const a = addFile("pets/a.jpg");
        const b = addFile("other/b.jpg");
        addTagToFile(a.id, cat);
        addTagToFile(b.id, cat);
        expect(doubtFiles(["pets"], null, cat, [doubt(a.id, "yes"), doubt(b.id, "yes")], 0.5).map((f) => f.id)).toEqual([
            a.id,
        ]);
    });
});
