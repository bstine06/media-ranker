import { describe, expect, it } from "vitest";
import type { FilterNode } from "@renderer/shared/types/types";
import {
    addPiece,
    dropLastWords,
    filterPieces,
    fromPieces,
    removePiece,
    suggest,
    summarize,
    tagPiece,
} from "@renderer/lib/bar";

// The top bar: the filter as pieces, and what the box suggests.

const tag = (id: number): FilterNode => ({ kind: "tag", id });

describe("pieces", () => {
    it("an AND's items are its pieces; an OR is one Advanced piece", () => {
        expect(filterPieces(null)).toEqual([]);
        expect(filterPieces(tag(1))).toEqual([tag(1)]);
        expect(filterPieces({ kind: "group", op: "and", items: [tag(1), tag(2)] })).toEqual([tag(1), tag(2)]);
        expect(filterPieces({ kind: "group", op: "or", items: [tag(1), tag(2)] })).toBeNull();
        expect(filterPieces({ kind: "group", op: "and", items: [tag(1)], without: true })).toBeNull();
    });
    it("adds, replaces the same tag, and removes", () => {
        let f = addPiece(null, tag(1));
        expect(f).toEqual(tag(1));
        f = addPiece(f, tag(2));
        expect(f).toEqual({ kind: "group", op: "and", items: [tag(1), tag(2)] });
        f = addPiece(f, { kind: "tag", id: 1, state: "no" });
        expect(filterPieces(f)).toEqual([tag(2), { kind: "tag", id: 1, state: "no" }]);
        expect(removePiece(f, 0)).toEqual({ kind: "tag", id: 1, state: "no" });
        expect(removePiece(removePiece(f, 0), 0)).toBeNull();
    });
    it("an OR filter joins as one item", () => {
        const or: FilterNode = { kind: "group", op: "or", items: [tag(1), tag(2)] };
        expect(addPiece(or, tag(3))).toEqual({ kind: "group", op: "and", items: [or, tag(3)] });
        expect(fromPieces([or])).toEqual({ kind: "group", op: "and", items: [or] });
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
        const s = suggest("sunny forest wal", cands);
        expect(s[0]).toMatchObject({ name: "Forest Walks", words: 2 });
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
