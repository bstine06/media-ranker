import { type FilterNode } from "../tagFilter";
import { type DbFile, type DbTag } from "./types";
import { getDb } from "./connection";
import { NOT_FOLDER_NO, dropTagsCoveredByInheritance } from "./rules";
import { tagName } from "./implications";
import { scopeSql } from "./coverage";

// A file's own tags and noes: reading them (own or inherited, and
// conflicts), tagging, untagging, clearing a no.

// A tag on a file's (or folder's) tag list. `inherited`: it comes from the
// folder or is implied by another tag, so it's shown dimmed and can only be
// removed at its source. `inheritedVia`: the tag implying it, when it isn't
// from the folder.
// `conflict`: the file has the tag, but a no disagrees (a hard no while its
// folder gives the tag, or an own tag its folder rules out); says which.
export type FileTag = DbTag & { inherited: boolean; inheritedVia?: string; conflict?: string };

export function getTagsForFile(fileId: number): FileTag[] {
    const db = getDb();
    const rows = db
        .prepare(
            `SELECT t.*, MAX(ft.inherited) AS inherited,
                    MIN(CASE WHEN ft.source > 0 THEN ft.source END) AS source
             FROM tags t
             JOIN file_effective_tags ft ON ft.tag_id = t.id
             WHERE ft.file_id = ?
             GROUP BY t.id`,
        )
        .all(fileId) as (DbTag & { inherited: number; source: number | null })[];
    // For implied tags: the file's own or folder tag that implies it.
    const via = new Map(
        (
            db
                .prepare(
                    `SELECT ti.implied_id AS id, MIN(t.name) AS name
                     FROM tag_implied ti
                     JOIN tags t ON t.id = ti.tag_id
                     WHERE ti.tag_id IN (
                         SELECT tag_id FROM file_tags WHERE file_id = ?
                         UNION
                         SELECT fo.tag_id FROM files f
                         JOIN folder_tags fo ON fo.folder_id = f.folder_id
                         WHERE f.id = ?
                     )
                     GROUP BY ti.implied_id`,
                )
                .all(fileId, fileId) as { id: number; name: string }[]
        ).map((r) => [r.id, r.name]),
    );
    const conflicts = conflictsForFile(fileId);
    return rows.map(({ source, ...r }) => ({
        ...r,
        inherited: r.inherited === 1,
        ...(source === 2 && via.has(r.id) ? { inheritedVia: via.get(r.id) } : {}),
        ...(conflicts.has(r.id) ? { conflict: conflicts.get(r.id) } : {}),
    }));
}

// SQL (alias c = a tag_checks row): its file's folder gives it the tag.
export const FOLDER_GIVES = `EXISTS (
    SELECT 1 FROM files cf JOIN folder_tags fo ON fo.folder_id = cf.folder_id
    WHERE cf.id = c.file_id
      AND (fo.tag_id = c.tag_id OR EXISTS (
          SELECT 1 FROM tag_implied ti
          WHERE ti.tag_id = fo.tag_id AND ti.implied_id = c.tag_id)))`;

// Conflicts, as (file_id, tag_id) pairs: a hard no on a tag the file's
// folder gives it (a batch no can't take that off), or a tag the file has
// from its own tags that its folder rules out (after a move kept it, or a
// tag link added later). `kind` 1 / 2 respectively.
export const CONFLICTS_SQL = `
    SELECT c.file_id, c.tag_id, 1 AS kind,
           (SELECT cf.folder_id FROM files cf WHERE cf.id = c.file_id) AS folder_id
    FROM tag_checks c
    WHERE c.rejected = 1 AND ${FOLDER_GIVES}
    UNION
    SELECT n.file_id, n.tag_id, 2, n.folder_id FROM file_folder_noes n
    WHERE EXISTS (SELECT 1 FROM file_effective_tags e
                  WHERE e.file_id = n.file_id AND e.tag_id = n.tag_id)`;

function conflictsForFile(fileId: number): Map<number, string> {
    const rows = getDb()
        .prepare(
            `SELECT x.tag_id, x.kind, fo.name AS folder
             FROM (${CONFLICTS_SQL}) x
             LEFT JOIN folders fo ON fo.id = x.folder_id
             WHERE x.file_id = ?`,
        )
        .all(fileId) as { tag_id: number; kind: number; folder: string | null }[];
    const out = new Map<number, string>();
    for (const r of rows) {
        out.set(
            r.tag_id,
            r.kind === 1
                ? "Conflict: marked as no, but it comes from the folder"
                : `Conflict: not allowed in ${r.folder ?? "its folder"}`,
        );
    }
    return out;
}

/** A no shown on a file: its own (hard and/or from a pass, removable) or
 *  from its folder (`folder`; `via`: the folder no it follows from when
 *  the tag implies it). Tags the file has aren't listed (yes wins). */
export type FileNo = DbTag & {
    hard: boolean;
    pass: boolean;
    folder?: string;
    via?: string;
    /** Implied by the file's own no for this tag (kitten: the no for cat). */
    impliedBy?: string;
};

export function getNoesForFile(fileId: number): FileNo[] {
    const db = getDb();
    const has = `NOT EXISTS (SELECT 1 FROM file_effective_tags e
                             WHERE e.file_id = ? AND e.tag_id = t.id)`;
    const own = db
        .prepare(
            `SELECT t.*, c.rejected AS hard, c.passed AS pass FROM tag_checks c
             JOIN tags t ON t.id = c.tag_id
             WHERE c.file_id = ? AND (c.rejected = 1 OR c.passed = 1) AND ${has}`,
        )
        .all(fileId, fileId) as (DbTag & { hard: number; pass: number })[];
    const fromFolder = db
        .prepare(
            `SELECT t.*, fo.name AS folder, MIN(CASE WHEN n.no_tag_id != n.tag_id
                                                 THEN nt.name END) AS via,
                    MAX(n.no_tag_id = n.tag_id) AS direct
             FROM file_folder_noes n
             JOIN tags t ON t.id = n.tag_id
             JOIN tags nt ON nt.id = n.no_tag_id
             JOIN folders fo ON fo.id = n.folder_id
             WHERE n.file_id = ? AND ${has}
             GROUP BY t.id`,
        )
        .all(fileId, fileId) as (DbTag & { folder: string; via: string | null; direct: number })[];
    const implied = db
        .prepare(
            `SELECT t.*, MIN(nt.name) AS impliedBy
             FROM file_implied_noes n
             JOIN tags t ON t.id = n.tag_id
             JOIN tags nt ON nt.id = n.no_tag_id
             WHERE n.file_id = ? AND ${has}
             GROUP BY t.id`,
        )
        .all(fileId, fileId) as (DbTag & { impliedBy: string })[];
    const byId = new Map<number, FileNo>();
    for (const r of own) byId.set(r.id, { ...r, hard: r.hard === 1, pass: r.pass === 1 });
    for (const r of implied) {
        const prev = byId.get(r.id);
        byId.set(r.id, prev ? { ...prev, impliedBy: r.impliedBy } : { ...r, hard: false, pass: false });
    }
    for (const { via, direct, ...r } of fromFolder) {
        const prev = byId.get(r.id);
        const extra = { folder: r.folder, ...(direct ? {} : via ? { via } : {}) };
        byId.set(r.id, prev ? { ...prev, ...extra } : { ...r, hard: false, pass: false, ...extra });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Removing a no from a file (× in file view): no answer for that tag any
// more (hard no and pass no go). Noes from the folder are removed there.
export function clearFileNo(fileId: number, tagId: number): void {
    getDb().prepare(`DELETE FROM tag_checks WHERE file_id = ? AND tag_id = ?`).run(fileId, tagId);
}


/** Files with a conflict for a tag (in a scope), and why. */
export function getConflictFiles(
    tagId: number,
    folderPrefixes: string[] | null = null,
    filter: FilterNode | null = null,
): (DbFile & { reason: string })[] {
    const scope = scopeSql(folderPrefixes, filter);
    const rows = getDb()
        .prepare(
            `SELECT f.*, MIN(x.kind) AS kind, MIN(fo.name) AS folderName
             FROM (${CONFLICTS_SQL}) x
             JOIN files f ON f.id = x.file_id
             LEFT JOIN folders fo ON fo.id = x.folder_id
             WHERE x.tag_id = ? AND ${scope.sql}
             GROUP BY f.id
             ORDER BY f.path`,
        )
        .all(tagId, ...scope.params) as (DbFile & { kind: number; folderName: string | null })[];
    const tag = tagName(tagId) ?? "?";
    // Names marked for the renderer: "tag", «folder».
    const where = (name: string | null) => (name ? `«${name}»` : "its folder");
    return rows.map(({ kind, folderName, ...f }) => ({
        ...f,
        reason:
            kind === 1
                ? `Marked as no for "${tag}", but ${where(folderName)} gives it`
                : `Has "${tag}", but it's not allowed in ${where(folderName)}`,
    }));
}

// No-op when the file already inherits the tag, or its folder rules the
// tag out (a folder no). Tags the new one implies
// become inherited, so the file's own copies of them go.
export function addTagToFile(fileId: number, tagId: number): void {
    const db = getDb();
    db.transaction(() => {
        db.prepare(
            `INSERT OR IGNORE INTO file_tags (file_id, tag_id)
             SELECT @fileId, @tagId
             WHERE NOT EXISTS (
                 SELECT 1 FROM files f
                 JOIN folder_tags fo ON fo.folder_id = f.folder_id
                 LEFT JOIN tag_implied ti ON ti.tag_id = fo.tag_id
                 WHERE f.id = @fileId AND @tagId IN (fo.tag_id, ti.implied_id)
             )
             AND NOT EXISTS (
                 SELECT 1 FROM file_tags b
                 JOIN tag_implied ti ON ti.tag_id = b.tag_id
                 WHERE b.file_id = @fileId AND ti.implied_id = @tagId
             )
             AND NOT EXISTS (
                 SELECT 1 FROM file_folder_noes n
                 WHERE n.file_id = @fileId AND n.tag_id = @tagId
             )`,
        ).run({ fileId, tagId });
        // The file now has the tag (and what it implies): its own noes on
        // those go, so it never holds a yes and a no for the same thing
        // (tagging kitten clears a no for cat). Only
        // these tags: older conflicts elsewhere on the file are left.
        db.prepare(
            `UPDATE tag_checks SET rejected = 0, passed = 0, updated_at = datetime('now')
             WHERE file_id = @fileId AND (rejected = 1 OR passed = 1)
               AND (tag_id = @tagId OR tag_id IN (SELECT implied_id FROM tag_implied WHERE tag_id = @tagId))
               AND EXISTS (SELECT 1 FROM file_effective_tags e
                           WHERE e.file_id = @fileId AND e.tag_id = tag_checks.tag_id)`,
        ).run({ fileId, tagId });
        dropTagsCoveredByInheritance({ fileId });
    })();
}

// Removes the file's own copy of a tag (inherited tags can't be removed
// here). Taking a tag off is a deliberate "no", so it's recorded as one.
export function removeTagFromFile(fileId: number, tagId: number): void {
    const db = getDb();
    db.transaction(() => {
        const { changes } = db
            .prepare(`DELETE FROM file_tags WHERE file_id = ? AND tag_id = ?`)
            .run(fileId, tagId);
        if (changes > 0) {
            db.prepare(
                `INSERT INTO tag_checks (file_id, tag_id, rejected)
                 SELECT ?, ?, 1 WHERE ${NOT_FOLDER_NO}
                 ON CONFLICT (file_id, tag_id)
                 DO UPDATE SET rejected = 1, updated_at = datetime('now')`,
            ).run(fileId, tagId, fileId, tagId);
        }
    })();
}
