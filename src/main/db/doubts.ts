import { getDb } from "./connection";
import { scopeSql } from "./shared";
import type { DbFile } from "./types";
import type { FilterNode } from "../tagFilter";
import { DOUBT_BAR, type Doubt } from "../doubtMath";

// The Model's doubts as a Pass round (doubtMath.ts): of a tag's doubted
// answers, the ones still standing. An answer stands while it's still the
// file's own (a tag set by hand, or a no given by hand or in a pass: what a
// pass can change, so nothing a folder or another tag decides) and it
// hasn't been looked at in a Doubts round since (doubt_checks, while the
// answer and the file are the same).

/** The file has the tag of its own; takes the tag id once. */
const OWN_YES = `
    EXISTS (SELECT 1 FROM file_effective_tags e
            WHERE e.file_id = f.id AND e.tag_id = ? AND e.inherited = 0)`;

/** A no given by hand or in a pass, on a file without the tag, that no
 *  rule gives; takes the tag id three times. */
const OWN_NO = `
    NOT EXISTS (SELECT 1 FROM file_effective_tags e WHERE e.file_id = f.id AND e.tag_id = ?)
    AND EXISTS (SELECT 1 FROM tag_checks c
                WHERE c.file_id = f.id AND c.tag_id = ? AND (c.rejected = 1 OR c.passed = 1))
    AND NOT EXISTS (SELECT 1 FROM file_derived_noes n WHERE n.file_id = f.id AND n.tag_id = ?)`;

/** Not looked at in a Doubts round with this answer (takes the tag id,
 *  then the answer, 1 or 0). */
const UNCHECKED = `
    NOT EXISTS (SELECT 1 FROM doubt_checks k
                WHERE k.file_id = f.id AND k.tag_id = ? AND k.answer = ?
                  AND k.content_hash = f.content_hash)`;

/** Of these doubts, the files still standing in the scope, as the doubts
 *  are ordered (likeliest slip first), from `bar` up; with `side`, only
 *  its answers (the yeses, or the noes). */
export function doubtFiles(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    tagId: number,
    doubts: Doubt[],
    bar: number,
    side?: "yes" | "no",
): DbFile[] {
    const kept = doubts.filter((x) => x.d >= bar && (!side || x.side === side));
    const standing = standingIds(folderPrefixes, filter, tagId, kept);
    const files = new Map<number, DbFile>();
    if (standing.size > 0) {
        const rows = getDb()
            .prepare(`SELECT f.* FROM files f WHERE f.id IN (SELECT value FROM json_each(?))`)
            .all(JSON.stringify([...standing])) as DbFile[];
        for (const f of rows) files.set(f.id, f);
    }
    return kept.flatMap((x) => {
        const f = standing.has(x.fileId) ? files.get(x.fileId) : undefined;
        return f ? [f] : [];
    });
}

/** How many of a tag's doubts still stand in the scope, per level. */
export function doubtCounts(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    tagId: number,
    doubts: Doubt[],
): { strict: number; normal: number; loose: number } {
    const standing = standingIds(folderPrefixes, filter, tagId, doubts);
    const at = (bar: number) => doubts.filter((x) => x.d >= bar && standing.has(x.fileId)).length;
    return { strict: at(DOUBT_BAR.strict), normal: at(DOUBT_BAR.normal), loose: at(DOUBT_BAR.loose) };
}

function standingIds(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    tagId: number,
    doubts: Doubt[],
): Set<number> {
    const out = new Set<number>();
    if (doubts.length === 0) return out;
    const scope = scopeSql(folderPrefixes, filter);
    const db = getDb();
    const side = (which: "yes" | "no") => {
        const ids = doubts.filter((x) => x.side === which).map((x) => x.fileId);
        if (ids.length === 0) return;
        const [answer, answerParams] = which === "yes" ? [OWN_YES, [tagId]] : [OWN_NO, [tagId, tagId, tagId]];
        const rows = db
            .prepare(
                `SELECT f.id FROM files f
                 WHERE ${scope.sql} AND f.id IN (SELECT value FROM json_each(?))
                   AND ${answer} AND ${UNCHECKED}`,
            )
            .all(...scope.params, JSON.stringify(ids), ...answerParams, tagId, which === "yes" ? 1 : 0) as {
            id: number;
        }[];
        for (const r of rows) out.add(r.id);
    };
    side("yes");
    side("no");
    return out;
}

/** A Doubts round's answer given (or kept): the file's own answer for the
 *  tag now is marked looked at. No answer of its own: any mark goes. */
export function markDoubtChecked(fileId: number, tagId: number): void {
    const db = getDb();
    const is = (cond: string, params: number[]) =>
        db.prepare(`SELECT 1 FROM files f WHERE f.id = ? AND ${cond}`).get(fileId, ...params) !== undefined;
    const answer = is(OWN_YES, [tagId]) ? 1 : is(OWN_NO, [tagId, tagId, tagId]) ? 0 : null;
    if (answer === null) {
        db.prepare(`DELETE FROM doubt_checks WHERE file_id = ? AND tag_id = ?`).run(fileId, tagId);
        return;
    }
    db.prepare(
        `INSERT OR REPLACE INTO doubt_checks (file_id, tag_id, answer, content_hash)
         SELECT id, ?, ?, content_hash FROM files WHERE id = ?`,
    ).run(tagId, answer, fileId);
}
