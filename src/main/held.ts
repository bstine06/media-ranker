// Cull first: files held for a cull. A held file is in the library (it has
// a record, a hash and a thumbnail) but is left out of everything except
// its folder in Browse and its cull (every "active" query also asks for
// held = 0): the Model doesn't read it and no measurer runs on it. The cull
// (a cull round on the folder's held files, in the renderer) ends in one
// step: the files marked go, and the rest are released to be read like any
// new file.
//
// A file is held when it arrives from outside the library and either the
// filing panel asked for it ("Cull first": expectHeld, for the paths the
// drop lands on) or its folder holds new arrivals (hold_new). Files moved
// inside the library keep their record, so they're never held.

import { getDb, type DbFile } from "./db";

/** Where a "Cull first" drop lands (relative paths: a file, or a folder
 *  dropped whole), and until when it counts. The watcher may take a while
 *  to hash a big drop. */
const expected = new Map<string, number>();
const EXPECT_MS = 60 * 60 * 1000;

export function expectHeld(relativePath: string): void {
    expected.set(relativePath, Date.now() + EXPECT_MS);
}

/** Forgets a drop that didn't land (the move failed). */
export function unexpectHeld(relativePath: string): void {
    expected.delete(relativePath);
}

function isExpected(relativePath: string): boolean {
    const now = Date.now();
    for (const [p, until] of expected) {
        if (until < now) {
            expected.delete(p);
            continue;
        }
        if (relativePath === p || relativePath.startsWith(p + "/")) return true;
    }
    return false;
}

/** A file just added to the library (a new record): held if it was
 *  expected or its folder holds new arrivals. */
export function holdIfAsked(file: Pick<DbFile, "id" | "path" | "folder_id">): void {
    let hold = isExpected(file.path);
    if (!hold && file.folder_id != null) {
        const row = getDb().prepare(`SELECT hold_new FROM folders WHERE id = ?`).get(file.folder_id) as
            | { hold_new: number }
            | undefined;
        hold = row?.hold_new === 1;
    }
    if (hold) getDb().prepare(`UPDATE files SET held = 1 WHERE id = ?`).run(file.id);
}

/** The folder a path is in ("" for Unsorted). */
const folderOf = (relativePath: string): string => {
    const i = relativePath.indexOf("/");
    return i > 0 ? relativePath.slice(0, i) : "";
};

/** A folder's held files, in the order they came in. */
export function getHeldFiles(folder: string): DbFile[] {
    const db = getDb();
    if (folder === "") {
        return db
            .prepare(`SELECT * FROM files WHERE held = 1 AND status = 'active' AND instr(path, '/') = 0 ORDER BY id`)
            .all() as DbFile[];
    }
    const like = `${folder.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`;
    return db
        .prepare(`SELECT * FROM files WHERE held = 1 AND status = 'active' AND path LIKE ? ESCAPE '\\' ORDER BY id`)
        .all(like) as DbFile[];
}

/** Every folder with held files, and how many. */
export function getHeldFolders(): { folder: string; count: number }[] {
    const rows = getDb().prepare(`SELECT path FROM files WHERE held = 1 AND status = 'active'`).all() as {
        path: string;
    }[];
    const counts = new Map<string, number>();
    for (const r of rows) {
        const f = folderOf(r.path);
        counts.set(f, (counts.get(f) ?? 0) + 1);
    }
    return [...counts].map(([folder, count]) => ({ folder, count })).sort((a, b) => a.folder.localeCompare(b.folder));
}

/** Releases a folder's held files (the database part; run inside the
 *  finishing step). */
export function releaseHeldIn(folder: string): number {
    const ids = getHeldFiles(folder).map((f) => f.id);
    if (ids.length === 0) return 0;
    getDb()
        .prepare(`UPDATE files SET held = 0 WHERE held = 1 AND id IN (SELECT value FROM json_each(?))`)
        .run(JSON.stringify(ids));
    return ids.length;
}

export function getFolderHoldNew(folder: string): boolean {
    const row = getDb().prepare(`SELECT hold_new FROM folders WHERE path = ?`).get(folder) as
        | { hold_new: number }
        | undefined;
    return row?.hold_new === 1;
}

export function setFolderHoldNew(folder: string, on: boolean): void {
    getDb()
        .prepare(`UPDATE folders SET hold_new = ? WHERE path = ?`)
        .run(on ? 1 : 0, folder);
}

// A folder's cull of its held files, saved (lib/cull's saved shape).
export function loadHeldCull(folder: string): string | null {
    const row = getDb().prepare(`SELECT state FROM held_culls WHERE folder = ?`).get(folder) as
        | { state: string }
        | undefined;
    return row?.state ?? null;
}

export function saveHeldCull(folder: string, state: string): void {
    getDb()
        .prepare(
            `INSERT INTO held_culls (folder, state) VALUES (?, ?)
             ON CONFLICT (folder) DO UPDATE SET state = excluded.state, updated_at = datetime('now')`,
        )
        .run(folder, state);
}

export function clearHeldCull(folder: string): void {
    getDb().prepare(`DELETE FROM held_culls WHERE folder = ?`).run(folder);
}
