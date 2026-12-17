// Copies of videos the app can't play, made when one fails: the picture as it
// is (not re-encoded), the sound in a standard format ("sound"), or, if that
// doesn't play either, without sound ("silent"). E.g. HE-AAC sound whose
// channels Chromium and its decoder count differently takes the whole video
// down. The original is never touched. Kept in the thumbnails folder by
// content hash, so a changed file never gets an old one.

import { execFile } from "child_process";
import { existsSync } from "fs";
import { mkdir, readdir, rename, stat, unlink } from "fs/promises";
import { join } from "path";
import { promisify } from "util";
import { getFileByHashAny } from "./db";
import { ffmpegBin } from "./imageConvert";
import { thumbDir } from "./libraryDir";
import { preparing } from "./preparing";

const run = promisify(execFile);

export type CopyStage = "sound" | "silent";

const NAME = /^\.play-([0-9a-f]+)-(sound|silent)\.mp4$/i;
const copyPath = (rootPath: string, hash: string, stage: CopyStage) =>
    join(thumbDir(rootPath), `.play-${hash}-${stage}.mp4`);

/** The copies there are, by hash. A silent one was made because the one with
 *  sound didn't play: it's the one to use. Those of files long gone are
 *  deleted, and so are unfinished ones. */
export async function listPlayableCopies(
    rootPath: string,
): Promise<{ hash: string; stage: CopyStage; path: string }[]> {
    const dir = thumbDir(rootPath);
    const found = new Map<string, { hash: string; stage: CopyStage; path: string }>();
    for (const name of await readdir(dir).catch(() => [] as string[])) {
        if (!name.startsWith(".play-")) continue;
        const m = NAME.exec(name);
        if (!m || !getFileByHashAny(m[1])) {
            // (One being made right now is only minutes old.)
            const s = await stat(join(dir, name)).catch(() => null);
            if (s && Date.now() - s.mtimeMs > 3600_000) await unlink(join(dir, name)).catch(() => {});
            continue;
        }
        const stage = m[2] as CopyStage;
        if (stage === "silent" || !found.has(m[1])) found.set(m[1], { hash: m[1], stage, path: join(dir, name) });
    }
    return [...found.values()];
}

// One at a time: several failing together mustn't start several ffmpegs.
let queue: Promise<unknown> = Promise.resolve();
const inFlight = new Map<string, Promise<string | null>>();

/** The copy's path (made if it isn't there), or null if it can't be made. */
export function makePlayableCopy(rootPath: string, hash: string, stage: CopyStage): Promise<string | null> {
    const out = copyPath(rootPath, hash, stage);
    if (existsSync(out)) return Promise.resolve(out);
    let pending = inFlight.get(out);
    if (!pending) {
        pending = preparing(queue.then(() => make(rootPath, hash, stage, out))).finally(() => inFlight.delete(out));
        inFlight.set(out, pending);
        queue = pending;
    }
    return pending;
}

async function make(rootPath: string, hash: string, stage: CopyStage, out: string): Promise<string | null> {
    const file = getFileByHashAny(hash);
    if (!file) return null;
    // Written under a temp name so a half-written copy is never played.
    const tmp = `${out}.${process.pid}.tmp.mp4`;
    try {
        await mkdir(thumbDir(rootPath), { recursive: true });
        const audio = stage === "sound" ? ["-map", "0:a:0?", "-c:a", "aac", "-ac", "2", "-b:a", "192k"] : ["-an"];
        await run(
            ffmpegBin(),
            // (V: the video itself, not a cover picture.)
            ["-v", "error", "-y", "-i", join(rootPath, file.path), "-map", "0:V:0", "-c:v", "copy", ...audio]
                .concat(["-sn", "-dn", "-movflags", "+faststart", tmp]),
            { timeout: 600_000, maxBuffer: 8 * 1024 * 1024 },
        );
        await rename(tmp, out);
        return out;
    } catch (err) {
        console.error(`Couldn't make a playable copy (${stage}) of ${file.path}:`, err);
        await unlink(tmp).catch(() => {});
        return null;
    }
}

/** Whether the file itself is there (missing: nothing to copy, and not
 *  a video that can't be played). */
export function originalExists(rootPath: string, hash: string): boolean {
    const file = getFileByHashAny(hash);
    return !!file && existsSync(join(rootPath, file.path));
}
