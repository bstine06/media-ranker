import { filterSql, type FilterNode } from "../tagFilter";
import { type DbFolder, type DbTag } from "./types";
import { getDb } from "./connection";

// Small pieces the other db files share: SQL fragments, simple lookups,
// the folder-rule checks. Imports only connection and types, so nothing
// above it can loop back (see test/db-imports.test.ts).

// SQL guard for writing a file's own no (params: file id, tag id): skipped
// when the file already has that no from elsewhere (its folder, or another
// of its own noes through a link).
export const NOT_FOLDER_NO = `NOT EXISTS (SELECT 1 FROM file_derived_noes n
                                    WHERE n.file_id = ? AND n.tag_id = ?)`;

export function getFolderByPath(path: string): DbFolder | undefined {
    return getDb().prepare(`SELECT * FROM folders WHERE path = ?`).get(path) as
        | DbFolder
        | undefined;
}

// A folder that says both "has X" and "not Y" where X is Y or implies it
// can't be resolved, so it's never allowed. The first such clash (in one
// folder, or anywhere), for the error message.
export function folderContradiction(
    folderId?: number,
): { folder: string; yes: string; no: string } | undefined {
    return getDb()
        .prepare(
            `SELECT fo.name AS folder, ty.name AS yes, tn.name AS no
             FROM folder_tags y
             JOIN folder_noes n ON n.folder_id = y.folder_id
             JOIN folders fo ON fo.id = y.folder_id
             JOIN tags ty ON ty.id = y.tag_id
             JOIN tags tn ON tn.id = n.tag_id
             WHERE (y.tag_id = n.tag_id OR EXISTS (
                       SELECT 1 FROM tag_implied ti
                       WHERE ti.tag_id = y.tag_id AND ti.implied_id = n.tag_id))
               ${folderId != null ? "AND y.folder_id = ?" : ""}
             LIMIT 1`,
        )
        .get(...(folderId != null ? [folderId] : [])) as
        | { folder: string; yes: string; no: string }
        | undefined;
}

// Names are marked for the renderer (InlineRefs RichText): "tag", «folder».
export function contradictionMessage(c: { folder: string; yes: string; no: string }): string {
    return c.yes === c.no
        ? `«${c.folder}» can't both have "${c.yes}" and not have it.`
        : `«${c.folder}» has "${c.yes}", which means "${c.no}", and "${c.no}" is not allowed there. Remove "${c.yes}" from the folder first.`;
}

/** Thrown inside a transaction to roll it back with a message. */
export class RuleError extends Error {}

/** One file a pending change touches, for the confirm's file list: the
 *  own tags it loses and the noes cleared on it (tag names). */
export interface AffectedFile {
    fileId: number;
    loses: string[];
    cleared: string[];
}

// Active files only, each once, tag names sorted.
export function affectedFiles(
    loses: { file_id: number; tag_id: number }[],
    cleared: { file_id: number; tag_id: number }[] = [],
): AffectedFile[] {
    const active = getDb().prepare(`SELECT 1 FROM files WHERE id = ? AND status = 'active' AND held = 0`);
    const byFile = new Map<number, AffectedFile>();
    const add = (rows: { file_id: number; tag_id: number }[], key: "loses" | "cleared") => {
        for (const r of rows) {
            let f = byFile.get(r.file_id);
            if (!f) {
                if (!active.get(r.file_id)) continue;
                f = { fileId: r.file_id, loses: [], cleared: [] };
                byFile.set(r.file_id, f);
            }
            const name = tagName(r.tag_id) ?? "?";
            if (!f[key].includes(name)) f[key].push(name);
        }
    };
    add(loses, "loses");
    add(cleared, "cleared");
    for (const f of byFile.values()) {
        f.loses.sort();
        f.cleared.sort();
    }
    return [...byFile.values()];
}

export function summarizeRemoved(gone: { file_id: number; tag_id: number }[]): {
    removed: { name: string; files: number }[];
    files: number;
} {
    const byTag = new Map<number, number>();
    for (const r of gone) byTag.set(r.tag_id, (byTag.get(r.tag_id) ?? 0) + 1);
    const removed = [...byTag].map(([id, files]) => ({ name: tagName(id) ?? "?", files }));
    removed.sort((a, b) => b.files - a.files || a.name.localeCompare(b.name));
    return { removed, files: new Set(gone.map((r) => r.file_id)).size };
}


// Tag names are lowercased and trimmed, with single spaces inside ("Big  Cat "
// is "big cat"): the tag pointer's search takes two spaces in a row as a pick.
export function normalizeTagName(name: string): string {
    return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function getTagByName(name: string): DbTag | undefined {
    return getDb()
        .prepare(`SELECT * FROM tags WHERE name = ?`)
        .get(normalizeTagName(name)) as DbTag | undefined;
}

// "kitten" implies "cat": anything tagged kitten inherits cat (see
// file_effective_tags and dropTagsCoveredByInheritance).

export interface TagImplication {
    tag_id: number;
    implies_id: number;
}

export function getTagImplications(): TagImplication[] {
    return getDb()
        .prepare(`SELECT tag_id, implies_id FROM tag_implications`)
        .all() as TagImplication[];
}

export function tagName(id: number): string | undefined {
    return (
        getDb().prepare(`SELECT name FROM tags WHERE id = ?`).get(id) as
            | { name: string }
            | undefined
    )?.name;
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

// Conditions limiting files (alias f) to a scope: folders and/or a tag
// filter, as Sweep and Browse use them. Active files only.
export function scopeSql(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
): { sql: string; params: unknown[] } {
    const conds = [`f.status = 'active' AND f.held = 0`];
    const params: unknown[] = [];
    const inFolders = folderScopeSql(folderPrefixes);
    if (inFolders) {
        conds.push(inFolders.sql);
        params.push(...inFolders.params);
    }
    const tagFilter = filterSql(filter);
    if (tagFilter) {
        conds.push(tagFilter.sql);
        params.push(...tagFilter.params);
    }
    return { sql: conds.join(" AND "), params };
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
