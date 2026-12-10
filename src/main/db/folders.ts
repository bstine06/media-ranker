import { basename } from "path";
import { type DbFolder } from "./types";
import { getDb } from "./connection";
import { folderLikePattern, getFolderByPath } from "./shared";

// Collections (top-level folders): their rows and pictures. (Their fields:
// collectionFields.ts.)

// Every file belongs to its top-level folder ("cats/kittens/a.jpg" is in
// "cats"); files in the library root belong to none. Fixes any folder_id
// that disagrees, e.g. after a subfolder was moved between folders in Finder.
export function normalizeFolderIds(): void {
    const topFolder = `(
        SELECT fo.id FROM folders fo
        WHERE instr(files.path, '/') > 0
          AND fo.path = substr(files.path, 1, instr(files.path, '/') - 1)
    )`;
    getDb()
        .prepare(
            `UPDATE files SET folder_id = ${topFolder}
             WHERE folder_id IS NOT ${topFolder}`,
        )
        .run();
}

// ── Folder queries ───────────────────────────────────────────────────────────

export function upsertFolder(path: string, name: string): DbFolder {
    const db = getDb();
    db.prepare(
        `INSERT INTO folders (path, name) VALUES (?, ?)
         ON CONFLICT(path) DO UPDATE SET name = excluded.name`,
    ).run(path, name);
    return db
        .prepare(`SELECT * FROM folders WHERE path = ?`)
        .get(path) as DbFolder;
}

export function setFolderProfileImage(
    folderId: number,
    hash: string | null,
): void {
    getDb()
        .prepare(`UPDATE folders SET profile_image_hash = ? WHERE id = ?`)
        .run(hash, folderId);
}

// A deleted folder's rows, and any left for its subfolders: its tags,
// field values and profile image go with them (cascade).
export function deleteFolderTree(path: string): void {
    getDb()
        .prepare(`DELETE FROM folders WHERE path = ? OR path LIKE ? ESCAPE '\\'`)
        .run(path, folderLikePattern(path));
}

export function renameFolderPath(oldPath: string, newPath: string): void {
    const db = getDb();
    db.transaction(() => {
        // Folder rows outlive their directory (so tags survive a folder being
        // moved out and back). A leftover row at the new path belongs to a
        // folder that's gone; the renamed folder replaces it.
        db.prepare(`DELETE FROM folders WHERE path = ? AND path != ?`).run(
            newPath,
            oldPath,
        );
        db.prepare(`UPDATE folders SET path = ?, name = ? WHERE path = ?`).run(
            newPath,
            basename(newPath),
            oldPath,
        );
    })();
}

export function setFolderProfileImageByPath(
    folderPath: string,
    hash: string | null,
): void {
    const folder = getFolderByPath(folderPath);
    if (!folder) return;
    setFolderProfileImage(folder.id, hash);
}
