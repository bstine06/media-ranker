import { describe, expect, it } from "vitest";
import { execFileSync } from "child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { app } from "./electron-stub";
import { newLibrary } from "./helpers";
import { getMeasurerStatus, initMeasurers, installMeasurer } from "../src/main/measurers";

// Installing a measurer shared as a zip: unpacked under its own name,
// macOS's download flag taken off, asked before replacing one.

const dir = () => mkdtempSync(path.join(tmpdir(), "sift-install-"));
const put = (root: string, rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
};
/** A zip of `folder` (as Finder's Compress makes it: the folder inside). */
const zip = (folder: string, out: string) => execFileSync("ditto", ["-c", "-k", "--keepParent", folder, out]);
const quarantined = (p: string) => {
    try {
        execFileSync("xattr", ["-p", "com.apple.quarantine", p], { stdio: "pipe" });
        return true;
    } catch {
        return false;
    }
};

describe("installing a measurer", () => {
    it("a zip of its folder: unpacked under the folder's name, runnable, not flagged as downloaded", async () => {
        const data = dir();
        (app as { getPath: (n: string) => string }).getPath = () => data;
        newLibrary();
        initMeasurers();

        const src = dir();
        put(src, "tempo/measurer.json", JSON.stringify({ name: "Tempo", command: "./run", batch: true }));
        put(src, "tempo/run", "#!/bin/sh\nwhile read p; do echo 1; done\n");
        chmodSync(path.join(src, "tempo/run"), 0o755);
        const z = path.join(src, "tempo.zip");
        zip(path.join(src, "tempo"), z);
        // As a browser leaves a download.
        execFileSync("xattr", ["-w", "com.apple.quarantine", "0081;00000000;Safari;", z]);

        expect(await installMeasurer(z, false)).toEqual({ ok: true, id: "tempo", name: "Tempo" });
        const dest = path.join(data, "measurers", "tempo");
        expect(JSON.parse(readFileSync(path.join(dest, "measurer.json"), "utf-8")).name).toBe("Tempo");
        expect(quarantined(path.join(dest, "run"))).toBe(false);
        // Still runnable (the zip kept its permissions).
        expect(execFileSync(path.join(dest, "run"), { input: "x\n" }).toString().trim()).toBe("1");
        expect(getMeasurerStatus().measurers.map((m) => m.id)).toContain("tempo");
        // Nothing left over from unpacking.
        expect(execFileSync("ls", ["-A", path.join(data, "measurers")]).toString().trim()).toBe("tempo");
    });

    it("one of that name there already: asks; replacing swaps it", async () => {
        const data = dir();
        (app as { getPath: (n: string) => string }).getPath = () => data;
        newLibrary();
        initMeasurers();
        const src = dir();
        put(src, "tempo/measurer.json", JSON.stringify({ name: "Tempo", command: "echo 1" }));
        zip(path.join(src, "tempo"), path.join(src, "v1.zip"));
        expect((await installMeasurer(path.join(src, "v1.zip"), false)).ok).toBe(true);

        put(src, "tempo/measurer.json", JSON.stringify({ name: "Tempo 2", command: "echo 2" }));
        zip(path.join(src, "tempo"), path.join(src, "v2.zip"));
        expect(await installMeasurer(path.join(src, "v2.zip"), false)).toEqual({ ok: false, exists: { id: "tempo", name: "Tempo" } });
        expect(await installMeasurer(path.join(src, "v2.zip"), true)).toEqual({ ok: true, id: "tempo", name: "Tempo 2" });
        expect(getMeasurerStatus().measurers.find((m) => m.id === "tempo")!.name).toBe("Tempo 2");
    });

    it("a folder works too; a zip without a measurer, a broken one or a built-in's name is refused", async () => {
        const data = dir();
        (app as { getPath: (n: string) => string }).getPath = () => data;
        newLibrary();
        initMeasurers();
        const src = dir();
        put(src, "plain/measurer.json", JSON.stringify({ name: "Plain", command: "echo 1" }));
        expect(await installMeasurer(path.join(src, "plain"), false)).toEqual({ ok: true, id: "plain", name: "Plain" });

        put(src, "empty/readme.txt", "nothing here");
        zip(path.join(src, "empty"), path.join(src, "empty.zip"));
        expect(await installMeasurer(path.join(src, "empty.zip"), false)).toMatchObject({ ok: false, problem: expect.stringMatching(/measurer.json/) });

        put(src, "broken/measurer.json", JSON.stringify({ name: "Broken" }));
        zip(path.join(src, "broken"), path.join(src, "broken.zip"));
        expect(await installMeasurer(path.join(src, "broken.zip"), false)).toMatchObject({ ok: false, problem: expect.stringMatching(/command/) });

        put(src, "loudness/measurer.json", JSON.stringify({ name: "Mine", command: "echo 1" }));
        zip(path.join(src, "loudness"), path.join(src, "loudness.zip"));
        expect(await installMeasurer(path.join(src, "loudness.zip"), false)).toMatchObject({ ok: false, problem: expect.stringMatching(/built-in/) });
        expect(existsSync(path.join(data, "measurers", "broken"))).toBe(false);
    });
});
