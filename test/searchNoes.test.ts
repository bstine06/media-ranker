import { afterEach, describe, expect, it, vi } from "vitest";
import { getDb } from "../src/main/db";
import { getSearchHistory, getSearchNoes, recordSearch, setSearchNo } from "../src/main/db/modelData";
import { addFile, newLibrary } from "./helpers";

// A search's "not this" marks: kept per words (case and spaces don't
// matter), taken off again, gone with the file. History is just words.

// Each write a millisecond later, so "newest first" isn't a tie.
let now = 1_000;
const tick = () => vi.spyOn(Date, "now").mockImplementation(() => ++now);
afterEach(() => vi.restoreAllMocks());

describe("search not-this marks", () => {
    it("kept per words, newest first; off again; other words untouched", () => {
        newLibrary();
        tick();
        const [a, b] = [addFile("a.jpg"), addFile("b.jpg")];
        setSearchNo("Sunset  beach", a.id, true);
        setSearchNo("sunset beach", b.id, true);
        setSearchNo("dog", a.id, true);
        expect(getSearchNoes(" SUNSET beach ")).toEqual([b.id, a.id]);
        setSearchNo("sunset beach", b.id, false);
        expect(getSearchNoes("sunset beach")).toEqual([a.id]);
        expect(getSearchNoes("dog")).toEqual([a.id]);
    });

    it("a file gone from the library isn't listed; old 'more like this' rows are ignored", () => {
        newLibrary();
        const [a, b] = [addFile("a.jpg"), addFile("b.jpg")];
        setSearchNo("cat", a.id, true);
        getDb().prepare(`UPDATE files SET status = 'missing' WHERE id = ?`).run(a.id);
        getDb()
            .prepare(`INSERT INTO search_marks (query, file_id, kind, at) VALUES ('cat', ?, 'yes', 1)`)
            .run(b.id);
        expect(getSearchNoes("cat")).toEqual([]);
    });

    it("history lists the words, newest first", () => {
        newLibrary();
        tick();
        recordSearch("cat");
        recordSearch("dog  on a beach");
        expect(getSearchHistory()).toEqual(["dog on a beach", "cat"]);
    });
});
