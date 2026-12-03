import { filterSql, type FilterNode } from "../tagFilter";
import { getDb } from "./connection";
import { CONFLICTS_SQL } from "./fileTags";
import { folderScopeSql } from "./files";

// Coverage: per tag, how many files are answered yes or no, over the
// library or a scope.

// Conditions limiting files (alias f) to a scope: folders and/or a tag
// filter, as Sweep and Browse use them. Active files only.
export function scopeSql(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
): { sql: string; params: unknown[] } {
    const conds = [`f.status = 'active'`];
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

// Coverage: for each tag, what's needed to count files settled yes or no,
// over the library or a scope (folders and/or a tag filter). Yes: the file
// has the tag (own or inherited). Firm no: the tag was taken off the
// file (by hand or a batch no), stepped past untagged in a pass, or ruled
// out by its folder. Yes beats no.
export function getTagCoverage(
    folderPrefixes: string[] | null = null,
    filter: FilterNode | null = null,
): {
    files: number;
    tags: {
        tagId: number;
        yes: number;
        firmNo: number;
        conflicts: number;
    }[];
} {
    const db = getDb();
    const scope = scopeSql(folderPrefixes, filter);
    const files = (
        db.prepare(`SELECT COUNT(*) AS n FROM files f WHERE ${scope.sql}`).get(...scope.params) as {
            n: number;
        }
    ).n;
    const yes = db
        .prepare(
            `SELECT e.tag_id AS tagId, COUNT(DISTINCT e.file_id) AS n
             FROM file_effective_tags e
             JOIN files f ON f.id = e.file_id
             WHERE ${scope.sql}
             GROUP BY e.tag_id`,
        )
        .all(...scope.params) as { tagId: number; n: number }[];
    // Untagged firm noes (taken off, a pass, or ruled out by the folder).
    const firm = `SELECT file_id, tag_id FROM tag_checks WHERE rejected = 1 OR passed = 1
                  UNION SELECT file_id, tag_id FROM file_derived_noes`;
    const untagged = (alias: string) => `NOT EXISTS (
        SELECT 1 FROM file_effective_tags e
        WHERE e.file_id = ${alias}.file_id AND e.tag_id = ${alias}.tag_id)`;
    const firmRows = db
        .prepare(
            `SELECT c.tag_id AS tagId, COUNT(*) AS n
             FROM (${firm}) c
             JOIN files f ON f.id = c.file_id
             WHERE ${scope.sql} AND ${untagged("c")}
             GROUP BY c.tag_id`,
        )
        .all(...scope.params) as { tagId: number; n: number }[];
    const conflictBy = new Map(
        (
            db
                .prepare(
                    `SELECT x.tag_id AS tagId, COUNT(DISTINCT x.file_id) AS n
                     FROM (${CONFLICTS_SQL}) x
                     JOIN files f ON f.id = x.file_id
                     WHERE ${scope.sql}
                     GROUP BY x.tag_id`,
                )
                .all(...scope.params) as { tagId: number; n: number }[]
        ).map((r) => [r.tagId, r.n]),
    );
    const yesBy = new Map(yes.map((r) => [r.tagId, r.n]));
    const firmNoBy = new Map(firmRows.map((r) => [r.tagId, r.n]));
    const tagIds = (db.prepare(`SELECT id FROM tags`).all() as { id: number }[]).map(
        (r) => r.id,
    );
    return {
        files,
        tags: tagIds.map((tagId) => ({
            tagId,
            yes: yesBy.get(tagId) ?? 0,
            firmNo: firmNoBy.get(tagId) ?? 0,
            conflicts: conflictBy.get(tagId) ?? 0,
        })),
    };
}
