import { describe, expect, it } from "vitest";
import type { FilterNode } from "@renderer/shared/types/types";
import { dropLastWords, filterRows, fromRows, setRow, suggest, summarize, tagPiece, withPiece } from "@renderer/lib/bar";

// The top bar: the filter as rows (AND inside, OR between), and what the
// box suggests.

const tag = (id: number): FilterNode => ({ kind: "tag", id });
const and = (...items: FilterNode[]): FilterNode => ({ kind: "group", op: "and", items });
const or = (...items: FilterNode[]): FilterNode => ({ kind: "group", op: "or", items });

describe("rows", () => {
    it("reads AND as one row and OR as rows", () => {
        expect(filterRows(null)).toEqual([[]]);
        expect(filterRows(tag(1))).toEqual([[tag(1)]]);
        expect(filterRows(and(tag(1), tag(2)))).toEqual([[tag(1), tag(2)]]);
        expect(filterRows(or(and(tag(1), tag(2)), tag(3)))).toEqual([[tag(1), tag(2)], [tag(3)]]);
    });
    it("can't show groups inside groups or a WITHOUT group", () => {
        expect(filterRows(and(tag(1), or(tag(2), tag(3))))).toBeNull();
        expect(filterRows({ kind: "group", op: "and", items: [tag(1)], without: true })).toBeNull();
        expect(filterRows(or(and(tag(1), and(tag(2)))))).toBeNull();
    });
    it("writes rows back, dropping empty ones", () => {
        expect(fromRows([[]])).toBeNull();
        expect(fromRows([[tag(1)], []])).toEqual(tag(1));
        expect(fromRows([[tag(1), tag(2)]])).toEqual(and(tag(1), tag(2)));
        expect(fromRows([[tag(1), tag(2)], [tag(3)]])).toEqual(or(and(tag(1), tag(2)), tag(3)));
        const rows = [[tag(1), tag(2)], [tag(3)]];
        expect(filterRows(fromRows(rows))).toEqual(rows);
    });
    it("a row holds a tag, measurer or count once", () => {
        expect(withPiece([tag(1), tag(2)], { kind: "tag", id: 1, state: "no" })).toEqual([
            { kind: "tag", id: 1, state: "no" },
            tag(2),
        ]);
        expect(withPiece([tag(1)], tag(2))).toEqual([tag(1), tag(2)]);
        const m = (min: number): FilterNode => ({ kind: "measure", measurer: "bpm", min, max: null });
        expect(withPiece([m(1), tag(1)], m(2))).toEqual([m(2), tag(1)]);
        const c = (n: number): FilterNode => ({ kind: "count", op: "<", n, from: 4 });
        expect(withPiece([c(1)], c(3))).toEqual([c(3)]);
    });
    it("edits the piece at a place, and adds rows", () => {
        expect(withPiece([tag(1), tag(2)], tag(3), 0)).toEqual([tag(3), tag(2)]);
        expect(setRow([[tag(1)]], 1, [tag(2)])).toEqual([[tag(1)], [tag(2)]]);
        expect(setRow([[tag(1)], [tag(2)]], 0, [])).toEqual([[], [tag(2)]]);
    });
    it("keys on the second Space pick the tag's state", () => {
        expect(tagPiece(1, { shift: false, alt: false })).toEqual(tag(1));
        expect(tagPiece(1, { shift: true, alt: false })).toEqual({ kind: "tag", id: 1, without: true });
        expect(tagPiece(1, { shift: false, alt: true })).toEqual({ kind: "tag", id: 1, state: "no" });
        expect(tagPiece(1, { shift: true, alt: true })).toEqual({ kind: "tag", id: 1, state: "unanswered" });
    });
});

describe("suggestions", () => {
    const cands = [
        { kind: "tag", key: "1", name: "forest" },
        { kind: "tag", key: "2", name: "rainforest" },
        { kind: "collection", key: "Forest Walks", name: "Forest Walks" },
        { kind: "tag", key: "3", name: "dog" },
    ];
    it("matches the last words, names starting with them first", () => {
        const s = suggest("a dog in the fores", cands);
        expect(s.map((x) => x.name)).toEqual(["forest", "Forest Walks", "rainforest"]);
        expect(s.every((x) => x.words === 1)).toBe(true);
    });
    it("a longer run of words wins and counts its words", () => {
        expect(suggest("sunny forest wal", cands)[0]).toMatchObject({ name: "Forest Walks", words: 2 });
    });
    it("nothing typed, nothing suggested", () => {
        expect(suggest("  ", cands)).toEqual([]);
    });
    it("a pick takes its words out of the box", () => {
        expect(dropLastWords("a dog in the forest wal ", 2)).toBe("a dog in the");
        expect(dropLastWords("forest", 1)).toBe("");
    });
    it("summarizes a long list", () => {
        expect(summarize(["Beach"])).toBe("Beach");
        expect(summarize(["Beach", "Forest"])).toBe("Beach, Forest");
        expect(summarize(["Beach", "Forest", "City", "Snow"])).toBe("Beach +3 more");
    });
});

describe("field pieces", () => {
    it("one date range per field; words each once", () => {
        const range = (min: string) => ({ kind: "field" as const, field: 1, by: "date" as const, min, max: null });
        expect(withPiece([range("2015")], range("2016"))).toEqual([range("2016")]);
        const word = (text: string) => ({ kind: "field" as const, field: 1, by: "word" as const, text });
        expect(withPiece([word("tokyo")], word("night"))).toEqual([word("tokyo"), word("night")]);
        expect(withPiece([word("tokyo")], word("tokyo"))).toEqual([word("tokyo")]);
    });
});
