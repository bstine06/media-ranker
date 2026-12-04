// Sidecars: files other programs keep beside a photo or video, named after
// it, that the app doesn't show but must keep with it: edits and ratings
// (.xmp from Lightroom / Capture One / darktable, .aae from Apple Photos),
// Google Takeout's metadata (.json), subtitles and drone logs (.srt),
// camera thumbnails (.thm). macOS doesn't link them to anything: they only
// match by name, so whenever the app moves or deletes a file, its sidecars
// go with it (the same undo step).
//
// Named either after the whole file ("IMG_1234.CR2.xmp", "IMG_1234.jpg.json")
// or after its name without the extension ("IMG_1234.xmp", "IMG_1234.AAE").
// The second kind may belong to more than one file (a JPEG + RAW pair):
// it stays while another such file is still in the folder. A Live Photo's
// clip (IMG_1234.MOV beside IMG_1234.HEIC, livePhoto.ts) is part of its
// photo: it goes with it like a sidecar, and doesn't count as staying.

import fs from "fs/promises";
import path from "path";
import { existsSync } from "fs";
import { getMediaType } from "./formats";
import type { Step } from "./undo";

export const SIDECAR_EXTS = new Set([".xmp", ".aae", ".json", ".srt", ".thm"]);

const stemOf = (name: string): string => name.slice(0, name.length - path.extname(name).length);

/** One sidecar: its path, and whether it's named after the whole file
 *  (else after the name without the extension). */
export interface Sidecar {
    path: string;
    full: boolean;
}

/**
 * The sidecars beside `mediaAbs` that go wherever it goes. `leaving`: other
 * files leaving the folder in the same move (a sidecar named after a shared
 * name goes if every file sharing it goes). `liveExt`: its Live Photo clip's
 * extension (DbFile.live_ext), which goes with it too.
 */
export async function findSidecars(
    mediaAbs: string,
    leaving: Set<string> = new Set(),
    liveExt: string | null = null,
): Promise<Sidecar[]> {
    const dir = path.dirname(mediaAbs);
    const name = path.basename(mediaAbs);
    const lowerName = name.toLowerCase();
    const lowerStem = stemOf(name).toLowerCase();
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const isClip = (n: string): boolean =>
        liveExt != null && stemOf(n).toLowerCase() === lowerStem && path.extname(n).toLowerCase() === liveExt.toLowerCase();
    // Another media file with the same name but another extension, staying.
    const shared = entries.some(
        (e) =>
            e.isFile() &&
            e.name !== name &&
            !isClip(e.name) &&
            stemOf(e.name).toLowerCase() === lowerStem &&
            getMediaType(path.extname(e.name)) &&
            !leaving.has(path.join(dir, e.name)),
    );
    const out: Sidecar[] = [];
    for (const e of entries) {
        if (!e.isFile() || e.name === name) continue;
        if (isClip(e.name)) {
            out.push({ path: path.join(dir, e.name), full: false });
            continue;
        }
        const ext = path.extname(e.name).toLowerCase();
        if (!SIDECAR_EXTS.has(ext)) continue;
        const base = stemOf(e.name).toLowerCase();
        if (base === lowerName) out.push({ path: path.join(dir, e.name), full: true });
        else if (base === lowerStem && !shared) out.push({ path: path.join(dir, e.name), full: false });
    }
    return out;
}

/** Where a sidecar goes when its file moves to `newMediaAbs` (renamed with
 *  it: "IMG.jpg" → "IMG (2).jpg" takes "IMG.jpg.json" → "IMG (2).jpg.json"
 *  and "IMG.xmp" → "IMG (2).xmp"). Its own extension keeps its case. */
export function sidecarDest(car: Sidecar, newMediaAbs: string): string {
    const newName = path.basename(newMediaAbs);
    const ext = path.extname(car.path);
    return path.join(path.dirname(newMediaAbs), `${car.full ? newName : stemOf(newName)}${ext}`);
}

/** Moves a file's sidecars after it: each to `dest(car)`, never over
 *  something already there, each a move in `step` when `recorded` (undo
 *  brings them back with the file). One that can't move stays put. */
export async function moveSidecars(
    cars: Sidecar[],
    dest: (car: Sidecar) => string | Promise<string>,
    step: Step,
    move: (src: string, dest: string) => Promise<void> = (src, to) => fs.rename(src, to),
    recorded = true,
): Promise<void> {
    for (const car of cars) {
        try {
            const to = await dest(car);
            if (existsSync(to)) continue;
            await move(car.path, to);
            if (recorded) step.disk({ kind: "move", from: car.path, to, sidecar: true });
        } catch (err) {
            console.error("Couldn't move a sidecar:", car.path, err);
        }
    }
}
