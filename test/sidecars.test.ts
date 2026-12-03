import { beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "fs";
import fs from "fs/promises";
import path from "path";
import { getDb } from "../src/main/db";
import { beginStep, holdingPath, initUndo, redo, undo } from "../src/main/undo";
import { findSidecars, moveSidecars, sidecarDest } from "../src/main/sidecars";
import { newLibrary } from "./helpers";

// Sidecars (.xmp, .aae, .json, …) go wherever their file goes, and come
// back with it on undo.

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

/** Empty files at these library paths. */
function touch(...rels: string[]): void {
    for (const rel of rels) {
        mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        writeFileSync(path.join(root, rel), "");
    }
}
const abs = (rel: string) => path.join(root, rel);
const names = (dir: string) => readdirSync(abs(dir)).filter((n) => n !== ".DS_Store").sort();
const found = async (rel: string, leaving?: string[]) =>
    (await findSidecars(abs(rel), new Set(leaving?.map(abs)))).map((c) => path.basename(c.path)).sort();

describe("finding sidecars", () => {
    it("named after the whole file or without its extension, any case", async () => {
        touch("a/IMG_1.jpg", "a/IMG_1.jpg.json", "a/IMG_1.XMP", "a/img_1.aae", "a/IMG_1.srt", "a/IMG_1.thm");
        expect(await found("a/IMG_1.jpg")).toEqual(["IMG_1.XMP", "IMG_1.jpg.json", "IMG_1.srt", "IMG_1.thm", "img_1.aae"]);
    });

    it("not other files, other photos' sidecars or unknown kinds", async () => {
        touch("a/IMG_1.jpg", "a/IMG_2.xmp", "a/IMG_1 copy.xmp", "a/IMG_1.txt", "a/IMG_1.psd", "a/notes.json");
        expect(await found("a/IMG_1.jpg")).toEqual([]);
    });

    it("a Live Photo's shared sidecar stays while its other half stays", async () => {
        touch("a/IMG_1.jpg", "a/IMG_1.mov", "a/IMG_1.aae", "a/IMG_1.jpg.json");
        expect(await found("a/IMG_1.jpg")).toEqual(["IMG_1.jpg.json"]);
    });

    it("…and goes when both halves go together", async () => {
        touch("a/IMG_1.jpg", "a/IMG_1.mov", "a/IMG_1.aae");
        expect(await found("a/IMG_1.jpg", ["a/IMG_1.jpg", "a/IMG_1.mov"])).toEqual(["IMG_1.aae"]);
    });
});

describe("where they go", () => {
    it("renamed along with their file", () => {
        const to = abs("b/IMG_1 (2).jpg");
        expect(path.basename(sidecarDest({ path: abs("a/IMG_1.jpg.json"), full: true }, to))).toBe("IMG_1 (2).jpg.json");
        expect(path.basename(sidecarDest({ path: abs("a/IMG_1.XMP"), full: false }, to))).toBe("IMG_1 (2).XMP");
        expect(path.dirname(sidecarDest({ path: abs("a/IMG_1.XMP"), full: false }, to))).toBe(abs("b"));
    });
});

describe("moving and undo", () => {
    /** Moves a file and its sidecars as the app does, as one step. */
    async function move(fromRel: string, toRel: string) {
        const step = beginStep("Moved");
        const cars = await findSidecars(abs(fromRel));
        await fs.rename(abs(fromRel), abs(toRel));
        step.disk({ kind: "move", from: abs(fromRel), to: abs(toRel) });
        await moveSidecars(cars, (c) => sidecarDest(c, abs(toRel)), step);
        step.commit();
    }

    it("a move takes them along; undo brings them back; redo again", async () => {
        touch("a/IMG_1.jpg", "a/IMG_1.xmp", "a/IMG_1.jpg.json", "a/other.jpg");
        mkdirSync(abs("b"));
        await move("a/IMG_1.jpg", "b/IMG_1.jpg");
        expect(names("a")).toEqual(["other.jpg"]);
        expect(names("b")).toEqual(["IMG_1.jpg", "IMG_1.jpg.json", "IMG_1.xmp"]);
        expect((await undo())?.error).toBeUndefined();
        expect(names("a")).toEqual(["IMG_1.jpg", "IMG_1.jpg.json", "IMG_1.xmp", "other.jpg"]);
        expect(names("b")).toEqual([]);
        expect((await redo())?.error).toBeUndefined();
        expect(names("b")).toEqual(["IMG_1.jpg", "IMG_1.jpg.json", "IMG_1.xmp"]);
    });

    it("never over a file already there (it stays behind)", async () => {
        touch("a/IMG_1.jpg", "a/IMG_1.xmp", "b/IMG_1.xmp");
        await move("a/IMG_1.jpg", "b/IMG_1.jpg");
        expect(names("a")).toEqual(["IMG_1.xmp"]);
    });

    it("a delete holds them with the file; undo puts them back", async () => {
        touch("a/IMG_1.jpg", "a/IMG_1.aae");
        const step = beginStep("Deleted");
        const cars = await findSidecars(abs("a/IMG_1.jpg"));
        const held = await holdingPath("IMG_1.jpg");
        await fs.rename(abs("a/IMG_1.jpg"), held);
        step.disk({ kind: "move", from: abs("a/IMG_1.jpg"), to: held });
        await moveSidecars(cars, (c) => holdingPath(path.basename(c.path)), step);
        step.commit();
        expect(names("a")).toEqual([]);
        expect((await undo())?.error).toBeUndefined();
        expect(names("a")).toEqual(["IMG_1.aae", "IMG_1.jpg"]);
        expect(existsSync(held)).toBe(false);
    });
});
