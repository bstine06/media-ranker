import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach } from "vitest";
import { initDb, closeDb, getDb, upsertFile, upsertFolder, upsertTag, normalizeFolderIds } from "../src/main/db";
import type { DbFile } from "../src/main/db";

const made: string[] = [];

afterEach(() => {
    closeDb();
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh, empty library in a temp folder (removed after the test). */
export function newLibrary(): string {
    const dir = mkdtempSync(join(tmpdir(), "unfuck-test-"));
    made.push(dir);
    initDb(dir);
    return dir;
}

let n = 0;

/** A file at `path` ("cats/a.jpg" is in collection "cats", made if needed). */
export function addFile(path: string, media_type: DbFile["media_type"] = "photo"): DbFile {
    const top = path.includes("/") ? path.slice(0, path.indexOf("/")) : null;
    const folder = top ? upsertFolder(top, top) : null;
    const file = upsertFile({
        content_hash: `hash-${++n}-${path}`,
        path,
        filename: path.slice(path.lastIndexOf("/") + 1),
        media_type,
        mtime: 0,
        size: 1,
        status: "active",
        missing_since: null,
        folder_id: folder?.id ?? null,
    });
    normalizeFolderIds();
    return file;
}

export const tag = (name: string): number => upsertTag(name).id;

export const folderId = (path: string): number => upsertFolder(path, path).id;

export const fileRow = (id: number): DbFile =>
    getDb().prepare(`SELECT * FROM files WHERE id = ?`).get(id) as DbFile;

/** Every row of a table, for comparing whole states. */
export const rows = (table: string): unknown[] =>
    getDb().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
