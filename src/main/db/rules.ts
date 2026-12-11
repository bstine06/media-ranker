import { type DbTag } from "./types";
import { getDb } from "./connection";
import {
    FOLDER_GIVES,
    RuleError,
    affectedFiles,
    contradictionMessage,
    folderContradiction,
    getFolderByPath,
    getTagByName,
    summarizeRemoved,
    type AffectedFile,
} from "./shared";
import { dropTagsCoveredByInheritance } from "./inheritance";
import { type FileTag } from "./fileTags";

// Folder rules: folder tags and folder noes, what they do to the files
// inside, and moving a file between folders.

// ── Folder tag queries ───────────────────────────────────────────────────────

// A folder's tags: its own, then the ones they imply (`inherited`, with
// `inheritedVia` naming an own tag that implies it).
export function getTagsForFolder(folderId: number): FileTag[] {
    const db = getDb();
    const own = db
        .prepare(
            `SELECT t.* FROM tags t
             JOIN folder_tags ft ON ft.tag_id = t.id
             WHERE ft.folder_id = ?`,
        )
        .all(folderId) as DbTag[];
    const implied = db
        .prepare(
            `SELECT t.*, MIN(via.name) AS inheritedVia FROM folder_tags fo
             JOIN tag_implied ti ON ti.tag_id = fo.tag_id
             JOIN tags t ON t.id = ti.implied_id
             JOIN tags via ON via.id = fo.tag_id
             WHERE fo.folder_id = ?
               AND ti.implied_id NOT IN (SELECT tag_id FROM folder_tags WHERE folder_id = ?)
             GROUP BY t.id`,
        )
        .all(folderId, folderId) as (DbTag & { inheritedVia: string })[];
    return [
        ...own.map((t) => ({ ...t, inherited: false })),
        ...implied.map((t) => ({ ...t, inherited: true })),
    ];
}

export type FolderRuleResult = { ok: true } | { ok: false; error: string };

// Adding a folder tag swaps out a folder no for the same tag. No-op when
// the folder's other tags already imply it. Files in the folder now inherit
// the tag (and whatever it implies), so their own copies go.
export function addTagToFolder(folderId: number, tagId: number): FolderRuleResult {
    const db = getDb();
    try {
        db.transaction(() => {
            db.prepare(`DELETE FROM folder_noes WHERE folder_id = ? AND tag_id = ?`).run(
                folderId,
                tagId,
            );
            db.prepare(
                `INSERT OR IGNORE INTO folder_tags (folder_id, tag_id)
                 SELECT ?, ?
                 WHERE NOT EXISTS (
                     SELECT 1 FROM folder_tags fo
                     JOIN tag_implied ti ON ti.tag_id = fo.tag_id
                     WHERE fo.folder_id = ? AND ti.implied_id = ?
                 )`,
            ).run(folderId, tagId, folderId, tagId);
            const clash = folderContradiction(folderId);
            if (clash) throw new RuleError(contradictionMessage(clash));
            dropTagsCoveredByInheritance({ folderId });
            clearNoesUnderFolderTag(folderId, tagId);
        })();
    } catch (err) {
        if (err instanceof RuleError) return { ok: false, error: err.message };
        throw err;
    }
    return { ok: true };
}

// SQL (alias c = a tag_checks row): the tag (the 1st parameter) is c's
// tag or implies it.
const GIVES_C_TAG = `(c.tag_id = ? OR EXISTS (
    SELECT 1 FROM tag_implied ti WHERE ti.tag_id = ? AND ti.implied_id = c.tag_id))`;

// A new folder tag wins over its files' own noes: a hard no or pass no on
// it (or a tag it implies) is cleared. Only on a
// deliberate act the user confirmed, so no conflict is left behind. Noes
// under the folder's other tags are left alone.
function clearNoesUnderFolderTag(folderId: number, tagId: number): void {
    getDb()
        .prepare(
            `UPDATE tag_checks AS c SET rejected = 0, passed = 0, updated_at = datetime('now')
             WHERE (c.rejected = 1 OR c.passed = 1)
               AND c.file_id IN (SELECT id FROM files WHERE folder_id = ?)
               AND ${GIVES_C_TAG}`,
        )
        .run(folderId, tagId, tagId);
}

/** What adding a folder tag would clear, for the confirm: files in the
 *  folder marked no for the tag (or a tag it implies). */
export interface FolderTagPreview {
    /** It replaces the folder's no for the same tag. */
    swap: boolean;
    /** Noes cleared, per tag. */
    cleared: { name: string; files: number }[];
    /** Active files losing at least one no (count, and some names). */
    files: number;
    names: string[];
    affected: AffectedFile[];
}

// Found by adding it and rolling back, like previewFolderNo.
export function previewFolderTag(
    folderId: number,
    tagId: number,
): FolderTagPreview | { error: string } {
    const db = getDb();
    const swap = !!db
        .prepare(`SELECT 1 FROM folder_noes WHERE folder_id = ? AND tag_id = ?`)
        .get(folderId, tagId);
    db.exec("SAVEPOINT preview_folder_tag");
    try {
        db.prepare(`DELETE FROM folder_noes WHERE folder_id = ? AND tag_id = ?`).run(folderId, tagId);
        db.prepare(`INSERT OR IGNORE INTO folder_tags (folder_id, tag_id) VALUES (?, ?)`).run(
            folderId,
            tagId,
        );
        const clash = folderContradiction(folderId);
        if (clash) return { error: contradictionMessage(clash) };
        const rows = db
            .prepare(
                `SELECT c.file_id, c.tag_id, f.filename FROM tag_checks c
                 JOIN files f ON f.id = c.file_id
                 WHERE f.folder_id = ? AND f.status = 'active' AND f.held = 0
                   AND (c.rejected = 1 OR c.passed = 1) AND ${GIVES_C_TAG}
                 ORDER BY f.filename`,
            )
            .all(folderId, tagId, tagId) as { file_id: number; tag_id: number; filename: string }[];
        const { removed, files } = summarizeRemoved(rows);
        const names = [...new Map(rows.map((r) => [r.file_id, r.filename])).values()];
        return {
            swap,
            cleared: removed,
            files,
            names: names.slice(0, 20),
            affected: affectedFiles([], rows),
        };
    } finally {
        db.exec("ROLLBACK TO preview_folder_tag");
        db.exec("RELEASE preview_folder_tag");
    }
}

export function removeTagFromFolder(folderId: number, tagId: number): void {
    getDb()
        .prepare(`DELETE FROM folder_tags WHERE folder_id = ? AND tag_id = ?`)
        .run(folderId, tagId);
}

// ── Folder noes ──────────────────────────────────────────────────────────────

/** The folder's noes (not the tags they rule out through implications). */
export function getNoesForFolder(folderId: number): DbTag[] {
    return getDb()
        .prepare(
            `SELECT t.* FROM tags t JOIN folder_noes n ON n.tag_id = t.id
             WHERE n.folder_id = ? ORDER BY t.name`,
        )
        .all(folderId) as DbTag[];
}

// The folder's noes win over its files' own tags: an own tag the folder
// rules out (directly, or because it implies a ruled-out tag) is deleted.
// No hard no is left behind: the folder rule is the no. Only called on a
// deliberate act (adding a folder no, a move the user confirmed), never
// as a side effect, so nothing disappears unseen.
function enforceFolderNoes(scope: { fileId?: number; folderId?: number }): void {
    const where =
        scope.fileId != null
            ? { sql: "file_tags.file_id = ?", params: [scope.fileId] }
            : {
                  sql: "file_tags.file_id IN (SELECT id FROM files WHERE folder_id = ?)",
                  params: [scope.folderId],
              };
    getDb()
        .prepare(
            `DELETE FROM file_tags
             WHERE ${where.sql}
               AND EXISTS (SELECT 1 FROM file_folder_noes n
                           WHERE n.file_id = file_tags.file_id AND n.tag_id = file_tags.tag_id)`,
        )
        .run(...where.params);
}

/** What adding a folder no would take off files, for the confirm. */
export interface FolderNoPreview {
    /** It replaces the folder's tag of the same name. */
    swap: boolean;
    /** Own tags removed, per tag (active files). */
    removed: { name: string; files: number }[];
    /** Active files losing at least one tag. */
    files: number;
    affected: AffectedFile[];
}

function applyFolderNo(folderId: number, tagId: number): void {
    const db = getDb();
    db.prepare(`DELETE FROM folder_tags WHERE folder_id = ? AND tag_id = ?`).run(folderId, tagId);
    db.prepare(`INSERT OR IGNORE INTO folder_noes (folder_id, tag_id) VALUES (?, ?)`).run(
        folderId,
        tagId,
    );
    const clash = folderContradiction(folderId);
    if (clash) throw new RuleError(contradictionMessage(clash));
    enforceFolderNoes({ folderId });
    dropTagsCoveredByInheritance({ folderId });
}

// Found by making the change and rolling it back, so it can't disagree with
// what actually happens.
export function previewFolderNo(
    folderId: number,
    tagId: number,
): FolderNoPreview | { error: string } {
    const db = getDb();
    const ownTags = () =>
        db
            .prepare(
                `SELECT ft.file_id, ft.tag_id FROM file_tags ft
                 JOIN files f ON f.id = ft.file_id
                 WHERE f.folder_id = ? AND f.status = 'active' AND f.held = 0`,
            )
            .all(folderId) as { file_id: number; tag_id: number }[];
    const swap = !!db
        .prepare(`SELECT 1 FROM folder_tags WHERE folder_id = ? AND tag_id = ?`)
        .get(folderId, tagId);
    const before = ownTags();
    let after = before;
    db.exec("SAVEPOINT preview_folder_no");
    try {
        applyFolderNo(folderId, tagId);
        after = ownTags();
    } catch (err) {
        if (err instanceof RuleError) return { error: err.message };
        throw err;
    } finally {
        db.exec("ROLLBACK TO preview_folder_no");
        db.exec("RELEASE preview_folder_no");
    }
    const kept = new Set(after.map((r) => `${r.file_id}:${r.tag_id}`));
    const gone = before.filter((r) => !kept.has(`${r.file_id}:${r.tag_id}`));
    return { swap, ...summarizeRemoved(gone), affected: affectedFiles(gone) };
}

// Adding a folder no swaps out the folder's tag of the same name, and takes
// the tags it rules out off the folder's files. Refused when the folder's
// other tags would contradict it.
export function addFolderNo(folderId: number, tagId: number): FolderRuleResult {
    const db = getDb();
    try {
        db.transaction(() => applyFolderNo(folderId, tagId))();
    } catch (err) {
        if (err instanceof RuleError) return { ok: false, error: err.message };
        throw err;
    }
    return { ok: true };
}

export function removeFolderNo(folderId: number, tagId: number): void {
    getDb()
        .prepare(`DELETE FROM folder_noes WHERE folder_id = ? AND tag_id = ?`)
        .run(folderId, tagId);
}

/** Own tags of this file that a folder's noes rule out (names). */
export function tagsRuledOutByFolder(fileId: number, folderId: number): string[] {
    return (
        getDb()
            .prepare(
                `SELECT DISTINCT t.name FROM file_tags ft
                 JOIN tags t ON t.id = ft.tag_id
                 WHERE ft.file_id = ?
                   AND (ft.tag_id IN (SELECT tag_id FROM folder_noes WHERE folder_id = ?)
                        OR EXISTS (SELECT 1 FROM tag_implied ti
                                   JOIN folder_noes n ON n.tag_id = ti.implied_id
                                   WHERE n.folder_id = ? AND ti.tag_id = ft.tag_id))
                 ORDER BY t.name`,
            )
            .all(fileId, folderId, folderId) as { name: string }[]
    ).map((r) => r.name);
}

// A file's own noes (hard or pass) on tags a folder gives (as a folder tag,
// or one a folder tag implies): moving it there would clear them.
export function noesGivenByFolder(fileId: number, folderId: number): string[] {
    return (
        getDb()
            .prepare(
                `SELECT DISTINCT t.name FROM tag_checks c
                 JOIN tags t ON t.id = c.tag_id
                 WHERE c.file_id = ? AND (c.rejected = 1 OR c.passed = 1)
                   AND EXISTS (
                       SELECT 1 FROM folder_tags fo
                       WHERE fo.folder_id = ?
                         AND (fo.tag_id = c.tag_id OR EXISTS (
                             SELECT 1 FROM tag_implied ti
                             WHERE ti.tag_id = fo.tag_id AND ti.implied_id = c.tag_id)))
                 ORDER BY t.name`,
            )
            .all(fileId, folderId) as { name: string }[]
    ).map((r) => r.name);
}

export function getTagsForFolderByPath(folderPath: string): FileTag[] {
    const folder = getFolderByPath(folderPath);
    if (!folder) return [];
    return getTagsForFolder(folder.id);
}

export function removeTagFromFolderByPath(
    folderPath: string,
    tagName: string,
): void {
    const folder = getFolderByPath(folderPath);
    if (!folder) return;
    const tag = getTagByName(tagName);
    if (!tag) return;
    removeTagFromFolder(folder.id, tag.id);
}

// Move a tracked file to a new path/folder in one go (used for in-app moves;
// the watcher is told to ignore the filesystem events). It now inherits the
// new folder's tags, and loses the old one's. `enforceNoes`: the user
// confirmed the new folder's rules winning: own tags its noes rule out come
// off, and own noes on tags it gives are cleared.
// Otherwise they stay (and show as a conflict).
export function moveFileRecord(
    fileId: number,
    newRelativePath: string,
    newFilename: string,
    folderId: number | null,
    enforceNoes = false,
): void {
    const db = getDb();
    db.transaction(() => {
        db.prepare(
            `UPDATE files SET path = ?, filename = ?, folder_id = ? WHERE id = ?`,
        ).run(newRelativePath, newFilename, folderId, fileId);
        dropTagsCoveredByInheritance({ fileId });
        if (enforceNoes) {
            enforceFolderNoes({ fileId });
            db.prepare(
                `UPDATE tag_checks AS c SET rejected = 0, passed = 0, updated_at = datetime('now')
                 WHERE c.file_id = ? AND (c.rejected = 1 OR c.passed = 1) AND ${FOLDER_GIVES}`,
            ).run(fileId);
        }
    })();
}
