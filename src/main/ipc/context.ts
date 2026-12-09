import { BrowserWindow } from "electron";
import path from "path";
import {
    getDb,
    getFileById,
    getFileByPath,
    getFilesByPathPrefix,
    initDb,
    markFileMissing,
    reconcileMissingFiles,
} from "../db";
import { clearJobs } from "../exports";
import {
    type ScanResult,
    generateSizedImage,
    getMediaType,
    getThumbnailPath,
    hashFile,
    scanFolder,
} from "../scanner";
import { existsSync, rename } from "fs";
import { type PoolFilter } from "../elo";
import { validateFilter } from "../tagFilter";
import { promisify } from "util";
import { ignoredPaths, waitForWatcher } from "../watcher";
import fs from "fs/promises";
import { clearHistory, flushHolding, hasHeldFiles, initUndo } from "../undo";
import { INTERNAL_NAMES } from "../config";
import { onScoresRefitted, picksChanged } from "../scores";
import { modelOpenLibrary } from "../model";
import { commitCurrentFilter } from "../filters";

// What the handlers share: the open library, opening and scanning it,
// labels for undo steps, and small file helpers.

// A Compare pool from the renderer, with its filter tree checked.
export const pool = (p: PoolFilter): PoolFilter => ({
    folderPrefixes: p.folderPrefixes,
    filter: validateFilter(p.filter),
});

/** The open library's folder (null: none open yet). */
export const library: { rootPath: string | null } = { rootPath: null };

/** Scores changed: views showing library ranks refetch them. Passes the
 *  handler's result through. */
export function ranksChanged<T>(result: T): T {
    BrowserWindow.getAllWindows()[0]?.webContents.send("ranks:changed");
    return result;
}

export const renameAsync = promisify(rename);

// ── Undo history labels ──
export const quote = (s: string) => `“${s}”`;
export const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
export const fileLabel = (id: number) => getFileById(id)?.filename ?? "a file";
export const filesLabel = (ids: number[]) => (ids.length === 1 ? fileLabel(ids[0]) : plural(ids.length, "file"));
export const folderLabel = (rel: string) => (rel ? path.basename(rel) : "Unsorted");
export const tagLabel = (id: number) => {
    const row = getDb().prepare(`SELECT name FROM tags WHERE id = ?`).get(id) as { name: string } | undefined;
    return row ? quote(row.name) : "a tag";
};
export const tagsLabel = (names: string[]) => names.map((n) => quote(n.trim().toLowerCase())).join(", ");

// Opening a library: a fresh history (it belongs to the library), held
// files left by a crash go to the Trash, and the change triggers go on.
// Rescanning reopens the same library: its history stays.
let undoRoot: string | null = null;
/** Switching libraries: the next open starts a fresh history. */
export function forgetUndoRoot(): void {
    undoRoot = null;
}
export function openLibraryDb(root: string): void {
    // The last library's filter on screen goes in its Recent first.
    commitCurrentFilter();
    if (undoRoot === root) {
        initDb(root);
        return;
    }
    undoRoot = root;
    clearHistory();
    clearJobs();
    initUndo(initDb(root), {
        rootPath: () => library.rootPath,
        ignoredPaths,
        fileById: (id) => getFileById(id),
        settle: async (onSlow) => {
            await waitForWatcher(10_000, onSlow);
        },
        hashFile: (abs) => hashFile(abs),
        filesUnder: (relPath) => getFilesByPathPrefix(relPath),
        fileGone: (relPath) => markFileMissing(relPath),
        ensureThumbnail: async (relPath) => {
            if (!library.rootPath) return;
            const f = getFileByPath(relPath);
            const type = getMediaType(path.extname(relPath));
            if (!f || !type) return;
            const thumb = getThumbnailPath(library.rootPath, f.content_hash);
            if (!existsSync(thumb)) {
                await generateSizedImage(path.join(library.rootPath, relPath), thumb, 400, type);
            }
        },
    });
    if (hasHeldFiles(root)) void flushHolding(root);
    onScoresRefitted(() => ranksChanged(undefined));
    picksChanged();
    // The Model is optional: whatever goes wrong there, the library opens.
    try {
        modelOpenLibrary(root);
    } catch (err) {
        console.error("Model: couldn't open this library's embeddings:", err);
    }
}

// Bring the index in line with the disk: mark files that vanished, index new
// ones, pick up moves. Shared by launch and Rescan so two scans of the same
// library never run at once (a second caller just waits for the first).
let scanInFlight: { root: string; promise: Promise<ScanResult> } | null = null;
export function scanLibrary(root: string, win: BrowserWindow): Promise<ScanResult> {
    if (scanInFlight?.root === root) return scanInFlight.promise;
    const promise = (async () => {
        reconcileMissingFiles(root);
        return scanFolder(root, win);
    })().finally(() => {
        if (scanInFlight?.promise === promise) scanInFlight = null;
    });
    scanInFlight = { root, promise };
    return promise;
}

// rename() can't cross drives (EXDEV), e.g. a file dropped in from a USB
// stick. Fall back to copy-then-delete; COPYFILE_EXCL so it never overwrites.
export async function moveAcrossVolumes(src: string, dest: string): Promise<void> {
    try {
        await fs.rename(src, dest);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
        await fs.copyFile(src, dest, fs.constants.COPYFILE_EXCL);
        await fs.unlink(src);
    }
}

// Every file and folder under a directory (to keep the watcher off them
// while it moves as a whole).
export async function listTree(dir: string): Promise<string[]> {
    const out: string[] = [];
    const walk = async (d: string): Promise<void> => {
        const entries = await fs.readdir(d, { withFileTypes: true }).catch(() => []);
        for (const e of entries) {
            const p = path.join(d, e.name);
            out.push(p);
            if (e.isDirectory()) await walk(p);
        }
    };
    await walk(dir);
    return out;
}

// Why a name can't be used for a library folder, or null if it can. Folders
// are top-level only, so no path separators.
export function folderNameError(name: string): string | null {
    if (!name) return "Enter a folder name.";
    if (/[/\\:]/.test(name) || name === "." || name === "..") {
        return "Folder names can't contain / \\ or :";
    }
    if (name.startsWith(".") || INTERNAL_NAMES.has(name)) {
        return "That name is reserved.";
    }
    return null;
}
