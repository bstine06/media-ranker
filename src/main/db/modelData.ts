import { getDb } from "./connection";

// What the model reads and keeps in the library: duplicates set
// aside, search refinements and history, tag moments and answers.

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

// ── Search refinements ──

/** Search words as marks are kept by: lower case, spaces evened. */
export const searchKey = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

/** A search's marks, newest first; files gone from the library left out. */
export function getSearchMarks(text: string): { fileId: number; kind: "yes" | "no" }[] {
    return (getDb()
        .prepare(
            `SELECT m.file_id AS fileId, m.kind FROM search_marks m JOIN files f ON f.id = m.file_id
             WHERE m.query = ? AND f.status = 'active' ORDER BY m.at DESC`,
        )
        .all(searchKey(text)) as { fileId: number; kind: "yes" | "no" }[]);
}

/** Marks a file for a search (null: takes the mark off). */
export function setSearchMark(text: string, fileId: number, kind: "yes" | "no" | null): void {
    const db = getDb();
    if (kind) {
        db.prepare(
            `INSERT INTO search_marks (query, file_id, kind, at) VALUES (?, ?, ?, ?)
             ON CONFLICT (query, file_id) DO UPDATE SET kind = excluded.kind, at = excluded.at`,
        ).run(searchKey(text), fileId, kind, Date.now());
    } else db.prepare(`DELETE FROM search_marks WHERE query = ? AND file_id = ?`).run(searchKey(text), fileId);
}

export function clearSearchMarks(text: string): void {
    getDb().prepare(`DELETE FROM search_marks WHERE query = ?`).run(searchKey(text));
}

/** A search, with how many files it has marked "not this" / "more like this". */
export interface SearchEntry {
    text: string;
    no: number;
    yes: number;
}

const markCounts = `
    (SELECT COUNT(*) FROM search_marks m JOIN files f ON f.id = m.file_id
     WHERE m.query = q.query AND m.kind = 'no' AND f.status = 'active') AS no,
    (SELECT COUNT(*) FROM search_marks m JOIN files f ON f.id = m.file_id
     WHERE m.query = q.query AND m.kind = 'yes' AND f.status = 'active') AS yes`;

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
}

/** Recent searches, newest first. */
export function getSearchHistory(limit = 20): SearchEntry[] {
    return getDb()
        .prepare(`SELECT q.text, ${markCounts} FROM search_history q ORDER BY q.at DESC LIMIT ?`)
        .all(limit) as SearchEntry[];
}

export function removeSearchHistory(text: string): void {
    getDb().prepare(`DELETE FROM search_history WHERE query = ?`).run(searchKey(text));
}

export function clearSearchHistory(): void {
    getDb().prepare(`DELETE FROM search_history`).run();
}

/** Every search with marks (on files still here), most recently marked first. */
export function getRefinedSearches(): SearchEntry[] {
    return (getDb()
        .prepare(
            `SELECT COALESCE(h.text, q.query) AS text, ${markCounts}
             FROM (SELECT m.query, MAX(m.at) AS last FROM search_marks m
                   JOIN files f ON f.id = m.file_id AND f.status = 'active' GROUP BY m.query) q
             LEFT JOIN search_history h ON h.query = q.query
             ORDER BY q.last DESC`,
        )
        .all() as SearchEntry[]);
}

export function clearAllSearchMarks(): void {
    getDb().prepare(`DELETE FROM search_marks`).run();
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
             JOIN files ON files.id = e.file_id WHERE files.status = 'active'`,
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
             WHERE files.status = 'active' AND NOT EXISTS (
                 SELECT 1 FROM file_effective_tags e WHERE e.file_id = c.file_id AND e.tag_id = c.tag_id)`,
        )
        .all() as { t: number; f: number }[]) {
        get(r.t).no.push(r.f);
    }
    return [...by].map(([tagId, r]) => ({ tagId, ...r }));
}
