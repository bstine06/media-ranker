// main/smallCopy.ts
// Smaller copies of large pictures, for Sweep's lanes: a 6000 × 4000 photo
// takes 96 MB decoded and stutters the lanes as it comes on screen, though
// a tile never shows more than about 2000 pixels of it. Pictures over
// SMALL_SIDE on their long side get a JPEG copy that size in
// `_sift/small/<content hash>.jpg`, made the first time a lane asks for one
// (the lanes load ahead, so before it's on screen). Smaller pictures are
// served as they are.

import { execFile } from "child_process";
import { existsSync, mkdirSync } from "fs";
import { rename, unlink } from "fs/promises";
import { extname, join } from "path";
import { promisify } from "util";
import sharp from "sharp";
import { ffmpegBin, needsSips } from "./imageConvert";
import { smallDir } from "./libraryDir";
import { preparing } from "./preparing";

const execFileAsync = promisify(execFile);

/** The long side of a small copy (px). */
export const SMALL_SIDE = 2048;

const inFlight = new Map<string, Promise<string | null>>();
/** Pictures already found to need no copy (small, animated or unreadable). */
const noCopy = new Set<string>();

export const smallCopyPath = (root: string, hash: string): string => join(smallDir(root), `${hash}.jpg`);

async function needsCopy(src: string): Promise<boolean> {
    // HEIC (iPhone photos) are 4032 px and up, and sharp can't read them.
    if (needsSips(extname(src))) return true;
    try {
        const meta = await sharp(src).metadata();
        // An animated picture would come out still.
        if ((meta.pages ?? 1) > 1) return false;
        return Math.max(meta.width ?? 0, meta.height ?? 0) > SMALL_SIDE;
    } catch {
        // sharp can't read BMP and a few others: served as they are.
        return false;
    }
}

async function makeCopy(src: string, out: string): Promise<void> {
    if (needsSips(extname(src))) {
        if (process.platform !== "darwin") throw new Error(`HEIC is only supported on macOS: ${src}`);
        const args = ["-s", "format", "jpeg", "-s", "formatOptions", "85", "-Z", String(SMALL_SIDE)];
        await execFileAsync("sips", [...args, src, "--out", out]);
        return;
    }
    try {
        // rotate() with no angle applies the EXIF orientation, as browsers do.
        await sharp(src)
            .rotate()
            .resize({ width: SMALL_SIDE, height: SMALL_SIDE, fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 85 })
            .toFile(out);
    } catch {
        const scale = `scale=${SMALL_SIDE}:${SMALL_SIDE}:force_original_aspect_ratio=decrease`;
        await execFileAsync(ffmpegBin(), ["-v", "error", "-i", src, "-vframes", "1", "-q:v", "3", "-vf", scale, "-y", out]);
    }
}

/**
 * The small copy of the picture at `src` (content hash `hash`), made if it
 * isn't there yet; null when the picture should be served as it is.
 */
export function getSmallCopy(root: string, src: string, hash: string): Promise<string | null> {
    const out = smallCopyPath(root, hash);
    if (existsSync(out)) return Promise.resolve(out);
    if (noCopy.has(hash)) return Promise.resolve(null);

    let pending = inFlight.get(hash);
    if (!pending) {
        pending = (async () => {
            if (!(await needsCopy(src))) {
                noCopy.add(hash);
                return null;
            }
            const dir = smallDir(root);
            if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
            // Written under a temp name so a half-written copy is never served.
            const tmp = `${out}.${process.pid}.tmp.jpg`;
            try {
                await preparing(makeCopy(src, tmp));
                await rename(tmp, out);
                return out;
            } catch (err) {
                await unlink(tmp).catch(() => {});
                console.warn(`Small copy failed for ${src}:`, err);
                noCopy.add(hash);
                return null;
            }
        })().finally(() => inFlight.delete(hash));
        inFlight.set(hash, pending);
    }
    return pending;
}

/** A file gone from the library: its small copy goes with its thumbnail. */
export function dropSmallCopy(root: string, hash: string): void {
    unlink(smallCopyPath(root, hash)).catch((err) => {
        if (err.code !== "ENOENT") console.error("Failed to delete small copy:", hash, err);
    });
}
