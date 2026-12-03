import { beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "fs";
import path from "path";
import { getDb } from "../src/main/db";
import { initUndo, redo, undo } from "../src/main/undo";
import { flattenCollection, keepSubfolders, subfolderReports } from "../src/main/flatten";
import { newLibrary, addFile, fileRow } from "./helpers";

// Flattening a collection: files in its subfolders move up, subfolder names
// become the tags asked for, sidecars follow, emptied subfolders go; one
// undo puts it all back.

let root = "";
beforeEach(() => {
    root = newLibrary();
    initUndo(getDb(), {
        rootPath: () => root,
        ignoredPaths: new Set(),
        fileById: () => undefined,
        settle: async () => {},
        hashFile: async () => "",
        filesUnder: () => [],
        ensureThumbnail: async () => {},
        fileGone: () => {},
    });
});

/** A media file on disk and in the library. */
function media(rel: string) {
    touch(rel);
    return addFile(rel);
}
function touch(rel: string) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), "");
}
const ls = (rel: string) =>
    readdirSync(path.join(root, rel))
        .filter((n) => n !== ".DS_Store")
        .sort();
const host = { ignore: () => {}, renamed: () => {} };
const tagsOf = (id: number) =>
    (
        getDb()
            .prepare(`SELECT t.name FROM file_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.file_id = ? ORDER BY t.name`)
            .all(id) as { name: string }[]
    ).map((r) => r.name);

describe("subfolder reports", () => {
    it("names grouped across depths, vague ones flagged, clashes counted", async () => {
        media("cats/top.jpg");
        media("cats/Kittens/a.jpg");
        media("cats/Kittens/Sleeping/b.jpg");
        media("cats/New Folder/top.jpg"); // clashes with cats/top.jpg
        media("cats/2019/kittens/c.jpg");
        media("dogs/d.jpg");
        const [r] = await subfolderReports(root);
        expect(r.folder).toBe("cats");
        expect(r.files).toBe(4);
        expect(r.renames).toBe(1);
        expect(r.names.map((n) => [n.key, n.files, n.vague])).toEqual([
            ["kittens", 3, false],
            ["2019", 1, true],
            ["new folder", 1, true],
            ["sleeping", 1, false],
        ]);
        expect(r.kept).toBe(false);
        expect((await subfolderReports(root)).map((x) => x.folder)).toEqual(["cats"]); // dogs is flat
    });

    it("keeping a collection's subfolders is remembered", async () => {
        media("cats/kittens/a.jpg");
        keepSubfolders("cats", true);
        expect((await subfolderReports(root))[0].kept).toBe(true);
        keepSubfolders("cats", false);
        expect((await subfolderReports(root))[0].kept).toBe(false);
    });
});

describe("flattening", () => {
    it("moves files up, tags them, takes sidecars, removes emptied folders; undo and redo", async () => {
        const top = media("cats/top.jpg");
        const a = media("cats/kittens/a.jpg");
        const b = media("cats/kittens/sleeping/b.jpg");
        const c = media("cats/misc/top.jpg");
        touch("cats/kittens/a.xmp");
        touch("cats/notes/readme.txt"); // not media: its folder stays
        const res = await flattenCollection(root, "cats", { kittens: "kittens", sleeping: "asleep", misc: null }, host);
        expect(res).toEqual({ moved: 3, renamed: 1, tagged: 3, errors: [] });
        expect(ls("cats")).toEqual(["a.jpg", "a.xmp", "b.jpg", "notes", "top (2).jpg", "top.jpg"]);
        expect(fileRow(a.id).path).toBe("cats/a.jpg");
        expect(fileRow(c.id).path).toBe("cats/top (2).jpg");
        expect(fileRow(c.id).filename).toBe("top (2).jpg");
        expect(fileRow(top.id).path).toBe("cats/top.jpg");
        expect(tagsOf(a.id)).toEqual(["kittens"]);
        expect(tagsOf(b.id)).toEqual(["asleep", "kittens"]);
        expect(tagsOf(c.id)).toEqual([]);
        expect(existsSync(path.join(root, "cats/kittens"))).toBe(false);
        expect(existsSync(path.join(root, "cats/misc"))).toBe(false);
        expect((await subfolderReports(root))).toEqual([]);

        expect((await undo())?.error).toBeUndefined();
        expect(ls("cats")).toEqual(["kittens", "misc", "notes", "top.jpg"]);
        expect(ls("cats/kittens")).toEqual(["a.jpg", "a.xmp", "sleeping"]);
        expect(ls("cats/kittens/sleeping")).toEqual(["b.jpg"]);
        expect(ls("cats/misc")).toEqual(["top.jpg"]);
        expect(fileRow(b.id).path).toBe("cats/kittens/sleeping/b.jpg");
        expect(tagsOf(a.id)).toEqual([]);
        expect(tagsOf(b.id)).toEqual([]);

        expect((await redo())?.error).toBeUndefined();
        expect(ls("cats")).toEqual(["a.jpg", "a.xmp", "b.jpg", "notes", "top (2).jpg", "top.jpg"]);
        expect(tagsOf(b.id)).toEqual(["asleep", "kittens"]);
    });

    it("a subfolder name matched to an existing tag uses it", async () => {
        const a = media("cats/Kitties/a.jpg");
        getDb().prepare(`INSERT INTO tags (name) VALUES ('kittens')`).run();
        await flattenCollection(root, "cats", { kitties: "kittens" }, host);
        expect(tagsOf(a.id)).toEqual(["kittens"]);
        expect((getDb().prepare(`SELECT COUNT(*) AS n FROM tags`).get() as { n: number }).n).toBe(1);
    });

    it("flattening forgets a kept collection's choice (asked again later)", async () => {
        media("cats/kittens/a.jpg");
        keepSubfolders("cats", true);
        await flattenCollection(root, "cats", {}, host);
        media("cats/new/b.jpg");
        expect((await subfolderReports(root))[0].kept).toBe(false);
    });

    it("only that collection", async () => {
        media("cats/kittens/a.jpg");
        const d = media("dogs/pups/d.jpg");
        await flattenCollection(root, "cats", {}, host);
        expect(fileRow(d.id).path).toBe("dogs/pups/d.jpg");
    });
});
