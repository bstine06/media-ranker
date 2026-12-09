import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { app, handlers } from "./electron-stub";
import { addFile, newLibrary } from "./helpers";
import { countFilter } from "../src/main/filters";
import { getDb } from "../src/main/db";
import { library } from "../src/main/ipc/context";
import {
    findMeasurers,
    getMeasurerStatus,
    initMeasurers,
    parseMeasurement,
    readMeasurer,
} from "../src/main/measurers";
import type { FilterNode } from "../src/main/tagFilter";

// Measurers: the user's commands giving each file a number, measured in the
// background while switched on, searched by range in filters.

const dir = () => mkdtempSync(path.join(tmpdir(), "sift-measurers-"));
const put = (root: string, rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
};

describe("measurer.json", () => {
    it("name, command and types; types default to every kind", () => {
        const d = dir();
        put(d, "bpm/measurer.json", JSON.stringify({ name: " BPM ", command: "python3 bpm.py", types: ["video"] }));
        put(d, "any/measurer.json", JSON.stringify({ name: "Any", command: "echo 1" }));
        expect(readMeasurer(path.join(d, "bpm"))).toMatchObject({ id: "bpm", name: "BPM", command: "python3 bpm.py", types: ["video"] });
        expect(readMeasurer(path.join(d, "any")).types).toEqual(["photo", "video", "gif"]);
    });

    it("folders that can't be used are reported with the reason, not found", () => {
        const d = dir();
        put(d, "ok/measurer.json", JSON.stringify({ name: "Ok", command: "echo 1" }));
        put(d, "nocmd/measurer.json", JSON.stringify({ name: "No command" }));
        put(d, "badjson/measurer.json", "{");
        put(d, "badtypes/measurer.json", JSON.stringify({ name: "x", command: "y", types: ["audio"] }));
        mkdirSync(path.join(d, "empty"));
        put(d, "loose.txt", "not a folder");
        const r = findMeasurers(d);
        expect(r.found.map((m) => m.id)).toEqual(["ok"]);
        expect(r.problems.map((p) => p.folder).sort()).toEqual(["badjson", "badtypes", "empty", "nocmd"]);
        expect(r.problems.find((p) => p.folder === "nocmd")!.problem).toMatch(/command/);
    });
});

describe("what a command prints", () => {
    it("its last line as a number; none or nothing: null; anything else: bad", () => {
        expect(parseMeasurement("loading model...\n118.5\n")).toBe(118.5);
        expect(parseMeasurement("-3")).toBe(-3);
        expect(parseMeasurement("none\n")).toBeNull();
        expect(parseMeasurement("")).toBeNull();
        expect(parseMeasurement("fast")).toBe("bad");
    });
});

const until = async (done: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
};
const range = (min: number | null, max: number | null): FilterNode => ({ kind: "measure", measurer: "size", min, max });

describe("measuring and searching", () => {
    it("measures only while on, by type; filters by range; off or gone matches nothing", async () => {
        const data = dir();
        (app as { getPath: (n: string) => string }).getPath = () => data;
        // The file's name length, from a script beside measurer.json (run in its folder).
        put(data, "measurers/size/measurer.json", JSON.stringify({ name: "Name length", command: "./len.sh", types: ["video"] }));
        put(data, "measurers/size/len.sh", '#!/bin/sh\nn=$(basename "$1"); case "$n" in none*) echo none;; *) printf "%s" "$n" | wc -c;; esac\n');
        chmodSync(path.join(data, "measurers/size/len.sh"), 0o755);

        const root = newLibrary();
        library.rootPath = root;
        for (const f of ["ab.mp4", "abcdef.mp4", "abcdefghij.mp4", "none.mp4"]) put(root, f, "x");
        addFile("ab.mp4", "video");
        addFile("abcdef.mp4", "video");
        addFile("abcdefghij.mp4", "video");
        addFile("none.mp4", "video");
        addFile("photo.jpg");

        initMeasurers();
        const status = () => getMeasurerStatus().measurers.find((m) => m.id === "size")!;
        expect(status()).toMatchObject({ id: "size", name: "Name length", on: false, total: 4, done: 0 });
        // Off: matches nothing, nothing counts as waiting.
        expect(countFilter(range(null, null), null)).toMatchObject({ matches: 0, unmeasured: 0 });

        await handlers.get("measurers:set-on")!({}, ["size"]);
        expect(countFilter(range(null, null), null).unmeasured).toBeGreaterThan(0);
        await until(() => status().done === 4);
        expect(status().error).toBeNull();
        const values = getDb().prepare(`SELECT value FROM measurements ORDER BY value`).all() as { value: number | null }[];
        expect(values.map((v) => v.value)).toEqual([null, 6, 10, 14]);
        // One file's numbers, for the file view (by measurer, named); none: null.
        const forFile = (p: string) => handlers.get("measurers:for-file")!({}, getDb().prepare(`SELECT content_hash FROM files WHERE path = ?`).pluck().get(p));
        expect(await forFile("abcdef.mp4")).toEqual([{ id: "size", name: "Name length", value: 10 }]);
        expect(await forFile("none.mp4")).toEqual([{ id: "size", name: "Name length", value: null }]);
        expect(await forFile("photo.jpg")).toEqual([]);

        expect(countFilter(range(8, 12), null)).toMatchObject({ matches: 1, unmeasured: 0 });
        expect(countFilter(range(null, 10), null).matches).toBe(2);
        expect(countFilter(range(10, null), null).matches).toBe(2);
        // WITHOUT: everything else (the photo, and the file with no number, too).
        expect(countFilter({ ...range(8, 12), without: true }, null).matches).toBe(4);
        // Gone: nothing.
        expect(countFilter({ kind: "measure", measurer: "nope", min: null, max: null }, null).matches).toBe(0);

        // Measure again: the numbers go, then come back.
        await handlers.get("measurers:measure-again")!({}, "size");
        await until(() => status().done === 4);
        expect(countFilter(range(8, 12), null).matches).toBe(1);

        await handlers.get("measurers:set-on")!({}, []);
        expect(countFilter(range(8, 12), null).matches).toBe(0);
        library.rootPath = null;
    });

    it("a failing command stops its measurer, with the error, instead of running on", async () => {
        const data = dir();
        (app as { getPath: (n: string) => string }).getPath = () => data;
        put(data, "measurers/broken/measurer.json", JSON.stringify({ name: "Broken", command: "sh -c 'echo oops >&2; exit 3'" }));
        const root = newLibrary();
        library.rootPath = root;
        put(root, "a.jpg", "x");
        put(root, "b.jpg", "x");
        addFile("a.jpg");
        addFile("b.jpg");

        initMeasurers();
        await handlers.get("measurers:set-on")!({}, ["broken"]);
        const broken = () => getMeasurerStatus().measurers.find((m) => m.id === "broken")!;
        await until(() => broken().error != null);
        const s = broken();
        expect(s.error).toMatch(/oops/);
        expect(s.done).toBe(0);
        library.rootPath = null;
    });

    it("batch mode: started once for every file, one line back per path; a line-break path is none", async () => {
        const data = dir();
        (app as { getPath: (n: string) => string }).getPath = () => data;
        const starts = path.join(data, "starts.log");
        put(data, "measurers/len/measurer.json", JSON.stringify({ name: "Len", command: "./len.sh", types: ["photo"], batch: true }));
        // Notes each start, logs to stderr (allowed), answers each path with its name's length.
        put(
            data,
            "measurers/len/len.sh",
            `#!/bin/sh\necho start >> "${starts}"\necho "loading" >&2\nwhile IFS= read -r p; do n=$(basename "$p"); printf '%s\\n' "\${#n}"; done\n`,
        );
        chmodSync(path.join(data, "measurers/len/len.sh"), 0o755);

        const root = newLibrary();
        library.rootPath = root;
        for (const f of ["a.jpg", "abc.jpg", "abcde.jpg", "line\nbreak.jpg"]) {
            put(root, f, "x");
            addFile(f);
        }

        initMeasurers();
        const status = () => getMeasurerStatus().measurers.find((m) => m.id === "len")!;
        await handlers.get("measurers:set-on")!({}, ["len"]);
        await until(() => status().done === 4);
        expect(status().error).toBeNull();
        const values = getDb().prepare(`SELECT value FROM measurements WHERE measurer = 'len' ORDER BY value`).all() as {
            value: number | null;
        }[];
        expect(values.map((v) => v.value)).toEqual([null, 5, 7, 9]);
        expect(readFileSync(starts, "utf-8").trim().split("\n")).toEqual(["start"]);
        library.rootPath = null;
    });

    it("batch mode: a crash or a stray line stops the measurer with the reason", async () => {
        const data = dir();
        (app as { getPath: (n: string) => string }).getPath = () => data;
        // Answers once, then dies.
        put(
            data,
            "measurers/crash/measurer.json",
            JSON.stringify({ name: "Crash", command: "sh -c 'read p; echo 1; echo boom >&2; exit 4'", batch: true }),
        );
        // Logs to its output, not stderr.
        put(
            data,
            "measurers/chatty/measurer.json",
            JSON.stringify({ name: "Chatty", command: "sh -c 'while read p; do echo working; echo 2; done'", batch: true }),
        );
        const root = newLibrary();
        library.rootPath = root;
        for (const f of ["a.jpg", "b.jpg", "c.jpg"]) {
            put(root, f, "x");
            addFile(f);
        }

        initMeasurers();
        const status = (id: string) => getMeasurerStatus().measurers.find((m) => m.id === id)!;
        await handlers.get("measurers:set-on")!({}, ["crash", "chatty"]);
        await until(() => status("crash").error != null && status("chatty").error != null);
        expect(status("crash").done).toBe(1);
        expect(status("crash").error).toMatch(/boom/);
        expect(status("chatty").error).toMatch(/working/);
        library.rootPath = null;
    });

    it("a measurer gets the app's ffmpeg as SIFT_FFMPEG", async () => {
        const data = dir();
        (app as { getPath: (n: string) => string }).getPath = () => data;
        // 1 if SIFT_FFMPEG runs, else a failure.
        put(data, "measurers/ff/measurer.json", JSON.stringify({ name: "Ff", command: "sh -c '\"$SIFT_FFMPEG\" -version >/dev/null && echo 1'" }));
        const root = newLibrary();
        library.rootPath = root;
        put(root, "a.jpg", "x");
        addFile("a.jpg");
        initMeasurers();
        const status = () => getMeasurerStatus().measurers.find((m) => m.id === "ff")!;
        await handlers.get("measurers:set-on")!({}, ["ff"]);
        await until(() => status().done === 1 || status().error != null);
        expect(status().error).toBeNull();
        expect(getDb().prepare(`SELECT value FROM measurements WHERE measurer = 'ff'`).get()).toEqual({ value: 1 });
        library.rootPath = null;
    });
});
