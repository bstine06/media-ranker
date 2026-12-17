import { getDb } from "./connection";
import { addTagToFile } from "./fileTags";

// What the model reads and keeps in the library: duplicates set
// aside, search "not this" marks and history, tag moments and answers.

/** The Model's duplicates: every pair in these files is set aside. */
export function ignoreDuplicates(fileIds: number[]): void {
    const ids = [...new Set(fileIds)].sort((x, y) => x - y);
    const add = getDb().prepare(`INSERT OR IGNORE INTO duplicate_ignores (a, b) VALUES (?, ?)`);
    getDb().transaction(() => {
        for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) add.run(ids[i], ids[j]);
    })();
}

/** Pairs set aside, as "a:b" (a < b). */
export function getDuplicateIgnores(): string[] {
    return (getDb().prepare(`SELECT a, b FROM duplicate_ignores`).all() as { a: number; b: number }[]).map(
        (r) => `${r.a}:${r.b}`,
    );
}

// ── Search "not this" marks and history ──

/** Search words as marks are kept by: lower case, spaces evened. */
export const searchKey = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

/** Files marked "not this" for a search, newest first; files gone from the
 *  library left out. */
export function getSearchNoes(text: string): number[] {
    return (getDb()
        .prepare(
            `SELECT m.file_id AS fileId FROM search_marks m JOIN files f ON f.id = m.file_id
             WHERE m.query = ? AND m.kind = 'no' AND f.status = 'active' AND f.held = 0 ORDER BY m.at DESC`,
        )
        .all(searchKey(text)) as { fileId: number }[]).map((r) => r.fileId);
}

/** Marks a file "not this" for a search, or takes the mark off. */
export function setSearchNo(text: string, fileId: number, on: boolean): void {
    const db = getDb();
    if (on) {
        db.prepare(
            `INSERT INTO search_marks (query, file_id, kind, at) VALUES (?, ?, 'no', ?)
             ON CONFLICT (query, file_id) DO UPDATE SET kind = excluded.kind, at = excluded.at`,
        ).run(searchKey(text), fileId, Date.now());
    } else db.prepare(`DELETE FROM search_marks WHERE query = ? AND file_id = ?`).run(searchKey(text), fileId);
}

/** Kept: the most recent searches; older ones go. */
const HISTORY_KEEP = 50;

export function recordSearch(text: string): void {
    const clean = text.trim().replace(/\s+/g, " ");
    if (!clean) return;
    const db = getDb();
    db.prepare(
        `INSERT INTO search_history (query, text, at) VALUES (?, ?, ?)
         ON CONFLICT (query) DO UPDATE SET text = excluded.text, at = excluded.at`,
    ).run(searchKey(clean), clean, Date.now());
    db.prepare(
        `DELETE FROM search_history WHERE query NOT IN (SELECT query FROM search_history ORDER BY at DESC LIMIT ?)`,
    ).run(HISTORY_KEEP);
    // Taste's words keep every search (an own phrase stays one).
    db.prepare(`INSERT OR IGNORE INTO taste_words (key, text, own, at) VALUES (?, ?, 0, ?)`).run(
        searchKey(clean),
        clean,
        Date.now(),
    );
}

/** Recent searches' words, newest first. */
export function getSearchHistory(limit = 20): string[] {
    return (getDb()
        .prepare(`SELECT text FROM search_history ORDER BY at DESC LIMIT ?`)
        .all(limit) as { text: string }[]).map((r) => r.text);
}

export function removeSearchHistory(text: string): void {
    getDb().prepare(`DELETE FROM search_history WHERE query = ?`).run(searchKey(text));
}

export function clearSearchHistory(): void {
    getDb().prepare(`DELETE FROM search_history`).run();
    getDb().prepare(`DELETE FROM taste_words WHERE own = 0`).run();
}

// ── Taste's words (taste.ts) ──

/** Every word search made, and the phrases added to test (`own`). */
export function getTasteWords(): { text: string; own: boolean }[] {
    return (getDb().prepare(`SELECT text, own FROM taste_words ORDER BY at`).all() as { text: string; own: number }[]).map(
        (r) => ({ text: r.text, own: r.own === 1 }),
    );
}

/** Adds a phrase to test, or takes one away (`on` false). */
export function setOwnTasteWord(text: string, on: boolean): void {
    const clean = text.trim().replace(/\s+/g, " ");
    if (!clean) return;
    if (on) {
        getDb()
            .prepare(
                `INSERT INTO taste_words (key, text, own, at) VALUES (?, ?, 1, ?)
                 ON CONFLICT (key) DO UPDATE SET text = excluded.text, own = 1`,
            )
            .run(searchKey(clean), clean, Date.now());
    } else getDb().prepare(`DELETE FROM taste_words WHERE key = ? AND own = 1`).run(searchKey(clean));
}

/** A tag's moments on files that still have it, unchanged since. */
export function getTagMoments(tagId: number): Record<number, number> {
    const rows = getDb()
        .prepare(
            `SELECT m.file_id AS f, m.t AS t FROM tag_moments m
             JOIN files ON files.id = m.file_id AND files.content_hash = m.content_hash
             WHERE m.tag_id = ? AND EXISTS (
                 SELECT 1 FROM file_effective_tags e WHERE e.file_id = m.file_id AND e.tag_id = m.tag_id)`,
        )
        .all(tagId) as { f: number; t: number }[];
    return Object.fromEntries(rows.map((r) => [r.f, r.t]));
}

/** Every tag's answers among active files, as Coverage counts them: yes =
 *  has it from any source; no = a firm no (taken off, a pass, or ruled out
 *  by the folder) on a file that doesn't have it. For the Model's learning. */
export function getTagAnswers(): { tagId: number; yes: number[]; no: number[] }[] {
    const db = getDb();
    const by = new Map<number, { yes: number[]; no: number[] }>();
    const get = (id: number) => {
        let r = by.get(id);
        if (!r) by.set(id, (r = { yes: [], no: [] }));
        return r;
    };
    for (const r of db
        .prepare(
            `SELECT DISTINCT e.tag_id AS t, e.file_id AS f FROM file_effective_tags e
             JOIN files ON files.id = e.file_id WHERE files.status = 'active' AND files.held = 0`,
        )
        .all() as { t: number; f: number }[]) {
        get(r.t).yes.push(r.f);
    }
    for (const r of db
        .prepare(
            `SELECT DISTINCT c.tag_id AS t, c.file_id AS f FROM (
                 SELECT file_id, tag_id FROM tag_checks WHERE rejected = 1 OR passed = 1
                 UNION SELECT file_id, tag_id FROM file_derived_noes) c
             JOIN files ON files.id = c.file_id
             WHERE files.status = 'active' AND files.held = 0 AND NOT EXISTS (
                 SELECT 1 FROM file_effective_tags e WHERE e.file_id = c.file_id AND e.tag_id = c.tag_id)`,
        )
        .all() as { t: number; f: number }[]) {
        get(r.t).no.push(r.f);
    }
    return [...by].map(([tagId, r]) => ({ tagId, ...r }));
}

// ── Duplicates resolved: the copy that goes leaves its answers to the one kept ──

/**
 * Before `dropId` is deleted as a copy of `keepId`: its own tags and its own
 * noes move to the kept file, and so do its Compare picks. Folder tags stay
 * with their folders. Yes beats no: a tag either copy has, the kept file
 * gets (adding it clears a no the kept file had); a no only lands where the
 * kept file doesn't have the tag. Picks between the two copies are dropped
 * (a file isn't compared with itself).
 */
export function mergeDuplicate(keepId: number, dropId: number): void {
    const db = getDb();
    db.transaction(() => {
        const own = db.prepare(`SELECT tag_id AS id FROM file_tags WHERE file_id = ?`).all(dropId) as { id: number }[];
        for (const t of own) addTagToFile(keepId, t.id);
        db.prepare(
            `INSERT INTO tag_checks (file_id, tag_id, rejected, passed)
             SELECT @keep, c.tag_id, c.rejected, c.passed FROM tag_checks c
             WHERE c.file_id = @drop AND (c.rejected = 1 OR c.passed = 1)
               AND NOT EXISTS (SELECT 1 FROM file_effective_tags e WHERE e.file_id = @keep AND e.tag_id = c.tag_id)
               AND NOT EXISTS (SELECT 1 FROM file_derived_noes n WHERE n.file_id = @keep AND n.tag_id = c.tag_id)
             ON CONFLICT (file_id, tag_id) DO UPDATE SET
                 rejected = MAX(rejected, excluded.rejected),
                 passed = MAX(passed, excluded.passed),
                 updated_at = datetime('now')`,
        ).run({ keep: keepId, drop: dropId });
        db.prepare(
            `DELETE FROM comparisons
             WHERE (winner_id = @keep AND loser_id = @drop) OR (winner_id = @drop AND loser_id = @keep)`,
        ).run({ keep: keepId, drop: dropId });
        db.prepare(`UPDATE comparisons SET winner_id = @keep WHERE winner_id = @drop`).run({ keep: keepId, drop: dropId });
        db.prepare(`UPDATE comparisons SET loser_id = @keep WHERE loser_id = @drop`).run({ keep: keepId, drop: dropId });
    })();
}
