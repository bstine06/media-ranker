// main/libraryDir.ts
// Everything the app keeps inside a library goes in one visible folder,
// `_sift`, in the library's root: the databases and their backups,
// thumbnails (and playable copies, previous versions), Exports, and the
// holding folder for undo. Visible on purpose: data left behind is
// findable in Finder.
//
// Libraries from before kept these loose in the root; opening one moves
// them in (moveIntoAppFolder): everything else first, the databases last,
// each a rename (never a copy). A move cut short finishes on the next open.

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "fs";
import { join } from "path";

export const APP_DIR = "_sift";
/** Exports, relative to the library root (as stored in the exports table). */
export const EXPORTS_REL = `${APP_DIR}/Exports`;
/** The undo holding folder, relative to the library root. */
export const HOLDING_REL = `${APP_DIR}/undo`;

export const appDir = (root: string): string => join(root, APP_DIR);
export const dbPath = (root: string): string => join(root, APP_DIR, "library.db");
export const modelDbPath = (root: string): string => join(root, APP_DIR, "model.db");
/** What the duplicate check keeps between checks (dupPrints.ts). */
export const dupDbPath = (root: string): string => join(root, APP_DIR, "duplicates.db");
export const thumbDir = (root: string): string => join(root, APP_DIR, "thumbnails");
export const backupsDir = (root: string): string => join(root, APP_DIR, "backups");
/** Smaller copies of large pictures, for Sweep (smallCopy.ts). */
export const smallDir = (root: string): string => join(root, APP_DIR, "small");

/** Names in a library's root that are the app's, not media (the folder, and
 *  what older versions left loose there). */
export const INTERNAL_NAMES = new Set([
    APP_DIR,
    "_thumbnails",
    "_exports",
    "_media_index.db",
    "_media_index.db-shm",
    "_media_index.db-wal",
    "_model_index.db",
    "_model_index.db-shm",
    "_model_index.db-wal",
]);

/** The old loose layout → the new one, in the order they move. */
function moves(root: string): [string, string][] {
    const out: [string, string][] = [
        [join(root, "_thumbnails"), thumbDir(root)],
        [join(root, "_exports"), join(root, EXPORTS_REL)],
        [join(root, ".sift-undo"), join(root, HOLDING_REL)],
    ];
    // Backups (_media_index.<label>.<stamp>.db).
    let names: string[] = [];
    try {
        names = readdirSync(root);
    } catch {
        return [];
    }
    for (const n of names) {
        const m = /^_media_index\.(.+)\.db$/.exec(n);
        if (m) out.push([join(root, n), join(backupsDir(root), `library.${m[1]}.db`)]);
    }
    // The databases last, each with its journal files.
    for (const ext of ["", "-wal", "-shm"]) out.push([join(root, `_model_index.db${ext}`), modelDbPath(root) + ext]);
    for (const ext of ["", "-wal", "-shm"]) out.push([join(root, `_media_index.db${ext}`), dbPath(root) + ext]);
    return out;
}

/**
 * Moves an older library's loose files into `_sift` (nothing to do once
 * done). Its databases must not be open. Something already at a new place
 * is never overwritten: the old one stays where it is (an older version of
 * the app may have made a fresh database there; ours is the one in _sift).
 * Returns what moved.
 */
export function moveIntoAppFolder(root: string): string[] {
    const moved: string[] = [];
    const todo = moves(root).filter(([from]) => existsSync(from));
    if (todo.length === 0) {
        mkdirSync(appDir(root), { recursive: true });
        return moved;
    }
    mkdirSync(backupsDir(root), { recursive: true });
    for (const [from, to] of todo) {
        if (existsSync(to)) {
            console.warn(`Left ${from} where it is: ${to} already exists`);
            continue;
        }
        try {
            renameSync(from, to);
            moved.push(from);
        } catch (err) {
            console.error(`Couldn't move ${from} into ${APP_DIR}:`, err);
        }
    }
    return moved;
}

/** Files the app no longer uses, removed on open: colors.db (color search,
 *  taken out: the Model's similarity matched palettes better). */
export function dropRetired(root: string): void {
    for (const name of ["colors.db", "colors.db-shm", "colors.db-wal"]) {
        try {
            rmSync(join(appDir(root), name), { force: true });
        } catch (err) {
            console.error(`Couldn't remove ${name}:`, err);
        }
    }
}
