import { beforeEach, describe, expect, it } from "vitest";
import { getDb, getAllActiveFiles, getFilesByFolder, scopeSql } from "../src/main/db";
import {
    expectHeld,
    getHeldFiles,
    getHeldFolders,
    holdIfAsked,
    releaseHeldIn,
    setFolderHoldNew,
    unexpectHeld,
} from "../src/main/held";
import { addFile, fileRow, newLibrary } from "./helpers";

// Cull first: files arriving from outside are held when the drop or their
// folder asks; held files are only in their folder's listing and its cull.

beforeEach(() => {
    newLibrary();
});

const scoped = (prefixes: string[] | null) => {
    const s = scopeSql(prefixes, null);
    return (getDb().prepare(`SELECT f.id FROM files f WHERE ${s.sql}`).all(...s.params) as { id: number }[]).map(
        (r) => r.id,
    );
};

describe("holding", () => {
    it("an expected drop holds the files that land there (a folder dropped whole too)", () => {
        expectHeld("beach/new.jpg");
        expectHeld("beach/trip");
        const a = addFile("beach/new.jpg");
        const b = addFile("beach/trip/one.jpg");
        const c = addFile("beach/other.jpg");
        for (const f of [a, b, c]) holdIfAsked(f);
        expect([a, b, c].map((f) => fileRow(f.id).held)).toEqual([1, 1, 0]);
    });
    it("a drop that didn't land is forgotten", () => {
        expectHeld("beach/x.jpg");
        unexpectHeld("beach/x.jpg");
        const x = addFile("beach/x.jpg");
        holdIfAsked(x);
        expect(fileRow(x.id).held).toBe(0);
    });
    it("a folder that culls new files first holds every arrival", () => {
        addFile("forest/old.jpg");
        setFolderHoldNew("forest", true);
        const f = addFile("forest/new.jpg");
        holdIfAsked(f);
        expect(fileRow(f.id).held).toBe(1);
    });
});

describe("held files elsewhere", () => {
    it("only in their folder's listing; out of scopes and all files; release brings them in", () => {
        const keep = addFile("beach/keep.jpg");
        const h = addFile("beach/held.jpg");
        getDb().prepare(`UPDATE files SET held = 1 WHERE id = ?`).run(h.id);
        expect(getFilesByFolder("beach").map((f) => f.id).sort()).toEqual([keep.id, h.id].sort());
        expect(getAllActiveFiles().map((f) => f.id)).toEqual([keep.id]);
        expect(scoped(["beach"])).toEqual([keep.id]);
        expect(getHeldFiles("beach").map((f) => f.id)).toEqual([h.id]);
        expect(getHeldFolders()).toEqual([{ folder: "beach", count: 1 }]);
        expect(releaseHeldIn("beach")).toBe(1);
        expect(scoped(["beach"]).sort()).toEqual([keep.id, h.id].sort());
        expect(getHeldFolders()).toEqual([]);
    });
    it("Unsorted's held files", () => {
        const u = addFile("loose.jpg");
        getDb().prepare(`UPDATE files SET held = 1 WHERE id = ?`).run(u.id);
        expect(getHeldFiles("").map((f) => f.id)).toEqual([u.id]);
        expect(getHeldFolders()).toEqual([{ folder: "", count: 1 }]);
    });
});
