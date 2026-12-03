import { describe, expect, it } from "vitest";
import {
    addTagToFile,
    removeTagFromFile,
    addTagToFolder,
    addFolderNo,
    addTagImplication,
    removeTagImplication,
    getTagsForFile,
    getNoesForFile,
    getDb,
} from "../src/main/db";
import { setPassNo } from "../src/main/pass";
import { newLibrary, addFile, tag, folderId } from "./helpers";

// The one rule: a tag on a file is its own or inherited (folder or link),
// never both. Inherited wins and drops the own copy. Noes follow it too.

const tagsOf = (fileId: number) =>
    Object.fromEntries(getTagsForFile(fileId).map((t) => [t.name, t.inherited ? "inherited" : "own"]));
const ownRows = (fileId: number) =>
    (getDb().prepare(`SELECT tag_id FROM file_tags WHERE file_id = ?`).all(fileId) as { tag_id: number }[]).map(
        (r) => r.tag_id,
    );
const noesOf = (fileId: number) => getNoesForFile(fileId).map((t) => t.name);

describe("tag inheritance", () => {
    it("a file's own tag is own", () => {
        newLibrary();
        const f = addFile("a.jpg");
        addTagToFile(f.id, tag("cat"));
        expect(tagsOf(f.id)).toEqual({ cat: "own" });
    });

    it("a folder tag drops the files' own copies", () => {
        newLibrary();
        const f = addFile("cats/a.jpg");
        const cat = tag("cat");
        addTagToFile(f.id, cat);
        expect(addTagToFolder(folderId("cats"), cat)).toEqual({ ok: true });
        expect(tagsOf(f.id)).toEqual({ cat: "inherited" });
        expect(ownRows(f.id)).toEqual([]);
    });

    it("an inherited tag can't be added as the file's own", () => {
        newLibrary();
        const f = addFile("cats/a.jpg");
        const cat = tag("cat");
        addTagToFolder(folderId("cats"), cat);
        addTagToFile(f.id, cat);
        expect(ownRows(f.id)).toEqual([]);
        expect(tagsOf(f.id)).toEqual({ cat: "inherited" });
    });

    it("a link (kitten → cat) gives the implied tag and drops its own copy", () => {
        newLibrary();
        const f = addFile("a.jpg");
        const kitten = tag("kitten");
        const cat = tag("cat");
        addTagToFile(f.id, cat);
        addTagToFile(f.id, kitten);
        expect(addTagImplication(kitten, cat)).toEqual({ ok: true });
        expect(tagsOf(f.id)).toEqual({ kitten: "own", cat: "inherited" });
        expect(ownRows(f.id)).toEqual([kitten]);
    });

    it("links chain (kitten → cat → animal)", () => {
        newLibrary();
        const f = addFile("a.jpg");
        const [kitten, cat, animal] = [tag("kitten"), tag("cat"), tag("animal")];
        addTagImplication(kitten, cat);
        addTagImplication(cat, animal);
        addTagToFile(f.id, kitten);
        expect(tagsOf(f.id)).toEqual({ kitten: "own", cat: "inherited", animal: "inherited" });
        removeTagImplication(cat, animal);
        expect(tagsOf(f.id)).toEqual({ kitten: "own", cat: "inherited" });
    });

    it("a cycle of links is refused", () => {
        newLibrary();
        const [a, b] = [tag("a"), tag("b")];
        expect(addTagImplication(a, b).ok).toBe(true);
        expect(addTagImplication(b, a).ok).toBe(false);
    });

    it("a folder's tag implies through links too", () => {
        newLibrary();
        const f = addFile("cats/a.jpg");
        const [kitten, cat] = [tag("kitten"), tag("cat")];
        addTagImplication(kitten, cat);
        addTagToFile(f.id, cat);
        addTagToFolder(folderId("cats"), kitten);
        expect(tagsOf(f.id)).toEqual({ kitten: "inherited", cat: "inherited" });
        expect(ownRows(f.id)).toEqual([]);
    });
});

describe("noes follow the rule", () => {
    it("taking a tag off a file is a no", () => {
        newLibrary();
        const f = addFile("a.jpg");
        const cat = tag("cat");
        addTagToFile(f.id, cat);
        removeTagFromFile(f.id, cat);
        expect(tagsOf(f.id)).toEqual({});
        expect(noesOf(f.id)).toEqual(["cat"]);
    });

    it("tagging a file clears its own no on that tag and what it implies", () => {
        newLibrary();
        const f = addFile("a.jpg");
        const [kitten, cat] = [tag("kitten"), tag("cat")];
        addTagImplication(kitten, cat);
        setPassNo(f.id, cat);
        expect(noesOf(f.id)).toContain("cat");
        addTagToFile(f.id, kitten);
        expect(noesOf(f.id)).toEqual([]);
    });

    it("a no for cat is a no for kitten (implied)", () => {
        newLibrary();
        const f = addFile("a.jpg");
        const [kitten, cat] = [tag("kitten"), tag("cat")];
        addTagImplication(kitten, cat);
        setPassNo(f.id, cat);
        expect(noesOf(f.id).sort()).toEqual(["cat", "kitten"]);
    });

    it("a folder no clears the files' own no and blocks the tag", () => {
        newLibrary();
        const f = addFile("dogs/a.jpg");
        const cat = tag("cat");
        setPassNo(f.id, cat);
        expect(addFolderNo(folderId("dogs"), cat)).toEqual({ ok: true });
        const own = getDb()
            .prepare(`SELECT rejected, passed FROM tag_checks WHERE file_id = ? AND tag_id = ?`)
            .get(f.id, cat) as { rejected: number; passed: number } | undefined;
        expect(own?.passed ?? 0).toBe(0);
        expect(noesOf(f.id)).toEqual(["cat"]);
        addTagToFile(f.id, cat);
        expect(tagsOf(f.id)).toEqual({});
    });

    it("a folder can't say both 'has X' and 'not X'", () => {
        newLibrary();
        addFile("cats/a.jpg");
        const [kitten, cat] = [tag("kitten"), tag("cat")];
        addTagImplication(kitten, cat);
        const cats = folderId("cats");
        expect(addTagToFolder(cats, kitten).ok).toBe(true);
        expect(addFolderNo(cats, cat).ok).toBe(false);
    });
});
