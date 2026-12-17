import { type FilterNode } from "../tagFilter";
import { countWeb, type WebCounts } from "../tagWebMath";
import { getDb } from "./connection";
import { scopeSql } from "./shared";

// Stats → Tags: the answers in a selection, counted for the tag web
// (tagWebMath.ts). Yes and firm no as in coverage.ts.

export type TagWebData = WebCounts & {
    /** Direct implications (drawn as arrows). */
    implications: { from: number; to: number }[];
    /** Every pair linked by a rule, chains included (kitten → animal): always
     *  together, so kept out of the lines. */
    ruled: { from: number; to: number }[];
};

export function getTagWeb(folderPrefixes: string[] | null, filter: FilterNode | null): TagWebData {
    const db = getDb();
    const scope = scopeSql(folderPrefixes, filter);
    const fileIds = (
        db.prepare(`SELECT f.id FROM files f WHERE ${scope.sql}`).all(...scope.params) as { id: number }[]
    ).map((r) => r.id);
    const yes = db
        .prepare(
            `SELECT DISTINCT e.file_id AS fileId, e.tag_id AS tagId
             FROM file_effective_tags e
             JOIN files f ON f.id = e.file_id
             WHERE ${scope.sql}`,
        )
        .all(...scope.params) as { fileId: number; tagId: number }[];
    const no = db
        .prepare(
            `SELECT c.file_id AS fileId, c.tag_id AS tagId
             FROM (SELECT file_id, tag_id FROM tag_checks WHERE rejected = 1 OR passed = 1
                   UNION SELECT file_id, tag_id FROM file_derived_noes) c
             JOIN files f ON f.id = c.file_id
             WHERE ${scope.sql}`,
        )
        .all(...scope.params) as { fileId: number; tagId: number }[];
    // Not meant for full coverage: off itself or in an off category.
    const off = new Set(
        (
            db
                .prepare(
                    `SELECT t.id FROM tags t LEFT JOIN tag_categories c ON c.id = t.category_id
                     WHERE t.sweep = 0 OR c.sweep = 0`,
                )
                .all() as { id: number }[]
        ).map((r) => r.id),
    );
    const implications = db
        .prepare(`SELECT tag_id AS "from", implies_id AS "to" FROM tag_implications`)
        .all() as { from: number; to: number }[];
    const ruled = db
        .prepare(`SELECT tag_id AS "from", implied_id AS "to" FROM tag_implied`)
        .all() as { from: number; to: number }[];
    return { ...countWeb(fileIds, yes, no, off), implications, ruled };
}
