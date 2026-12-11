import { getDb } from "./connection";
import { affectedFiles, summarizeRemoved, tagName, type AffectedFile } from "./shared";
import { dropTagsCoveredByInheritance, rebuildTagImplied } from "./inheritance";

// Tag links (kitten → cat): adding, removing, previewing.

export type TagImplicationResult = { ok: true } | { ok: false; error: string };

// Why `tagId` can't imply `impliesId`, or null if it can.
function implicationError(tagId: number, impliesId: number): string | null {
    const tag = tagName(tagId);
    const implies = tagName(impliesId);
    if (tag === undefined || implies === undefined) return "That tag no longer exists.";
    if (tagId === impliesId) return "A tag can't imply itself.";
    const circular = getDb()
        .prepare(`SELECT 1 FROM tag_implied WHERE tag_id = ? AND implied_id = ?`)
        .get(impliesId, tagId);
    if (circular) {
        return `"${implies}" already implies "${tag}", so "${tag}" can't imply "${implies}".`;
    }
    return null;
}

function linkTags(tagId: number, impliesId: number): void {
    getDb()
        .prepare(
            `INSERT OR IGNORE INTO tag_implications (tag_id, implies_id) VALUES (?, ?)`,
        )
        .run(tagId, impliesId);
    rebuildTagImplied();
    dropTagsCoveredByInheritance();
}

function unlinkTags(tagId: number, impliesId: number): void {
    getDb()
        .prepare(`DELETE FROM tag_implications WHERE tag_id = ? AND implies_id = ?`)
        .run(tagId, impliesId);
    rebuildTagImplied();
}

// What a new link clashes with, worked out as it's applied. The link wins
// over folder rules it contradicts, and folder rules win over files:
//  (i)   a folder whose tag now implies one of its noes: that no comes off;
//  (ii)  a file's own no (hard or pass) on a tag it now inherits (from its
//        folder, or through a link from its own tags): the no is cleared;
//  (iii) a file's own tag its folder's no now rules out: the tag comes off.
// Only what the link newly causes is touched: older conflicts (files moved
// in Finder) stay as they are.
interface LinkClashes {
    folderNoes: { folder: string; path: string; tag: string }[];
    noesCleared: { file_id: number; tag_id: number }[];
    tagsRemoved: { file_id: number; tag_id: number }[];
}

function linkWithRules(tagId: number, impliesId: number): LinkClashes {
    const db = getDb();
    const pairs = (sql: string) =>
        db.prepare(sql).all() as { file_id: number; tag_id: number }[];
    // Own noes on tags the file inherits (its folder's, or linked from its
    // own or its folder's tags).
    const noesUnderFolderTags = () =>
        pairs(
            `SELECT c.file_id, c.tag_id FROM tag_checks c
             WHERE (c.rejected = 1 OR c.passed = 1)
               AND EXISTS (SELECT 1 FROM file_effective_tags e
                           WHERE e.file_id = c.file_id AND e.tag_id = c.tag_id AND e.inherited = 1)`,
        );
    const ruledOutOwnTags = () =>
        pairs(
            `SELECT DISTINCT ft.file_id, ft.tag_id FROM file_tags ft
             JOIN file_folder_noes n ON n.file_id = ft.file_id AND n.tag_id = ft.tag_id`,
        );
    const key = (r: { file_id: number; tag_id: number }) => `${r.file_id}:${r.tag_id}`;
    const noesBefore = new Set(noesUnderFolderTags().map(key));
    const tagsBefore = new Set(ruledOutOwnTags().map(key));

    linkTags(tagId, impliesId);

    // (i) The folder's own contradictions: its no gives way.
    const contradictions = db
        .prepare(
            `SELECT DISTINCT n.folder_id, n.tag_id, fo.name AS folder, fo.path, t.name AS tag
             FROM folder_tags y
             JOIN folder_noes n ON n.folder_id = y.folder_id
             JOIN folders fo ON fo.id = n.folder_id
             JOIN tags t ON t.id = n.tag_id
             WHERE y.tag_id = n.tag_id OR EXISTS (
                 SELECT 1 FROM tag_implied ti
                 WHERE ti.tag_id = y.tag_id AND ti.implied_id = n.tag_id)
             ORDER BY fo.name, t.name`,
        )
        .all() as {
        folder_id: number;
        tag_id: number;
        folder: string;
        path: string;
        tag: string;
    }[];
    const dropNo = db.prepare(`DELETE FROM folder_noes WHERE folder_id = ? AND tag_id = ?`);
    for (const c of contradictions) dropNo.run(c.folder_id, c.tag_id);

    // (ii) Files' noes under what they now inherit.
    const noesCleared = noesUnderFolderTags().filter((r) => !noesBefore.has(key(r)));
    const clear = db.prepare(
        `UPDATE tag_checks SET rejected = 0, passed = 0, updated_at = datetime('now')
         WHERE file_id = ? AND tag_id = ?`,
    );
    for (const r of noesCleared) clear.run(r.file_id, r.tag_id);

    // (iii) Files' own tags their folder now rules out.
    const tagsRemoved = ruledOutOwnTags().filter((r) => !tagsBefore.has(key(r)));
    const del = db.prepare(`DELETE FROM file_tags WHERE file_id = ? AND tag_id = ?`);
    for (const r of tagsRemoved) del.run(r.file_id, r.tag_id);

    return {
        folderNoes: contradictions.map(({ folder, path, tag }) => ({ folder, path, tag })),
        noesCleared,
        tagsRemoved,
    };
}

// The confirm said what the link clears (see linkWithRules), so it's
// never refused for a clash.
export function addTagImplication(
    tagId: number,
    impliesId: number,
): TagImplicationResult {
    const error = implicationError(tagId, impliesId);
    if (error) return { ok: false, error };
    const db = getDb();
    db.transaction(() => linkWithRules(tagId, impliesId))();
    return { ok: true };
}

export function removeTagImplication(tagId: number, impliesId: number): void {
    const db = getDb();
    db.transaction(() => unlinkTags(tagId, impliesId))();
}

// What adding (or removing) a link would do, for the confirm dialog. Found
// by making the change and rolling it back, so it can't disagree with what
// actually happens.
export interface TagImplicationPreview {
    /** Active files that gain the implied tag (negative: lose it). */
    files: number;
    /** Active files whose own copy becomes inherited (adding only). */
    convertedFiles: number;
    /** Folders whose own copy becomes inherited (adding only). */
    convertedFolders: number;
    /** Folder noes taken off because the folder's tags now imply them. */
    folderNoes: { folder: string; path: string; tag: string }[];
    /** Files' noes cleared because their folder now gives the tag. */
    noesCleared: { name: string; files: number }[];
    noesClearedFiles: number;
    /** Files' own tags taken off because their folder now rules them out. */
    tagsRemoved: { name: string; files: number }[];
    tagsRemovedFiles: number;
    affected: AffectedFile[];
}

export function previewTagImplication(
    tagId: number,
    impliesId: number,
    action: "add" | "remove",
): TagImplicationPreview | { error: string } {
    if (action === "add") {
        const error = implicationError(tagId, impliesId);
        if (error) return { error };
    }
    const db = getDb();
    const count = (sql: string): number =>
        (db.prepare(sql).get(impliesId) as { n: number }).n;
    const measure = () => ({
        files: count(
            `SELECT COUNT(DISTINCT e.file_id) AS n FROM file_effective_tags e
             JOIN files f ON f.id = e.file_id
             WHERE e.tag_id = ? AND f.status = 'active' AND f.held = 0`,
        ),
        ownFiles: count(
            `SELECT COUNT(*) AS n FROM file_tags ft
             JOIN files f ON f.id = ft.file_id
             WHERE ft.tag_id = ? AND f.status = 'active' AND f.held = 0`,
        ),
        ownFolders: count(`SELECT COUNT(*) AS n FROM folder_tags WHERE tag_id = ?`),
    });
    const active = (rows: { file_id: number; tag_id: number }[]) => {
        const ok = db.prepare(`SELECT 1 FROM files WHERE id = ? AND status = 'active' AND held = 0`);
        return rows.filter((r) => ok.get(r.file_id));
    };
    const before = measure();
    let after = before;
    let clashes: LinkClashes = { folderNoes: [], noesCleared: [], tagsRemoved: [] };
    db.exec("SAVEPOINT preview_tag_implication");
    try {
        if (action === "add") clashes = linkWithRules(tagId, impliesId);
        else unlinkTags(tagId, impliesId);
        after = measure();
        clashes = {
            folderNoes: clashes.folderNoes,
            noesCleared: active(clashes.noesCleared),
            tagsRemoved: active(clashes.tagsRemoved),
        };
    } finally {
        db.exec("ROLLBACK TO preview_tag_implication");
        db.exec("RELEASE preview_tag_implication");
    }
    const noes = summarizeRemoved(clashes.noesCleared);
    const tags = summarizeRemoved(clashes.tagsRemoved);
    return {
        files: after.files - before.files,
        convertedFiles: before.ownFiles - after.ownFiles,
        convertedFolders: before.ownFolders - after.ownFolders,
        folderNoes: clashes.folderNoes,
        noesCleared: noes.removed,
        noesClearedFiles: noes.files,
        tagsRemoved: tags.removed,
        tagsRemovedFiles: tags.files,
        affected: affectedFiles(clashes.tagsRemoved, clashes.noesCleared),
    };
}
