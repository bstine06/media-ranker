// Sweep pass mode: which files a pass goes through for a tag.
//
// "needs-firm": files without a firm answer for the tag — not tagged (own
// or inherited), not taken off by hand (rejected), not stepped past in a
// pass (passed). "recheck": those plus files answered by hand (own tag,
// own no, pass no): every file whose answer can be changed in a pass, so
// it skips files a rule decides (the tag from the folder or another tag, a
// folder no, a no carried through a link). "all" (full audit): every file
// in scope. "doubts": answers the Model doubts (db/doubts.ts, listed by
// ipc/pass.ts); here it's as "recheck" (a pass can change only those).
// "suggested": unanswered files the Model thinks should have the tag
// (suggestionFiles below); here it's as "needs-firm".
import { getDb, scopeSql } from "./db";
import type { DbFile } from "./db";
import type { FilterNode } from "./tagFilter";
import { DOUBT_BAR, type Suggestion } from "./doubtMath";

export type PassWhich = "needs-firm" | "recheck" | "all" | "model" | "doubts" | "suggested";

// Needs a firm answer for the tag; takes the tag id three times
// (positional). A no from the folder, or implied by another of the file's
// own noes (kitten, when it's a no for cat), is a firm answer too.
const NEEDS_FIRM = `
    NOT EXISTS (SELECT 1 FROM file_effective_tags e
                WHERE e.file_id = f.id AND e.tag_id = ?)
    AND NOT EXISTS (SELECT 1 FROM tag_checks c
                    WHERE c.file_id = f.id AND c.tag_id = ?
                      AND (c.rejected = 1 OR c.passed = 1))
    AND NOT EXISTS (SELECT 1 FROM file_derived_noes n
                    WHERE n.file_id = f.id AND n.tag_id = ?)`;

// Not decided by a rule for the tag (takes the tag id twice): no inherited
// tag (from the folder or another tag) and no folder or carried no.
const NOT_RULED = `
    NOT EXISTS (SELECT 1 FROM file_effective_tags e
                WHERE e.file_id = f.id AND e.tag_id = ? AND e.inherited = 1)
    AND NOT EXISTS (SELECT 1 FROM file_derived_noes n
                    WHERE n.file_id = f.id AND n.tag_id = ?)`;

/** A stretch of a pass: one tag, or a pair (the upper tag optional). A
 *  pair's files are those needing a firm answer for either tag. */
export interface PassSlot {
    tagId: number;
    upperId: number | null;
}

// The files a slot's pass keeps (beyond the scope): needing a firm answer
// for its tag (or either of its pair), or for "recheck" not decided by a
// rule for it (or either). Null for "all": every file.
function needsSql(slot: PassSlot, which: PassWhich = "needs-firm"): { sql: string; params: number[] } | null {
    if (which === "all") return null;
    // A saved model round (they're gone) goes through the unanswered files.
    if (which === "model") which = "needs-firm";
    const [cond, uses] = which === "recheck" || which === "doubts" ? [NOT_RULED, 2] : [NEEDS_FIRM, 3];
    const ids = (id: number) => Array<number>(uses).fill(id);
    if (slot.upperId == null || slot.upperId === slot.tagId) {
        return { sql: cond, params: ids(slot.tagId) };
    }
    return {
        sql: `((${cond}) OR (${cond}))`,
        params: [...ids(slot.tagId), ...ids(slot.upperId)],
    };
}

/** The files a pass goes through for a slot (unordered; the renderer
 *  orders them the way Browse does). */
export function getPassFiles(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    slot: PassSlot,
    which: PassWhich,
): DbFile[] {
    const scope = scopeSql(folderPrefixes, filter);
    const need = needsSql(slot, which);
    if (!need) {
        return getDb()
            .prepare(`SELECT f.* FROM files f WHERE ${scope.sql}`)
            .all(...scope.params) as DbFile[];
    }
    return getDb()
        .prepare(`SELECT f.* FROM files f WHERE ${scope.sql} AND ${need.sql}`)
        .all(...scope.params, ...need.params) as DbFile[];
}

/** How many files a pass would go through for each slot (the lobby's
 *  estimates), in order. */
export function getPassCounts(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    slots: PassSlot[],
    which: PassWhich,
): number[] {
    const db = getDb();
    const scope = scopeSql(folderPrefixes, filter);
    if (which === "all") {
        const n = (
            db.prepare(`SELECT COUNT(*) AS n FROM files f WHERE ${scope.sql}`).get(...scope.params) as {
                n: number;
            }
        ).n;
        return slots.map(() => n);
    }
    return slots.map((slot) => {
        const need = needsSql(slot, which)!;
        return (
            db
                .prepare(`SELECT COUNT(*) AS n FROM files f WHERE ${scope.sql} AND ${need.sql}`)
                .get(...scope.params, ...need.params) as { n: number }
        ).n;
    });
}

/** Of these files (in order), the ones the slot's pass still keeps (see
 *  needsSql): coming back to a tag after a reorder drops what other tags'
 *  work answered or ruled meanwhile (e.g. an implied yes). Order is kept. */
export function prunePassList(slot: PassSlot, fileIds: number[], which: PassWhich = "needs-firm"): number[] {
    const need = needsSql(slot, which);
    if (!need || fileIds.length === 0) return fileIds;
    const stmt = getDb().prepare(
        `SELECT 1 FROM files f WHERE f.id = ? AND f.status = 'active' AND f.held = 0 AND ${need.sql}`,
    );
    return fileIds.filter((id) => stmt.get(id, ...need.params) !== undefined);
}

/** Of these files, the ones a folder rule takes out of the slot's pass: the
 *  folder rules out or gives its tag (or one of its pair; links count) and
 *  the pass no longer keeps the file. None in a full audit. */
export function passFolderRuled(slot: PassSlot, fileIds: number[], which: PassWhich): number[] {
    if (which === "all" || fileIds.length === 0) return [];
    const stmt = getDb().prepare(
        `SELECT 1 FROM file_folder_noes WHERE file_id = @file AND tag_id IN (@a, @b)
         UNION ALL
         SELECT 1 FROM files f JOIN folder_tags ft ON ft.folder_id = f.folder_id
         WHERE f.id = @file AND (
             ft.tag_id IN (@a, @b)
             OR EXISTS (SELECT 1 FROM tag_implied ti
                        WHERE ti.tag_id = ft.tag_id AND ti.implied_id IN (@a, @b)))
         LIMIT 1`,
    );
    const a = slot.tagId;
    const b = slot.upperId ?? slot.tagId;
    const ruled = fileIds.filter((file) => stmt.get({ file, a, b }) !== undefined);
    const keep = new Set(prunePassList(slot, ruled, which));
    return ruled.filter((id) => !keep.has(id));
}

/** A collection's files with no firm answer for the tag, whatever the
 *  pass's own scope (a folder no covers them all). */
export function unansweredInFolder(folderPath: string, tagId: number): DbFile[] {
    return getDb()
        .prepare(
            `SELECT f.* FROM files f JOIN folders d ON d.id = f.folder_id
             WHERE d.path = ? AND f.status = 'active' AND f.held = 0 AND ${NEEDS_FIRM}
             ORDER BY f.filename`,
        )
        .all(folderPath, tagId, tagId, tagId) as DbFile[];
}

/** 3 in a pass: stepped past the file untagged, a firm no. Skipped if the
 *  file has the tag after all (yes wins), its folder already rules the tag
 *  out (that no is the folder's), or it's gone. */
export function setPassNo(fileId: number, tagId: number): void {
    getDb()
        .prepare(
            `INSERT INTO tag_checks (file_id, tag_id, passed)
             SELECT ?, ?, 1
             WHERE EXISTS (SELECT 1 FROM files WHERE id = ?)
               AND EXISTS (SELECT 1 FROM tags WHERE id = ?)
               AND NOT EXISTS (SELECT 1 FROM file_effective_tags e
                               WHERE e.file_id = ? AND e.tag_id = ?)
               AND NOT EXISTS (SELECT 1 FROM file_derived_noes n
                               WHERE n.file_id = ? AND n.tag_id = ?)
             ON CONFLICT (file_id, tag_id)
             DO UPDATE SET passed = 1, updated_at = datetime('now')`,
        )
        .run(fileId, tagId, fileId, tagId, fileId, tagId, fileId, tagId);
}

/** 2 in a pass (skip): no pass no for this file. A hard no (rejected) is
 *  left alone. */
export function clearPassNo(fileId: number, tagId: number): void {
    getDb()
        .prepare(
            `UPDATE tag_checks SET passed = 0, updated_at = datetime('now')
             WHERE file_id = ? AND tag_id = ? AND passed = 1`,
        )
        .run(fileId, tagId);
}

/** Of these files, the ones with a firm no for the tag (and not tagged:
 *  yes wins), and which kind: hard (taken off, or a folder no), pass
 *  (stepped past in a pass), or both. For the run's "no" markers. */
export function getFirmNoes(
    tagId: number,
    fileIds: number[],
): { fileId: number; hard: boolean; pass: boolean }[] {
    if (fileIds.length === 0) return [];
    const rows = getDb()
        .prepare(
            `SELECT c.file_id AS fileId, MAX(c.hard) AS hard, MAX(c.pass) AS pass
             FROM (SELECT file_id, tag_id, rejected AS hard, passed AS pass FROM tag_checks
                   WHERE rejected = 1 OR passed = 1
                   UNION ALL
                   SELECT file_id, tag_id, 1, 0 FROM file_derived_noes) c
             WHERE c.tag_id = ?
               AND c.file_id IN (SELECT value FROM json_each(?))
               AND NOT EXISTS (SELECT 1 FROM file_effective_tags e
                               WHERE e.file_id = c.file_id AND e.tag_id = c.tag_id)
             GROUP BY c.file_id`,
        )
        .all(tagId, JSON.stringify(fileIds)) as { fileId: number; hard: number; pass: number }[];
    return rows.map((r) => ({ fileId: r.fileId, hard: r.hard === 1, pass: r.pass === 1 }));
}

/** Files by id (active ones; order not kept), to rebuild a saved run. */
export function getFilesByIds(fileIds: number[]): DbFile[] {
    if (fileIds.length === 0) return [];
    return getDb()
        .prepare(
            `SELECT f.* FROM files f
             WHERE f.status = 'active' AND f.held = 0 AND f.id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(fileIds)) as DbFile[];
}

// The one unfinished run, saved as JSON (its shape is the renderer's).
export function loadPassRun(): string | null {
    const row = getDb().prepare(`SELECT state FROM pass_run WHERE id = 1`).get() as
        | { state: string }
        | undefined;
    return row?.state ?? null;
}

export function savePassRun(state: string): void {
    getDb()
        .prepare(
            `INSERT INTO pass_run (id, state) VALUES (1, ?)
             ON CONFLICT (id) DO UPDATE SET state = excluded.state, updated_at = datetime('now')`,
        )
        .run(state);
}

export function clearPassRun(): void {
    getDb().prepare(`DELETE FROM pass_run WHERE id = 1`).run();
}

/** The cull round under way (lib/cull: cullToSaved), if any. */
export function loadCullRound(): string | null {
    const row = getDb().prepare(`SELECT state FROM cull_round WHERE id = 1`).get() as { state: string } | undefined;
    return row?.state ?? null;
}

export function saveCullRound(state: string): void {
    getDb()
        .prepare(
            `INSERT INTO cull_round (id, state) VALUES (1, ?)
             ON CONFLICT (id) DO UPDATE SET state = excluded.state, updated_at = datetime('now')`,
        )
        .run(state);
}

export function clearCullRound(): void {
    getDb().prepare(`DELETE FROM cull_round WHERE id = 1`).run();
}

/** A second tag worth answering along with this one (the setup's partner
 *  suggestion): the first of `candidates` (best first) not linked to it
 *  whose unanswered files in the scope are at least half ones this tag
 *  needs too, so pairing never more than doubles the pass. */
export function findPassPartner(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    tagId: number,
    candidates: number[],
): { tagId: number; shared: number } | null {
    const db = getDb();
    const scope = scopeSql(folderPrefixes, filter);
    const files = (
        db.prepare(`SELECT f.id FROM files f WHERE ${scope.sql}`).all(...scope.params) as { id: number }[]
    ).map((r) => r.id);
    // The files with a firm answer for a tag (as in NEEDS_FIRM).
    const answers = db
        .prepare(
            `SELECT file_id FROM file_effective_tags WHERE tag_id = @t
             UNION SELECT file_id FROM tag_checks WHERE tag_id = @t AND (rejected = 1 OR passed = 1)
             UNION SELECT file_id FROM file_derived_noes WHERE tag_id = @t`,
        )
        .pluck();
    const answered = (t: number) => new Set(answers.all({ t }) as number[]);
    const linked = db.prepare(
        `SELECT 1 FROM tag_implied WHERE (tag_id = @a AND implied_id = @b) OR (tag_id = @b AND implied_id = @a)`,
    );
    const mine = answered(tagId);
    const needs = files.filter((id) => !mine.has(id));
    if (needs.length === 0) return null;
    for (const c of candidates) {
        if (c === tagId || linked.get({ a: tagId, b: c })) continue;
        const theirs = answered(c);
        const left = files.reduce((n, id) => n + (theirs.has(id) ? 0 : 1), 0);
        const shared = needs.reduce((n, id) => n + (theirs.has(id) ? 0 : 1), 0);
        if (shared > 0 && shared * 2 >= left) return { tagId: c, shared };
    }
    return null;
}

/** A cull round's candidates: the scope's ranked files, lowest score first
 *  (files never compared have no rank and aren't in it). The round takes as
 *  many from the start as its size asks. */
export function getCullFiles(folderPrefixes: string[] | null, filter: FilterNode | null): DbFile[] {
    const scope = scopeSql(folderPrefixes, filter);
    return getDb()
        .prepare(
            `SELECT f.* FROM files f WHERE ${scope.sql} AND f.comparison_count > 0
             ORDER BY f.elo_score ASC, f.id ASC`,
        )
        .all(...scope.params) as DbFile[];
}

/** Of a tag's suggestions, the files in the scope still without an answer
 *  (as Unanswered), from `bar` up, likeliest first. */
export function suggestionFiles(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    tagId: number,
    suggestions: Suggestion[],
    bar: number,
): DbFile[] {
    const kept = suggestions.filter((x) => x.d >= bar);
    if (kept.length === 0) return [];
    const scope = scopeSql(folderPrefixes, filter);
    const rows = getDb()
        .prepare(
            `SELECT f.* FROM files f
             WHERE ${scope.sql} AND f.id IN (SELECT value FROM json_each(?)) AND ${NEEDS_FIRM}`,
        )
        .all(...scope.params, JSON.stringify(kept.map((x) => x.fileId)), tagId, tagId, tagId) as DbFile[];
    const byId = new Map(rows.map((f) => [f.id, f]));
    return kept.flatMap((x) => byId.get(x.fileId) ?? []);
}

/** How many of a tag's suggestions are still unanswered in the scope, per
 *  level. */
export function suggestionCounts(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    tagId: number,
    suggestions: Suggestion[],
): { strict: number; normal: number; loose: number } {
    const open = suggestionFiles(folderPrefixes, filter, tagId, suggestions, DOUBT_BAR.loose);
    const d = new Map(suggestions.map((x) => [x.fileId, x.d]));
    const at = (bar: number) => open.filter((f) => (d.get(f.id) ?? 0) >= bar).length;
    return { strict: at(DOUBT_BAR.strict), normal: at(DOUBT_BAR.normal), loose: at(DOUBT_BAR.loose) };
}
