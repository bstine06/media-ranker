import { beforeEach, describe, expect, it } from "vitest";
import { getDb, addTagToFile, addTagToFolder, removeTagFromFile } from "../src/main/db";
import { initUndo, record, undo, redo, historyList } from "../src/main/undo";
import { heartFile } from "../src/main/hearts";
import { recordPick } from "../src/main/elo";
import { newLibrary, addFile, tag, folderId, rows } from "./helpers";

// ⌘Z: every recorded action puts the database back exactly, and redo
// puts it forward again.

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

/** Every table an action here can touch. */
const state = () => ({
    files: rows("files"),
    file_tags: rows("file_tags"),
    folder_tags: rows("folder_tags"),
    tag_checks: rows("tag_checks"),
    comparisons: rows("comparisons"),
    hearts: rows("hearts"),
});

/** Records `fn` as one step; checks undo restores the state before and
 *  redo the state after. */
async function roundTrip(label: string, fn: () => unknown) {
    const before = state();
    record(label, fn);
    const after = state();
    expect(after).not.toEqual(before);
    expect(historyList().at(-1)?.label).toBe(label);
    const u = await undo();
    expect(u?.error).toBeUndefined();
    expect(state()).toEqual(before);
    const r = await redo();
    expect(r?.error).toBeUndefined();
    expect(state()).toEqual(after);
}

describe("undo", () => {
    it("a tag put on a file", async () => {
        const f = addFile("a.jpg");
        const cat = tag("cat");
        await roundTrip("Tagged", () => addTagToFile(f.id, cat));
    });

    it("a tag taken off (which records a no)", async () => {
        const f = addFile("a.jpg");
        const cat = tag("cat");
        addTagToFile(f.id, cat);
        await roundTrip("Untagged", () => removeTagFromFile(f.id, cat));
    });

    it("a folder tag that dropped files' own copies brings them back", async () => {
        const a = addFile("cats/a.jpg");
        const b = addFile("cats/b.jpg");
        const cat = tag("cat");
        addTagToFile(a.id, cat);
        addTagToFile(b.id, cat);
        await roundTrip("Folder tag", () => addTagToFolder(folderId("cats"), cat));
        expect(rows("file_tags")).toHaveLength(0); // redone: inherited again
        await undo();
        expect(rows("file_tags")).toHaveLength(2);
    });

    it("a heart", async () => {
        const f = addFile("a.jpg");
        await roundTrip("Hearted a.jpg", () => heartFile(f.id));
    });

    it("a Compare pick (scores, counts and the pick itself)", async () => {
        const a = addFile("a.jpg");
        const b = addFile("b.jpg");
        const c = addFile("c.jpg");
        await roundTrip("Picked", () => recordPick([a.id, b.id, c.id], ""));
    });

    it("steps undo one at a time, newest first", async () => {
        const f = addFile("a.jpg");
        const [cat, dog] = [tag("cat"), tag("dog")];
        const s0 = state();
        record("cat", () => addTagToFile(f.id, cat));
        const s1 = state();
        record("dog", () => addTagToFile(f.id, dog));
        await undo();
        expect(state()).toEqual(s1);
        await undo();
        expect(state()).toEqual(s0);
        expect(await undo()).toBeNull();
    });

    it("a new step drops what was undone", async () => {
        const f = addFile("a.jpg");
        const [cat, dog] = [tag("cat"), tag("dog")];
        record("cat", () => addTagToFile(f.id, cat));
        await undo();
        record("dog", () => addTagToFile(f.id, dog));
        expect(await redo()).toBeNull();
        expect(historyList().map((h) => h.label)).toEqual(["dog"]);
    });

    it("an action that changes nothing isn't a step", () => {
        const f = addFile("a.jpg");
        const cat = tag("cat");
        addTagToFile(f.id, cat);
        record("again", () => addTagToFile(f.id, cat));
        expect(historyList()).toEqual([]);
    });
});
