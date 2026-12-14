import { beforeEach, describe, expect, it } from "vitest";
import { addTagToFile, addTagToFolder } from "../src/main/db";
import { setPassNo, suggestionCounts, suggestionFiles } from "../src/main/pass";
import { DOUBT_BAR, suggestionsOf, type Suggestion } from "../src/main/doubtMath";
import { addFile, folderId, newLibrary, tag } from "./helpers";

// The Model's suggestions: which unanswered files look like a yes (against
// the yeses' guesses), and which of those a Suggestions round still has.

describe("suggestionsOf", () => {
    it("files guessed above the yeses, likeliest first; ties half; below Loose's bar left out", () => {
        const yes = [1, 2, 3, 4];
        const s = suggestionsOf(
            [
                [10, 5], // above every yes
                [11, 3], // above 2, ties 1: 2.5 of 4
                [12, 0], // below every yes
                [13, 3.5], // above 3 of 4
            ],
            yes,
        );
        expect(s).toEqual([
            { fileId: 10, d: 1 },
            { fileId: 13, d: 0.75 },
            { fileId: 11, d: 0.625 },
        ]);
        expect(suggestionsOf([[10, 5]], [])).toEqual([]);
    });

    it("a video's moment goes along; a picture has none", () => {
        const s = suggestionsOf(
            [
                [10, 5, 42.5],
                [11, 5],
            ],
            [1, 2],
        );
        expect(s).toEqual([
            { fileId: 10, d: 1, at: 42.5 },
            { fileId: 11, d: 1 },
        ]);
    });
});

describe("a Suggestions round's files", () => {
    let cat: number;
    beforeEach(() => {
        newLibrary();
        cat = tag("cat");
    });
    const sug = (fileId: number, d = 0.95): Suggestion => ({ fileId, d });
    const ids = (list: Suggestion[], bar = DOUBT_BAR.loose) => suggestionFiles(null, null, cat, list, bar).map((f) => f.id);

    it("still unanswered, in the suggestions' order, from the bar up", () => {
        const a = addFile("a.jpg");
        const b = addFile("b.jpg");
        const c = addFile("c.jpg");
        const list = [sug(b.id, 0.95), sug(a.id, 0.8), sug(c.id, 0.6)];
        expect(ids(list)).toEqual([b.id, a.id, c.id]);
        expect(ids(list, DOUBT_BAR.normal)).toEqual([b.id, a.id]);
        expect(ids(list, DOUBT_BAR.strict)).toEqual([b.id]);
        expect(suggestionCounts(null, null, cat, list)).toEqual({ strict: 1, normal: 2, loose: 3 });
    });

    it("answered since (a yes, a no, a folder's answer): gone", () => {
        const a = addFile("a.jpg");
        const b = addFile("b.jpg");
        const c = addFile("pets/c.jpg");
        const d = addFile("d.jpg");
        addTagToFile(a.id, cat);
        setPassNo(b.id, cat);
        addTagToFolder(folderId("pets"), cat);
        expect(ids([sug(a.id), sug(b.id), sug(c.id), sug(d.id)])).toEqual([d.id]);
    });

    it("keeps to the scope", () => {
        const a = addFile("pets/a.jpg");
        const b = addFile("other/b.jpg");
        expect(suggestionFiles(["pets"], null, cat, [sug(a.id), sug(b.id)], 0.5).map((f) => f.id)).toEqual([a.id]);
    });
});
