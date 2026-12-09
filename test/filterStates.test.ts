import { describe, expect, it } from "vitest";
import { addFolderNo, addTagToFile, getDb, getFileIdsByFilter, removeTagFromFile } from "../src/main/db";
import { addFile, folderId, newLibrary, tag } from "./helpers";

// A tag item's states: tagged, marked no (own, folder's or a pass), or
// unanswered (neither); WITHOUT inverts each. A files item is exactly those
// files (a text search's matches).

const ids = (tree: unknown) => getFileIdsByFilter(tree as never).sort((a, b) => a - b);

describe("tag states in the filter", () => {
    it("has / marked no / unanswered split the files, and WITHOUT inverts", () => {
        newLibrary();
        const forest = tag("forest");
        const [tagged, takenOff, passed, inFolder, open] = [
            addFile("a.jpg"),
            addFile("b.jpg"),
            addFile("c.jpg"),
            addFile("Trees/d.jpg"),
            addFile("e.jpg"),
        ];
        addTagToFile(tagged.id, forest);
        addTagToFile(takenOff.id, forest);
        removeTagFromFile(takenOff.id, forest); // a no of its own
        getDb().prepare(`INSERT INTO tag_checks (file_id, tag_id, passed) VALUES (?, ?, 1)`).run(passed.id, forest);
        addFolderNo(folderId("Trees"), forest);

        expect(ids({ kind: "tag", id: forest })).toEqual([tagged.id]);
        expect(ids({ kind: "tag", id: forest, state: "no" })).toEqual([takenOff.id, passed.id, inFolder.id]);
        expect(ids({ kind: "tag", id: forest, state: "unanswered" })).toEqual([open.id]);
        expect(ids({ kind: "tag", id: forest, without: true })).toEqual([takenOff.id, passed.id, inFolder.id, open.id]);
        expect(ids({ kind: "tag", id: forest, state: "no", without: true })).toEqual([tagged.id, open.id]);
    });

    it("a tag the file has wins over a no", () => {
        newLibrary();
        const forest = tag("forest");
        const f = addFile("a.jpg");
        getDb().prepare(`INSERT INTO tag_checks (file_id, tag_id, rejected) VALUES (?, ?, 1)`).run(f.id, forest);
        getDb().prepare(`INSERT INTO file_tags (file_id, tag_id) VALUES (?, ?)`).run(f.id, forest);
        expect(ids({ kind: "tag", id: forest, state: "no" })).toEqual([]);
        expect(ids({ kind: "tag", id: forest })).toEqual([f.id]);
    });
});

describe("files item", () => {
    it("exactly those files, ANDed with the rest", () => {
        newLibrary();
        const cat = tag("cat");
        const [a, b, c] = [addFile("a.jpg"), addFile("b.jpg"), addFile("c.jpg")];
        addTagToFile(a.id, cat);
        addTagToFile(b.id, cat);
        expect(ids({ kind: "files", ids: [b.id, c.id], label: "sunset" })).toEqual([b.id, c.id]);
        expect(
            ids({ kind: "group", op: "and", items: [{ kind: "tag", id: cat }, { kind: "files", ids: [b.id, c.id], label: "sunset" }] }),
        ).toEqual([b.id]);
        expect(ids({ kind: "files", ids: [], label: "nothing" })).toEqual([]);
    });
});

describe("checking a filter from the renderer", () => {
    it("keeps a tag's state and a files item; refuses bad ones", async () => {
        const { validateFilter } = await import("../src/main/tagFilter");
        expect(validateFilter({ kind: "tag", id: 1, state: "no", extra: 1 })).toEqual({ kind: "tag", id: 1, state: "no" });
        expect(validateFilter({ kind: "files", ids: [1, 2], label: "x" })).toEqual({ kind: "files", ids: [1, 2], label: "x" });
        expect(() => validateFilter({ kind: "tag", id: 1, state: "maybe" })).toThrow();
        expect(() => validateFilter({ kind: "files", ids: [1.5], label: "x" })).toThrow();
    });
});
