// ── Hearts and skips ────────────────────────────────────────────────────────
//
// A heart (S anywhere, or a click in Sweep) means "place this one properly":
// the file goes in Compare's queue, which Compare works through before its
// usual picks. It leaves the queue once it has had 3 picks since the heart
// and is settled (placed), and stays out even if it falls out of settled
// later. Hearting it again (even when settled) puts it back. Files hearted
// in more sessions go first.
//
// A skip is Sweep's time on screen without a heart, weighted by the share of
// the screen the file took up. Sweep's feed shows files with little of it
// first. Neither changes a score: scores are Compare's picks alone.

import { getDb, folderScopeSql } from "./db";
import type { DbFile } from "./db";
import { filterSql, type FilterNode } from "./tagFilter";
import { getRandomFile } from "./random";

/** This app session (a heart in a new one counts again). */
const SESSION = new Date().toISOString();
/** Picks a hearted file gets after its heart before it can leave. */
export const HEART_PICKS = 3;
/** And this many picks since the heart place it however unsure it still
 *  is: the very top files settle slowly (they beat nearly everything, which
 *  says little), and the queue shouldn't hang on them. */
export const HEART_MAX_PICKS = 12;

/** SQL (files f, hearts h): it has been placed (it's out for good, but
 *  may not be marked yet). */
const PLACED = `((f.comparison_count >= h.base_count + ${HEART_PICKS} AND f.settled = 1)
    OR f.comparison_count >= h.base_count + ${HEART_MAX_PICKS})`;
/** SQL (files f, hearts h): the file is still waiting to be placed. */
const WAITING = `(h.placed = 0 AND NOT ${PLACED})`;

/** Marks the files placed since the last call; returns them. Called with
 *  each Compare pick (inside its undo step), so a file that settles stays
 *  out of the queue however its score moves after. */
export function markPlaced(): number[] {
    const db = getDb();
    const ids = (
        db
            .prepare(`SELECT h.file_id AS id FROM hearts h JOIN files f ON f.id = h.file_id WHERE h.placed = 0 AND ${PLACED}`)
            .all() as { id: number }[]
    ).map((r) => r.id);
    const mark = db.prepare(`UPDATE hearts SET placed = 1 WHERE file_id = ?`);
    for (const id of ids) mark.run(id);
    return ids;
}

/** Hearts a file. Returns false when nothing changed (already waiting,
 *  hearted earlier this session). */
export function heartFile(fileId: number): boolean {
    const db = getDb();
    const file = db.prepare(`SELECT comparison_count, settled FROM files WHERE id = ? AND status = 'active' AND held = 0`).get(fileId) as
        | Pick<DbFile, "comparison_count" | "settled">
        | undefined;
    if (!file) return false;
    const row = db.prepare(`SELECT base_count, last_session, placed FROM hearts WHERE file_id = ?`).get(fileId) as
        | { base_count: number; last_session: string; placed: number }
        | undefined;
    if (!row) {
        db.prepare(`INSERT INTO hearts (file_id, base_count, sessions, last_session) VALUES (?, ?, 1, ?)`).run(
            fileId,
            file.comparison_count,
            SESSION,
        );
        return true;
    }
    const done = file.comparison_count - row.base_count;
    const waiting = !row.placed && !((done >= HEART_PICKS && file.settled) || done >= HEART_MAX_PICKS);
    const newSession = row.last_session !== SESSION;
    if (waiting && !newSession) return false;
    if (waiting) {
        db.prepare(`UPDATE hearts SET sessions = sessions + 1, last_session = ? WHERE file_id = ?`).run(SESSION, fileId);
    } else {
        // Placed already: back in the queue, with 3 fresh picks to come.
        db.prepare(
            `UPDATE hearts SET base_count = ?, placed = 0, hearted_at = datetime('now'), last_session = ?,
                 sessions = sessions + ? WHERE file_id = ?`,
        ).run(file.comparison_count, SESSION, newSession ? 1 : 0, fileId);
    }
    return true;
}

export interface QueuedFile {
    file: DbFile;
    sessions: number;
}

/** The files waiting to be placed among these (a Compare pool), first to
 *  place first: hearted in the most sessions, then the oldest heart. */
export function heartQueue(folderPrefixes: string[] | null, filter: FilterNode | null): QueuedFile[] {
    const conds = [`f.status = 'active' AND f.held = 0`, WAITING];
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
    const rows = getDb()
        .prepare(
            `SELECT f.*, h.sessions AS heart_sessions FROM files f JOIN hearts h ON h.file_id = f.id
             WHERE ${conds.join(" AND ")}
             ORDER BY h.sessions DESC, h.hearted_at ASC, f.id ASC`,
        )
        .all(...params) as (DbFile & { heart_sessions: number })[];
    return rows.map(({ heart_sessions, ...file }) => ({ file: file as DbFile, sessions: heart_sessions }));
}

/** Stamped files waiting for Compare, by collection (folder id; null:
 *  Unsorted). */
export function waitingByFolder(): Map<number | null, number> {
    const rows = getDb()
        .prepare(
            `SELECT f.folder_id AS folder, COUNT(*) AS n FROM files f JOIN hearts h ON h.file_id = f.id
             WHERE f.status = 'active' AND f.held = 0 AND ${WAITING} GROUP BY f.folder_id`,
        )
        .all() as { folder: number | null; n: number }[];
    return new Map(rows.map((r) => [r.folder, r.n]));
}

/** Sweep: adds skips (weighted seconds) to files. Deleted files are skipped. */
export function addSweepSkips(entries: { fileId: number; weight: number }[]): void {
    const db = getDb();
    const upsert = db.prepare(
        `INSERT INTO sweep_skips (file_id, weight)
         SELECT @fileId, @weight WHERE EXISTS (SELECT 1 FROM files WHERE id = @fileId)
         ON CONFLICT (file_id) DO UPDATE SET weight = weight + excluded.weight, updated_at = datetime('now')`,
    );
    db.transaction(() => {
        for (const { fileId, weight } of entries) {
            if (weight > 0) upsert.run({ fileId, weight });
        }
    })();
}

/** Skip weight (about seconds of a full screen) at which a file comes up
 *  about a third as often as one never shown (a quarter at twice that). */
const SKIP_HALF = 6;
/** Even the most skipped files come back now and then. */
const MIN_CHANCE = 0.03;
/** Settled files (placed already) come up rarely. */
const SETTLED_CHANCE = 0.15;

/**
 * Sweep's next file. `plain` (the overlay hidden: a slideshow): any file at
 * random. Otherwise files with little time on screen come first, heavily
 * skipped ones come back now and then, and settled ones rarely.
 */
export function getSweepFile(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    excludeIds: number[],
    plain: boolean,
): DbFile | null {
    if (plain) return getRandomFile(folderPrefixes, filter, excludeIds);
    const db = getDb();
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
    const rows = db
        .prepare(
            `SELECT f.id, f.settled, COALESCE(s.weight, 0) AS skip FROM files f
             LEFT JOIN sweep_skips s ON s.file_id = f.id
             WHERE ${conds.join(" AND ")}`,
        )
        .all(...params) as { id: number; settled: number; skip: number }[];
    const exclude = new Set(excludeIds);
    let total = 0;
    const chances: [number, number][] = [];
    for (const r of rows) {
        if (exclude.has(r.id)) continue;
        let chance = Math.max(MIN_CHANCE, 1 / (1 + r.skip / SKIP_HALF) ** 1.5);
        if (r.settled) chance *= SETTLED_CHANCE;
        total += chance;
        chances.push([r.id, chance]);
    }
    if (chances.length === 0) return null;
    let at = Math.random() * total;
    let id = chances[chances.length - 1][0];
    for (const [fid, chance] of chances) {
        at -= chance;
        if (at <= 0) {
            id = fid;
            break;
        }
    }
    return (db.prepare(`SELECT * FROM files WHERE id = ?`).get(id) as DbFile | undefined) ?? null;
}
