// main/dataDir.ts
// Where the app keeps its own data (config.json, the downloaded model,
// Electron's caches): ~/Library/Application Support/Sift Media. Set here,
// not left to Electron (it would use the package or product name, which has
// changed over time). Libraries keep their databases in their own folders.
//
// useDataDir.ts runs it, imported first in index.ts.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "fs";
import { join } from "path";

export const DATA_DIR = "Sift Media";
/** If "Sift Media" is someone else's (no marker): this instead. */
export const FALLBACK_DIR = "local.sift";
/** In our folder: a folder without it is never used or written into. */
export const MARKER = ".sift-app";
/** Where earlier versions kept it, newest name first. */
export const OLD_DIRS = ["Unfuck", "media-ranker", "Media Ranker"];

const isDir = (p: string): boolean => {
    try {
        return statSync(p).isDirectory();
    } catch {
        return false;
    }
};
const mine = (p: string): boolean => existsSync(join(p, MARKER));
/** One of our old folders: its config.json is ours (a library or our
 *  settings in it). */
function ours(p: string): boolean {
    try {
        const config = JSON.parse(readFileSync(join(p, "config.json"), "utf-8"));
        return !!config && typeof config === "object" && ("rootPath" in config || "settings" in config);
    } catch {
        return false;
    }
}
const lastUsed = (p: string): number => {
    try {
        return statSync(join(p, "config.json")).mtimeMs;
    } catch {
        return 0;
    }
};

/**
 * The folder to use under `appData`, made (or moved over from an old one)
 * if needed. Of the old folders, the one used last moves whole; the others
 * are left as they are. Returns it and what was moved, if anything.
 */
export function prepareDataDir(appData: string): { dir: string; movedFrom: string | null } {
    for (const name of [DATA_DIR, FALLBACK_DIR]) {
        const dir = join(appData, name);
        if (isDir(dir)) {
            if (mine(dir)) return { dir, movedFrom: null };
            continue; // another app's
        }
        let movedFrom: string | null = null;
        const old = OLD_DIRS.map((n) => join(appData, n))
            .filter(ours)
            .sort((a, b) => lastUsed(b) - lastUsed(a))[0];
        if (old) {
            try {
                renameSync(old, dir);
                movedFrom = old;
            } catch (err) {
                console.error(`Couldn't move ${old} to ${dir}:`, err);
            }
        }
        if (!movedFrom) mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, MARKER), "Sift's own data folder (settings, models).\n");
        return { dir, movedFrom };
    }
    // Both taken by other apps: very unlikely; a folder of our own anyway.
    const dir = join(appData, `${DATA_DIR} (Sift)`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, MARKER), "Sift's own data folder (settings, models).\n");
    return { dir, movedFrom: null };
}
