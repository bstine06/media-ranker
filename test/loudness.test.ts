import { describe, expect, it } from "vitest";
import { execFileSync } from "child_process";
import path from "path";
import { handlers } from "./electron-stub";
import { addFile, newLibrary } from "./helpers";
import { getDb } from "../src/main/db";
import { library } from "../src/main/ipc/context";
import { ffmpegBin } from "../src/main/imageConvert";
import { getLoudnessStatus, initLoudness, parseLoudness } from "../src/main/loudness";

// Each video's loudness, measured in the background while the setting is
// on, kept by content hash; no sound: null.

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

describe("the measuring queue", () => {
    it("measures videos only while on: a quieter tone measures lower, no sound is null", async () => {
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

        initLoudness();
        expect(getLoudnessStatus()).toMatchObject({ on: false, total: 3, done: 0 });

        await handlers.get("loudness:set-on")!({}, true);
        await until(() => getLoudnessStatus().done === 3);
        const all = (await handlers.get("loudness:all")!({})) as Record<string, number | null>;
        expect(all[loud.content_hash]).toBeGreaterThan(-25);
        expect(all[quiet.content_hash]).toBeCloseTo(all[loud.content_hash]! - 20, 0);
        expect(all[silent.content_hash]).toBeNull();
        expect(Object.keys(all)).toHaveLength(3);

        // Off: a new video waits.
        await handlers.get("loudness:set-on")!({}, false);
        make("new.mp4", ["-f", "lavfi", "-i", "sine=frequency=220:duration=1", "-c:a", "aac"]);
        addFile("new.mp4", "video");
        await new Promise((r) => setTimeout(r, 300));
        expect(getLoudnessStatus()).toMatchObject({ on: false, total: 4, done: 3 });
        expect(getDb().prepare(`SELECT COUNT(*) AS n FROM loudness`).get()).toEqual({ n: 3 });
        library.rootPath = null;
    });
});
