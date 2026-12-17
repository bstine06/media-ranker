import { describe, expect, it } from "vitest";
import { addTagToFile, removeTagFromFile, addFolderNo, getTagsForFile, getNoesForFile, getDb, mergeDuplicate } from "../src/main/db";
import { setPassNo } from "../src/main/pass";
import { newLibrary, addFile, tag, folderId } from "./helpers";

// Resolving duplicates: the copy that goes leaves its answers to the kept one.

const tagNames = (id: number) => getTagsForFile(id).map((t) => t.name).sort();
const noNames = (id: number) => getNoesForFile(id).map((t) => t.name).sort();
const pick = (w: number, l: number) =>
    getDb().prepare(`INSERT INTO comparisons (winner_id, loser_id) VALUES (?, ?)`).run(w, l);
const picksOf = (id: number) =>
    (
        getDb().prepare(`SELECT COUNT(*) AS n FROM comparisons WHERE winner_id = ? OR loser_id = ?`).get(id, id) as {
            n: number;
        }
    ).n;

describe("merging a duplicate into the kept copy", () => {
    it("own tags and noes move over; yes beats no", () => {
        newLibrary();
        const keep = addFile("a.jpg");
        const drop = addFile("b.jpg");
        addTagToFile(keep.id, tag("beach"));
        addTagToFile(drop.id, tag("sunset"));
        // The kept copy said no to ocean; the dropped one has it: yes wins.
        addTagToFile(keep.id, tag("ocean"));
        removeTagFromFile(keep.id, tag("ocean"));
        addTagToFile(drop.id, tag("ocean"));
        // The dropped copy said no to people (by hand) and dog (in a pass).
        addTagToFile(drop.id, tag("people"));
        removeTagFromFile(drop.id, tag("people"));
        setPassNo(drop.id, tag("dog"));
        mergeDuplicate(keep.id, drop.id);
        expect(tagNames(keep.id)).toEqual(["beach", "ocean", "sunset"]);
        expect(noNames(keep.id)).toEqual(["dog", "people"]);
    });

    it("a no doesn't land on a tag the kept copy has", () => {
        newLibrary();
        const keep = addFile("a.jpg");
        const drop = addFile("b.jpg");
        addTagToFile(keep.id, tag("cat"));
        addTagToFile(drop.id, tag("cat"));
        removeTagFromFile(drop.id, tag("cat"));
        mergeDuplicate(keep.id, drop.id);
        expect(tagNames(keep.id)).toEqual(["cat"]);
        expect(noNames(keep.id)).toEqual([]);
    });

    it("folder tags stay with their folder; the kept folder's noes win", () => {
        newLibrary();
        const keep = addFile("home/a.jpg");
        const drop = addFile("beach/b.jpg");
        getDb().prepare(`INSERT INTO folder_tags (folder_id, tag_id) VALUES (?, ?)`).run(folderId("beach"), tag("sand"));
        addTagToFile(drop.id, tag("dog"));
        addFolderNo(folderId("home"), tag("dog"));
        mergeDuplicate(keep.id, drop.id);
        expect(tagNames(keep.id)).toEqual([]);
    });

    it("picks move to the kept copy; picks between the two go", () => {
        newLibrary();
        const keep = addFile("a.jpg");
        const drop = addFile("b.jpg");
        const other = addFile("c.jpg");
        pick(keep.id, other.id);
        pick(other.id, drop.id);
        pick(drop.id, other.id);
        pick(keep.id, drop.id);
        mergeDuplicate(keep.id, drop.id);
        expect(picksOf(keep.id)).toBe(3);
        expect(picksOf(drop.id)).toBe(0);
    });
});
