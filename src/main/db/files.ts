import { join } from "path";
import { statSync } from "fs";
import { filterSql, type FilterNode } from "../tagFilter";
import { type DbFile } from "./types";
import { getDb } from "./connection";
import { dropTagsCoveredByInheritance } from "./rules";

// Files: adding and finding them, paths and folders, status (missing,
// cleanup), rotation and crop.

// Ids of files passing a tag filter (see tagFilter.ts), any status.
export function getFileIdsByFilter(tree: FilterNode | null): number[] {
    const filter = filterSql(tree);
    if (!filter) return [];
    const rows = getDb()
        .prepare(`SELECT f.id FROM files f WHERE ${filter.sql}`)
        .all(...filter.params) as { id: number }[];
    return rows.map((r) => r.id);
}

// ── File queries ─────────────────────────────────────────────────────────────

export function upsertFile(
    file: Omit<
        DbFile,
        "id" | "elo_score" | "comparison_count" | "score_sd" | "settled" | "date_indexed" | "rotation" | "crop" | "format"
    >,
): DbFile {
    const db = getDb();
    const existing = db
        .prepare(`SELECT * FROM files WHERE content_hash = ?`)
        .get(file.content_hash) as DbFile | undefined;

    if (existing) {
        if (
            existing.path !== file.path ||
            existing.filename !== file.filename ||
            existing.mtime !== file.mtime ||
            existing.size !== file.size ||
            existing.status !== file.status ||
            existing.folder_id !== file.folder_id
        ) {
            db.prepare(
                `UPDATE files
                 SET path = ?, filename = ?, mtime = ?, size = ?,
                     status = ?, missing_since = ?, folder_id = ?
                 WHERE content_hash = ?`,
            ).run(
                file.path,
                file.filename,
                file.mtime,
                file.size,
                file.status,
                file.missing_since,
                file.folder_id,
                file.content_hash,
            );
        }

        // It may have moved into a folder that now gives it some tags.
        dropTagsCoveredByInheritance({ fileId: existing.id });

        return { ...existing, ...file };
    }

    const result = db
        .prepare(
            `INSERT INTO files (content_hash, path, filename, media_type, mtime, size, folder_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
            file.content_hash,
            file.path,
            file.filename,
            file.media_type,
            file.mtime,
            file.size,
            file.folder_id,
        );

    const inserted = db
        .prepare(`SELECT * FROM files WHERE id = ?`)
        .get(result.lastInsertRowid) as DbFile;

    return inserted;
}

/** Adds a quarter turn counter-clockwise to a file's rotation setting
 *  (wraps at 4). Returns the fresh record. */
export function addFileTurn(fileId: number): DbFile | undefined {
    const db = getDb();
    db.prepare(`UPDATE files SET rotation = (rotation + 1) % 4 WHERE id = ?`).run(fileId);
    return db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as DbFile | undefined;
}

/** Sets a file's edits (Edit mode's Done). Returns the fresh record. */
export function setFileEdits(
    fileId: number,
    edits: { rotation: number; crop: string | null; format: string | null },
): DbFile | undefined {
    const db = getDb();
    db.prepare(`UPDATE files SET rotation = ?, crop = ?, format = ? WHERE id = ?`).run(
        ((Math.round(edits.rotation) % 4) + 4) % 4,
        edits.crop,
        edits.format,
        fileId,
    );
    return db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as DbFile | undefined;
}

export function getFileByPath(relativePath: string): DbFile | undefined {
    return getDb()
        .prepare(`SELECT * FROM files WHERE path = ? AND status = 'active'`)
        .get(relativePath) as DbFile | undefined;
}

export function getFileById(fileId: number): DbFile | undefined {
    return getDb()
        .prepare(`SELECT * FROM files WHERE id = ?`)
        .get(fileId) as DbFile | undefined;
}

export function getFileByPathAny(relativePath: string): DbFile | undefined {
    return getDb()
        .prepare(`SELECT * FROM files WHERE path = ?`)
        .get(relativePath) as DbFile | undefined;
}

export function getFileByHashAny(hash: string): DbFile | undefined {
    return getDb()
        .prepare(`SELECT * FROM files WHERE content_hash = ?`)
        .get(hash) as DbFile | undefined;
}

export function getAllFiles(): DbFile[] {
    return getDb()
        .prepare(`SELECT * FROM files ORDER BY elo_score DESC`)
        .all() as DbFile[];
}

// Files sitting directly in the library folder (not in any subfolder).
export function getRootFiles(): DbFile[] {
    return getDb()
        .prepare(
            `SELECT * FROM files WHERE status = 'active' AND instr(path, '/') = 0
             ORDER BY elo_score DESC`,
        )
        .all() as DbFile[];
}

export function countRootFiles(): number {
    return (
        getDb()
            .prepare(
                `SELECT COUNT(*) AS n FROM files WHERE status = 'active' AND instr(path, '/') = 0`,
            )
            .get() as { n: number }
    ).n;
}

export function getAllActiveFiles(): DbFile[] {
    return getDb()
        .prepare(
            `SELECT * FROM files WHERE status = 'active' ORDER BY elo_score DESC`,
        )
        .all() as DbFile[];
}

// LIKE pattern matching everything inside a folder (not sibling folders that
// merely share a name prefix, e.g. "cats" must not match "cats2/…").
// Use with `ESCAPE '\\'`.
export function folderLikePattern(folderRelPath: string): string {
    const escaped = folderRelPath.replace(/[\\%_]/g, (c) => `\\${c}`);
    return `${escaped}/%`;
}

/** The collection selection as a WHERE condition on `f.path`: null = all
 *  collections (no condition), [] = none selected (matches nothing). ""
 *  is Unsorted: files directly in the library folder. */
export function folderScopeSql(
    folderPrefixes: string[] | null,
): { sql: string; params: string[] } | null {
    if (folderPrefixes === null) return null;
    if (folderPrefixes.length === 0) return { sql: "0", params: [] };
    const folders = folderPrefixes.filter((p) => p !== "");
    const conds = folders.map(() => "f.path LIKE ? ESCAPE '\\'");
    if (folders.length < folderPrefixes.length) conds.push("f.path NOT LIKE '%/%'");
    return { sql: `(${conds.join(" OR ")})`, params: folders.map(folderLikePattern) };
}

export function getFilesByFolder(folderRelPath: string): DbFile[] {
    return getDb()
        .prepare(
            `SELECT * FROM files WHERE path LIKE ? ESCAPE '\\' AND status = 'active' ORDER BY elo_score DESC`,
        )
        .all(
            folderLikePattern(folderRelPath),
        ) as DbFile[];
}

export function getFilesByPathPrefix(prefix: string): DbFile[] {
    return getDb()
        .prepare(
            `SELECT * FROM files
             WHERE (path = ? OR path LIKE ? ESCAPE '\\') AND status = 'active'`,
        )
        .all(prefix, folderLikePattern(prefix)) as DbFile[];
}

export function renameFolderPaths(oldPrefix: string, newPrefix: string): void {
    const db = getDb();
    db.transaction(() => {
        db.prepare(
            `UPDATE files
             SET path = ? || substr(path, ?)
             WHERE path = ? OR path LIKE ? ESCAPE '\\'`,
        ).run(
            newPrefix,
            oldPrefix.length + 1,
            oldPrefix,
            folderLikePattern(oldPrefix),
        );
    })();
}

export function updateFileFolderAndPath(
    hash: string,
    newRelativePath: string,
    newFilename: string,
    mtime: number,
    folderId: number | null,
): void {
    getDb()
        .prepare(
            `UPDATE files SET path = ?, filename = ?, mtime = ?, folder_id = ? WHERE content_hash = ?`,
        )
        .run(newRelativePath, newFilename, mtime, folderId, hash);
    const moved = getFileByHashAny(hash);
    if (moved) dropTagsCoveredByInheritance({ fileId: moved.id });
}

// ── File status + cleanup ────────────────────────────────────────────────────

export function setFileStatus(
    hash: string,
    status: "active" | "missing",
): void {
    getDb()
        .prepare(
            `UPDATE files
             SET status = ?,
                 missing_since = CASE WHEN ? = 'missing' THEN datetime('now') ELSE NULL END
             WHERE content_hash = ?`,
        )
        .run(status, status, hash);
}

export function markFileMissing(relativePath: string): void {
    getDb()
        .prepare(
            `UPDATE files
             SET status = 'missing', missing_since = datetime('now')
             WHERE path = ? AND status = 'active'`,
        )
        .run(relativePath);
}

export function markFileMissingById(fileId: number): void {
    getDb()
        .prepare(
            `UPDATE files
             SET status = 'missing', missing_since = datetime('now')
             WHERE id = ? AND status = 'active'`,
        )
        .run(fileId);
}

export function getMissingFiles(): DbFile[] {
    return getDb()
        .prepare(`SELECT * FROM files WHERE status = 'missing'`)
        .all() as DbFile[];
}

export function countMissingFiles(): number {
    return (
        getDb()
            .prepare(`SELECT COUNT(*) AS n FROM files WHERE status = 'missing'`)
            .get() as { n: number }
    ).n;
}

/**
 * Forgets files that are no longer in the library. Their tags and every
 * comparison they were in go with them (ON DELETE CASCADE), but the picks
 * stay as evidence for the files they were against (kept_comparisons).
 * A file put back afterwards is indexed as new.
 */
export function deleteMissingFiles(): number {
    const db = getDb();
    return db.transaction(() => {
        db.exec(
            `INSERT OR IGNORE INTO kept_comparisons (id, winner_id, loser_id, outside, weight)
             SELECT id, winner_id, loser_id, outside, weight FROM comparisons
             WHERE winner_id IN (SELECT id FROM files WHERE status = 'missing')
                OR loser_id IN (SELECT id FROM files WHERE status = 'missing')`,
        );
        return db.prepare(`DELETE FROM files WHERE status = 'missing'`).run().changes;
    })();
}

export function reconcileMissingFiles(rootPath: string): void {
    const active = getDb()
        .prepare(`SELECT * FROM files WHERE status = 'active'`)
        .all() as DbFile[];

    for (const file of active) {
        const absPath = join(rootPath, file.path);
        try {
            statSync(absPath);
        } catch {
            markFileMissing(file.path);
        }
    }
}
