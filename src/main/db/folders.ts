import { basename } from "path";
import { type DbFolder, type DbFolderMetadata, type DbMetadataField } from "./types";
import { getDb } from "./connection";
import { folderLikePattern } from "./files";

// Collections (top-level folders): their rows, pictures and metadata.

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

export function getFolderByPath(path: string): DbFolder | undefined {
    return getDb().prepare(`SELECT * FROM folders WHERE path = ?`).get(path) as
        | DbFolder
        | undefined;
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
// metadata and profile image go with them (cascade).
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

// ── Folder metadata queries ──────────────────────────────────────────────────

export function setFolderMetadata(
    folderId: number,
    fieldId: number,
    value: string,
): void {
    getDb()
        .prepare(
            `INSERT INTO folder_metadata (folder_id, field_id, value) VALUES (?, ?, ?)
             ON CONFLICT(folder_id, field_id) DO UPDATE SET value = excluded.value`,
        )
        .run(folderId, fieldId, value);
}

export function getFolderMetadata(
    folderId: number,
): (DbFolderMetadata & { field_name: string; field_type: string })[] {
    return getDb()
        .prepare(
            `SELECT fm.*, mf.name AS field_name, mf.type AS field_type
             FROM folder_metadata fm
             JOIN metadata_fields mf ON mf.id = fm.field_id
             WHERE fm.folder_id = ?`,
        )
        .all(folderId) as (DbFolderMetadata & {
        field_name: string;
        field_type: string;
    })[];
}

export function deleteFolderMetadata(folderId: number, fieldId: number): void {
    getDb()
        .prepare(
            `DELETE FROM folder_metadata WHERE folder_id = ? AND field_id = ?`,
        )
        .run(folderId, fieldId);
}

// ── Metadata field queries ───────────────────────────────────────────────────

export function upsertMetadataField(
    name: string,
    type: DbMetadataField["type"],
): DbMetadataField {
    const db = getDb();
    db.prepare(
        `INSERT INTO metadata_fields (name, type) VALUES (?, ?)
         ON CONFLICT(name) DO UPDATE SET type = excluded.type`,
    ).run(name, type);
    return db
        .prepare(`SELECT * FROM metadata_fields WHERE name = ?`)
        .get(name) as DbMetadataField;
}

export function getAllMetadataFields(): DbMetadataField[] {
    return getDb()
        .prepare(`SELECT * FROM metadata_fields ORDER BY name`)
        .all() as DbMetadataField[];
}

// Path-based wrappers for IPC layer
export function getFolderMetadataByPath(
    folderPath: string,
): { key: string; value: string; type: string }[] {
    const folder = getFolderByPath(folderPath);
    if (!folder) return [];
    return getFolderMetadata(folder.id).map((f) => ({
        key: f.field_name,
        value: f.value,
        type: f.field_type,
    }));
}

export function setFolderMetadataField(
    folderPath: string,
    key: string,
    value: string,
    type: DbMetadataField["type"] = "string",
): void {
    const folder = upsertFolder(folderPath, basename(folderPath));
    const field = upsertMetadataField(key, type);
    setFolderMetadata(folder.id, field.id, value);
}

export function deleteFolderMetadataField(
    folderPath: string,
    key: string,
): void {
    const folder = getFolderByPath(folderPath);
    if (!folder) return;
    const field = getDb()
        .prepare(`SELECT * FROM metadata_fields WHERE name = ?`)
        .get(key) as DbMetadataField | undefined;
    if (!field) return;
    deleteFolderMetadata(folder.id, field.id);
}

export function getAllMetadataFieldNames(): string[] {
    return getAllMetadataFields().map((f) => f.name);
}

export function setFolderProfileImageByPath(
    folderPath: string,
    hash: string | null,
): void {
    const folder = getFolderByPath(folderPath);
    if (!folder) return;
    setFolderProfileImage(folder.id, hash);
}
