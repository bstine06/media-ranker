import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { DATA_DIR, FALLBACK_DIR, MARKER, prepareDataDir } from "../src/main/dataDir";

// The app's own data folder: "Sift Media", moved over from an old name the
// first time, and never a folder that isn't ours.

const made: string[] = [];
afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
function appData(): string {
    const d = mkdtempSync(join(tmpdir(), "sift-appdata-"));
    made.push(d);
    return d;
}
/** An old folder of ours: a config.json with a library, and a model. */
function oldFolder(base: string, name: string, when = Date.now() / 1000): string {
    const dir = join(base, name);
    mkdirSync(join(dir, "models"), { recursive: true });
    writeFileSync(join(dir, "config.json"), JSON.stringify({ rootPath: `/lib/${name}` }));
    writeFileSync(join(dir, "models", "model.bin"), "weights");
    utimesSync(join(dir, "config.json"), when, when);
    return dir;
}

describe("data folder", () => {
    it("nothing yet: a new Sift Media folder with the marker", () => {
        const base = appData();
        const { dir, movedFrom } = prepareDataDir(base);
        expect(dir).toBe(join(base, DATA_DIR));
        expect(movedFrom).toBeNull();
        expect(existsSync(join(dir, MARKER))).toBe(true);
    });

    it("an old folder moves over whole, model and all", () => {
        const base = appData();
        const old = oldFolder(base, "media-ranker");
        const { dir, movedFrom } = prepareDataDir(base);
        expect(movedFrom).toBe(old);
        expect(existsSync(old)).toBe(false);
        expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf-8")).rootPath).toBe("/lib/media-ranker");
        expect(readFileSync(join(dir, "models", "model.bin"), "utf-8")).toBe("weights");
        expect(existsSync(join(dir, MARKER))).toBe(true);
    });

    it("several old folders: the one used last moves, the others stay", () => {
        const base = appData();
        const older = oldFolder(base, "media-ranker", 1_000_000);
        const newer = oldFolder(base, "Unfuck", 2_000_000);
        const { dir } = prepareDataDir(base);
        expect(JSON.parse(readFileSync(join(dir, "config.json"), "utf-8")).rootPath).toBe("/lib/Unfuck");
        expect(existsSync(newer)).toBe(false);
        expect(existsSync(older)).toBe(true);
    });

    it("an old name that isn't ours (no config of ours) is left alone", () => {
        const base = appData();
        const other = join(base, "Media Ranker");
        mkdirSync(other);
        writeFileSync(join(other, "config.json"), JSON.stringify({ theme: "dark" }));
        const { dir, movedFrom } = prepareDataDir(base);
        expect(movedFrom).toBeNull();
        expect(existsSync(join(other, "config.json"))).toBe(true);
        expect(existsSync(join(dir, "config.json"))).toBe(false);
    });

    it("already set up: used as is, nothing moves", () => {
        const base = appData();
        prepareDataDir(base);
        const old = oldFolder(base, "media-ranker");
        const { dir, movedFrom } = prepareDataDir(base);
        expect(dir).toBe(join(base, DATA_DIR));
        expect(movedFrom).toBeNull();
        expect(existsSync(old)).toBe(true);
    });

    it("another app's Sift Media: never touched; the fallback folder instead", () => {
        const base = appData();
        const theirs = join(base, DATA_DIR);
        mkdirSync(theirs);
        writeFileSync(join(theirs, "config.json"), "{}");
        const { dir } = prepareDataDir(base);
        expect(dir).toBe(join(base, FALLBACK_DIR));
        expect(existsSync(join(theirs, MARKER))).toBe(false);
        expect(readFileSync(join(theirs, "config.json"), "utf-8")).toBe("{}");
    });
});
