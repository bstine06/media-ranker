import { describe, expect, it } from "vitest";
import { execFileSync } from "child_process";
import path from "path";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import Database from "better-sqlite3";
import { app, handlers } from "./electron-stub";
import { addFile, newLibrary } from "./helpers";
import { closeDb, getDb, initDb } from "../src/main/db";
import { library } from "../src/main/ipc/context";
import { ffmpegBin } from "../src/main/imageConvert";
import { parseLoudness } from "../src/main/loudness";
import { getMeasurerStatus, initMeasurers } from "../src/main/measurers";
import { countFilter } from "../src/main/filters";
import { dbPath } from "../src/main/libraryDir";

// Each video's loudness: the built-in Loudness measurer, on the same pipe as
// the user's (measured while switched on, kept by content hash, searchable);
// no sound: null.

const SUMMARY = `[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -23.4 LUFS
    Threshold: -33.6 LUFS

  Loudness range:
    LRA:         0.0 LU`;

describe("reading ffmpeg's summary", () => {
    it("the integrated loudness", () => {
        expect(parseLoudness(SUMMARY)).toBe(-23.4);
    });
    it("silence (-inf) or no summary: null", () => {
        expect(parseLoudness(SUMMARY.replace("-23.4", "-inf"))).toBeNull();
        expect(parseLoudness("Output file does not contain any stream")).toBeNull();
    });
});

const until = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
};

describe("the built-in Loudness measurer", () => {
    it("measures videos only while on: a quieter tone measures lower, no sound is null; searchable", async () => {
        // No measurers of the user's (an empty data folder).
        const data = mkdtempSync(path.join(tmpdir(), "sift-data-"));
        (app as { getPath: (n: string) => string }).getPath = () => data;
        const root = newLibrary();
        library.rootPath = root;
        const make = (name: string, args: string[]) =>
            execFileSync(ffmpegBin(), ["-v", "error", ...args, "-y", path.join(root, name)]);
        make("loud.mp4", ["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "aac"]);
        make("quiet.mp4", ["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-af", "volume=-20dB", "-c:a", "aac"]);
        make("silent.mp4", ["-f", "lavfi", "-i", "color=c=black:s=64x64:d=1"]);
        const loud = addFile("loud.mp4", "video");
        const quiet = addFile("quiet.mp4", "video");
        const silent = addFile("silent.mp4", "video");
        addFile("photo.jpg");

        initMeasurers();
        await handlers.get("measurers:set-on")!({}, []);
        const status = () => getMeasurerStatus().measurers.find((m) => m.id === "loudness")!;
        expect(status()).toMatchObject({ builtin: true, on: false, total: 3, done: 0 });

        await handlers.get("measurers:set-on")!({}, ["loudness"]);
        await until(() => status().done === 3);
        const all = (await handlers.get("measurers:values")!({}, "loudness")) as Record<string, number | null>;
        expect(all[loud.content_hash]).toBeGreaterThan(-25);
        expect(all[quiet.content_hash]).toBeCloseTo(all[loud.content_hash]! - 20, 0);
        expect(all[silent.content_hash]).toBeNull();
        expect(Object.keys(all)).toHaveLength(3);
        expect(status().error).toBeNull();

        // Searchable like any measurer: the loud one only.
        const loudOnly = { kind: "measure" as const, measurer: "loudness", min: all[loud.content_hash]! - 5, max: null };
        expect(countFilter(loudOnly, null).matches).toBe(1);

        // Off: a new video waits.
        await handlers.get("measurers:set-on")!({}, []);
        make("new.mp4", ["-f", "lavfi", "-i", "sine=frequency=220:duration=1", "-c:a", "aac"]);
        addFile("new.mp4", "video");
        await new Promise((r) => setTimeout(r, 300));
        expect(status()).toMatchObject({ on: false, total: 4, done: 3 });
        library.rootPath = null;
    });

    it("a user's folder can't take a built-in's name", () => {
        const data = mkdtempSync(path.join(tmpdir(), "sift-data-"));
        (app as { getPath: (n: string) => string }).getPath = () => data;
        execFileSync("mkdir", ["-p", path.join(data, "measurers", "loudness")]);
        execFileSync("sh", ["-c", `echo '{"name":"Mine","command":"echo 1"}' > "${path.join(data, "measurers", "loudness", "measurer.json")}"`]);
        initMeasurers();
        const s = getMeasurerStatus();
        expect(s.measurers.filter((m) => m.id === "loudness")).toEqual([expect.objectContaining({ name: "Loudness (LUFS)", builtin: true })]);
        expect(s.problems).toEqual([{ folder: "loudness", problem: expect.stringMatching(/built-in/) }]);
    });
});

describe("the old loudness table", () => {
    it("its numbers move into measurements on opening, and it's gone", () => {
        const root = newLibrary();
        closeDb();
        const raw = new Database(dbPath(root));
        raw.exec(`CREATE TABLE loudness (content_hash TEXT PRIMARY KEY, lufs REAL);
                  INSERT INTO loudness VALUES ('aa', -14.5), ('bb', NULL);`);
        raw.close();
        initDb(root);
        expect(getDb().prepare(`SELECT content_hash, measurer, value FROM measurements ORDER BY content_hash`).all()).toEqual([
            { content_hash: "aa", measurer: "loudness", value: -14.5 },
            { content_hash: "bb", measurer: "loudness", value: null },
        ]);
        expect(getDb().prepare(`SELECT name FROM sqlite_master WHERE name = 'loudness'`).get()).toBeUndefined();
    });
});
