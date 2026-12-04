import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "child_process";
import { createHash } from "crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "fs";
import path from "path";
import { getDb, getFileByPathAny } from "../src/main/db";
import type { DbFile } from "../src/main/db";
import { beginStep, initUndo, undo } from "../src/main/undo";
import { scanFolder } from "../src/main/scanner";
import { bakeBeside } from "../src/main/bake";
import { ffmpegBin } from "../src/main/imageConvert";
import { library } from "../src/main/ipc/context";
import { registerFoldersHandlers } from "../src/main/ipc/folders";
import { registerFilesHandlers } from "../src/main/ipc/files";
import { handlers } from "./electron-stub";
import { newLibrary } from "./helpers";

// Live Photos through the real code: the scan pairs them, moves and deletes
// (the app's own handlers) take the clip along and undo brings it back,
// Bake rewrites the clip with the photo. Real media made with ffmpeg.

let root = "";
const abs = (rel: string) => path.join(root, rel);
const ls = (rel: string) =>
    readdirSync(abs(rel))
        .filter((n) => n !== ".DS_Store")
        .sort();
const sha = (rel: string) => createHash("sha1").update(readFileSync(abs(rel))).digest("hex");
const ff = (...args: string[]) => execFileSync(ffmpegBin(), ["-hide_banner", "-loglevel", "error", "-y", ...args]);
const fakeWin = { isDestroyed: () => false, webContents: { send: () => {} } } as never;

// Each file its own colour: identical content is the same file to the app.
let shade = 0;
const colour = () => `0x${((++shade * 0x2f1b3d) & 0xffffff).toString(16).padStart(6, "0")}`;
/** A real JPEG (`w`×`h`). */
function jpg(rel: string, w = 32, h = 16): void {
    mkdirSync(path.dirname(abs(rel)), { recursive: true });
    ff("-f", "lavfi", "-i", `color=c=${colour()}:s=${w}x${h}`, "-frames:v", "1", abs(rel));
}
/** A real .mov (`w`×`h`, `seconds` long). */
function mov(rel: string, seconds = 2, w = 32, h = 16): void {
    mkdirSync(path.dirname(abs(rel)), { recursive: true });
    ff("-f", "lavfi", "-i", `color=c=${colour()}:s=${w}x${h}:d=${seconds}`, "-pix_fmt", "yuv420p", abs(rel));
}
/** A video's frame size, as ffmpeg reads it. */
function sizeOf(rel: string): [number, number] {
    let text = "";
    try {
        execFileSync(ffmpegBin(), ["-hide_banner", "-i", abs(rel)], { stdio: ["ignore", "ignore", "pipe"] });
    } catch (e) {
        text = String((e as { stderr?: Buffer }).stderr ?? "");
    }
    const m = /Video:.*?, (\d{2,5})x(\d{2,5})/.exec(text);
    return m ? [Number(m[1]), Number(m[2])] : [0, 0];
}
const row = (rel: string) => getFileByPathAny(rel) as DbFile | undefined;
const active = () =>
    (getDb().prepare(`SELECT path FROM files WHERE status = 'active' ORDER BY path`).all() as { path: string }[]).map(
        (r) => r.path,
    );

beforeAll(() => {
    registerFoldersHandlers();
    registerFilesHandlers();
});
beforeEach(() => {
    root = newLibrary();
    library.rootPath = root;
    initUndo(getDb(), {
        rootPath: () => root,
        ignoredPaths: new Set(),
        fileById: (id: number) => getDb().prepare(`SELECT * FROM files WHERE id = ?`).get(id) as DbFile | undefined,
        settle: async () => {},
        hashFile: async () => "",
        filesUnder: () => [],
        ensureThumbnail: async () => {},
        fileGone: () => {},
    });
});

const run = it.skipIf(!existsSync(ffmpegBin()));

describe("the scan", () => {
    run("a pair is one file with its clip; a long video stays its own file", async () => {
        jpg("cats/IMG_1.JPG");
        mov("cats/IMG_1.MOV", 2);
        jpg("cats/trip.jpg");
        mov("cats/trip.mov", 8);
        await scanFolder(root, fakeWin);
        expect(active()).toEqual(["cats/IMG_1.JPG", "cats/trip.jpg", "cats/trip.mov"]);
        expect(row("cats/IMG_1.JPG")?.live_ext).toBe(".MOV");
        expect(row("cats/trip.jpg")?.live_ext ?? null).toBeNull();
    });

    run("a .mov that was its own file before its photo came: missing after a rescan", async () => {
        mov("cats/IMG_2.MOV", 2);
        await scanFolder(root, fakeWin);
        expect(active()).toEqual(["cats/IMG_2.MOV"]);
        jpg("cats/IMG_2.JPG");
        await scanFolder(root, fakeWin);
        expect(active()).toEqual(["cats/IMG_2.JPG"]);
        expect(row("cats/IMG_2.MOV")?.status).toBe("missing");
    });

    run("the clip gone: the photo loses it on the next scan", async () => {
        jpg("cats/IMG_3.JPG");
        mov("cats/IMG_3.MOV", 2);
        await scanFolder(root, fakeWin);
        execFileSync("rm", [abs("cats/IMG_3.MOV")]);
        await scanFolder(root, fakeWin);
        expect(row("cats/IMG_3.JPG")?.live_ext ?? null).toBeNull();
    });
});

describe("moving and deleting (the app's handlers)", () => {
    async function pairIn(folder: string, stem: string): Promise<DbFile> {
        jpg(`${folder}/${stem}.JPG`);
        mov(`${folder}/${stem}.MOV`, 2);
        writeFileSync(abs(`${folder}/${stem}.AAE`), "edits");
        await scanFolder(root, fakeWin);
        return row(`${folder}/${stem}.JPG`)!;
    }

    run("a move takes the clip and the .aae; undo brings all three back", async () => {
        await pairIn("cats", "IMG_1");
        mkdirSync(abs("dogs"));
        const res = (await handlers.get("move-into-folder")!({}, [abs("cats/IMG_1.JPG")], "dogs")) as { errors: string[] };
        expect(res.errors).toEqual([]);
        expect(ls("dogs")).toEqual(["IMG_1.AAE", "IMG_1.JPG", "IMG_1.MOV"]);
        expect(ls("cats")).toEqual([]);
        expect(row("dogs/IMG_1.JPG")?.live_ext).toBe(".MOV");
        expect((await undo())?.error).toBeUndefined();
        expect(ls("cats")).toEqual(["IMG_1.AAE", "IMG_1.JPG", "IMG_1.MOV"]);
        expect(ls("dogs")).toEqual([]);
    });

    run("a clash on the clip's name alone: both get the same new name", async () => {
        await pairIn("cats", "IMG_1");
        mkdirSync(abs("dogs"));
        writeFileSync(abs("dogs/IMG_1.MOV"), "someone else's video");
        await handlers.get("move-into-folder")!({}, [abs("cats/IMG_1.JPG")], "dogs");
        expect(ls("dogs")).toEqual(["IMG_1 (2).AAE", "IMG_1 (2).JPG", "IMG_1 (2).MOV", "IMG_1.MOV"]);
        expect(readFileSync(abs("dogs/IMG_1.MOV"), "utf-8")).toBe("someone else's video");
    });

    run("a delete takes all three; undo puts them back", async () => {
        const f = await pairIn("cats", "IMG_1");
        const failed = (await handlers.get("delete-files")!({}, [f.id])) as string[];
        expect(failed).toEqual([]);
        expect(ls("cats")).toEqual([]);
        expect((await undo())?.error).toBeUndefined();
        expect(ls("cats")).toEqual(["IMG_1.AAE", "IMG_1.JPG", "IMG_1.MOV"]);
    });
});

describe("Bake beside a Live Photo", () => {
    run("a crop rewrites the clip too, the .aae is set aside; undo restores the originals", async () => {
        jpg("cats/IMG_1.JPG", 64, 32);
        mov("cats/IMG_1.MOV", 1, 64, 32);
        writeFileSync(abs("cats/IMG_1.AAE"), "edits");
        await scanFolder(root, fakeWin);
        const before = sha("cats/IMG_1.MOV");
        const f = { ...row("cats/IMG_1.JPG")!, crop: JSON.stringify({ x: 0, y: 0, w: 0.5, h: 1, a: 1 }) };
        const step = beginStep("Baked");
        await bakeBeside(root, f, step, new Set());
        step.commit();
        expect(sizeOf("cats/IMG_1.MOV")).toEqual([32, 32]);
        expect(ls("cats")).toEqual(["IMG_1.JPG", "IMG_1.MOV"]);
        expect((await undo())?.error).toBeUndefined();
        expect(sha("cats/IMG_1.MOV")).toBe(before);
        expect(ls("cats")).toEqual(["IMG_1.AAE", "IMG_1.JPG", "IMG_1.MOV"]);
    });

    run("a turn: the clip is turned (sideways: width and height swap as shown)", async () => {
        jpg("cats/IMG_2.JPG", 64, 32);
        mov("cats/IMG_2.MOV", 1, 64, 32);
        await scanFolder(root, fakeWin);
        const before = sha("cats/IMG_2.MOV");
        const f = { ...row("cats/IMG_2.JPG")!, rotation: 1 };
        const step = beginStep("Baked");
        await bakeBeside(root, f, step, new Set());
        step.commit();
        expect(sha("cats/IMG_2.MOV")).not.toBe(before);
        // A .mov turns losslessly (a rotation flag) or by re-encoding: either
        // way ffmpeg shows it sideways once applied.
        let text = "";
        try {
            execFileSync(ffmpegBin(), ["-hide_banner", "-i", abs("cats/IMG_2.MOV")], { stdio: ["ignore", "ignore", "pipe"] });
        } catch (e) {
            text = String((e as { stderr?: Buffer }).stderr ?? "");
        }
        const flagged = /rotation of -?90|rotate\s*:\s*(90|270)/.test(text);
        expect(flagged || sizeOf("cats/IMG_2.MOV")[0] === 32).toBe(true);
        expect((await undo())?.error).toBeUndefined();
        expect(sha("cats/IMG_2.MOV")).toBe(before);
    });

    run("no turn or crop (only a format change): the clip is left alone", async () => {
        jpg("cats/IMG_3.JPG");
        mov("cats/IMG_3.MOV", 1);
        await scanFolder(root, fakeWin);
        const before = sha("cats/IMG_3.MOV");
        const step = beginStep("Baked");
        await bakeBeside(root, { ...row("cats/IMG_3.JPG")!, format: ".png" }, step, new Set());
        step.commit();
        expect(sha("cats/IMG_3.MOV")).toBe(before);
    });
});
