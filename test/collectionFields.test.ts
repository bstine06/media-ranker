import { beforeEach, describe, expect, it } from "vitest";
import {
    allValues,
    changeField,
    createField,
    createSite,
    deleteField,
    fieldChangePreview,
    fieldFolderIds,
    fieldUsage,
    getDb,
    listFields,
    renameField,
    reorderFields,
    setCollectionValues,
} from "../src/main/db";
import { filterSql } from "../src/main/tagFilter";
import { initUndo, record, undo } from "../src/main/undo";
import { getCollectionFacts } from "../src/main/collectionFacts";
import { addFile, folderId, newLibrary, rows } from "./helpers";

// Collection fields: one per name in any case, values in order, typed
// values cleaned, type changes keeping what converts, the top bar's
// pieces, and undo.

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

const make = (name: string, type: "date" | "link" | "text", multi = false) => {
    const r = createField({ name, type, multi, everywhere: false });
    if (!r.ok) throw new Error(r.error);
    return r.field;
};

describe("fields", () => {
    it("one per name, whatever the case", () => {
        make("Source", "link");
        const r = createField({ name: "source", type: "text", multi: false, everywhere: false });
        expect(r.ok).toBe(false);
    });
    it("rename refuses a clash but allows a case change", () => {
        const a = make("Source", "link");
        make("Place", "text");
        expect(renameField(a.id, "PLACE").ok).toBe(false);
        expect(renameField(a.id, "SOURCE").ok).toBe(true);
    });
    it("new fields go last; reorder sets the one order", () => {
        const a = make("A", "text");
        const b = make("B", "text");
        expect(listFields().map((f) => f.name)).toEqual(["A", "B"]);
        reorderFields([b.id, a.id]);
        expect(listFields().map((f) => f.name)).toEqual(["B", "A"]);
    });
});

describe("values", () => {
    it("several values keep their order", () => {
        addFile("cats/a.jpg");
        const f = make("Places", "text", true);
        setCollectionValues("cats", f.id, ["Tokyo", "Osaka", "Kyoto"]);
        expect(allValues()).toEqual([{ path: "cats", fieldId: f.id, values: ["Tokyo", "Osaka", "Kyoto"] }]);
        setCollectionValues("cats", f.id, ["Kyoto", "Tokyo"]);
        expect(allValues()[0].values).toEqual(["Kyoto", "Tokyo"]);
    });
    it("a one-value field refuses two", () => {
        const f = make("Place", "text");
        expect(setCollectionValues("cats", f.id, ["a", "b"]).ok).toBe(false);
    });
    it("dates and links are cleaned; bad ones refused", () => {
        const d = make("Broke ground", "date");
        const l = make("Site", "link");
        expect(setCollectionValues("cats", d.id, ["March 14 2016"])).toEqual({ ok: true, values: ["2016-03-14"] });
        expect(setCollectionValues("cats", d.id, ["someday"]).ok).toBe(false);
        expect(setCollectionValues("cats", l.id, ["instagram.com/x"])).toEqual({
            ok: true,
            values: ["https://instagram.com/x"],
        });
        expect(setCollectionValues("cats", l.id, ["no link here"]).ok).toBe(false);
    });
    it("only collections, not subfolders or Unsorted", () => {
        const f = make("Place", "text");
        expect(setCollectionValues("cats/kittens", f.id, ["x"]).ok).toBe(false);
        expect(setCollectionValues("", f.id, ["x"]).ok).toBe(false);
    });
    it("a collection with values isn't swept up as an empty folder row", () => {
        const f = make("Place", "text");
        setCollectionValues("cats", f.id, ["x"]);
        expect(rows("collection_values")).toHaveLength(1);
    });
});

describe("changing a field", () => {
    it("keeps what converts, lists what doesn't", () => {
        const f = make("When", "text");
        setCollectionValues("a", f.id, ["Mar 2016"]);
        setCollectionValues("b", f.id, ["whenever"]);
        expect(fieldChangePreview(f.id, "date", false).dropped).toEqual([{ collection: "b", value: "whenever" }]);
        changeField(f.id, "date", false);
        expect(allValues()).toEqual([{ path: "a", fieldId: f.id, values: ["2016-03"] }]);
    });
    it("several values to one keeps the first", () => {
        const f = make("Places", "text", true);
        setCollectionValues("a", f.id, ["x", "y"]);
        expect(fieldChangePreview(f.id, "text", false).dropped).toEqual([{ collection: "a", value: "y" }]);
        changeField(f.id, "text", false);
        expect(allValues()[0].values).toEqual(["x"]);
    });
    it("delete drops its values; undo brings field and values back", async () => {
        const f = make("Place", "text");
        setCollectionValues("a", f.id, ["x"]);
        setCollectionValues("b", f.id, ["y"]);
        expect(fieldUsage(f.id)).toBe(2);
        const before = { fields: rows("collection_fields"), values: rows("collection_values") };
        record("delete", () => deleteField(f.id));
        expect(rows("collection_fields")).toHaveLength(0);
        expect(rows("collection_values")).toHaveLength(0);
        await undo();
        expect({ fields: rows("collection_fields"), values: rows("collection_values") }).toEqual(before);
    });
});

describe("the top bar's field pieces", () => {
    it("by word, exact value, site and date range", () => {
        addFile("a/1.jpg");
        addFile("b/1.jpg");
        const place = make("Place", "text");
        const src = make("Source", "link", true);
        const built = make("Built", "date");
        setCollectionValues("a", place.id, ["Tokyo at night"]);
        setCollectionValues("b", place.id, ["Osaka"]);
        setCollectionValues("a", src.id, ["https://example.com/x", "https://www.instagram.com/someone/?lang=en"]);
        setCollectionValues("a", built.id, ["2016"]);
        setCollectionValues("b", built.id, ["2019-05"]);
        const site = createSite({ name: "Instagram", pattern: "instagram.com/{handle}", display: "@{handle}", icon: null });
        if (!site.ok) throw new Error(site.error);
        const a = folderId("a");
        const b = folderId("b");
        expect(fieldFolderIds({ kind: "field", field: place.id, by: "word", text: "night" })).toEqual([a]);
        expect(fieldFolderIds({ kind: "field", field: place.id, by: "value", text: "Osaka" })).toEqual([b]);
        expect(fieldFolderIds({ kind: "field", field: src.id, by: "site", site: site.site.id })).toEqual([a]);
        expect(fieldFolderIds({ kind: "field", field: built.id, by: "date", min: "2015", max: "2018" })).toEqual([a]);
        expect(fieldFolderIds({ kind: "field", field: built.id, by: "date", min: "2019", max: null })).toEqual([b]);
    });
    it("narrows files to those collections", () => {
        const one = addFile("a/1.jpg");
        addFile("b/1.jpg");
        const place = make("Place", "text");
        setCollectionValues("a", place.id, ["Tokyo"]);
        const where = filterSql({ kind: "field", field: place.id, by: "word", text: "tokyo" })!;
        const ids = getDb()
            .prepare(`SELECT f.id FROM files f WHERE ${where.sql}`)
            .all(...where.params) as { id: number }[];
        expect(ids.map((r) => r.id)).toEqual([one.id]);
    });
});

describe("facts", () => {
    it("counts files by kind, Unsorted included", () => {
        addFile("a/1.jpg");
        addFile("a/2.mp4", "video");
        addFile("loose.gif", "gif");
        const facts = getCollectionFacts();
        const a = facts.find((f) => f.path === "a")!;
        expect([a.files, a.photos, a.videos, a.gifs, a.unseen]).toEqual([2, 1, 1, 0, 2]);
        const unsorted = facts.find((f) => f.path === null)!;
        expect(unsorted.gifs).toBe(1);
    });
});
