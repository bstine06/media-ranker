// main/filters.ts
// Recent filters and a filter's match count. Trees
// are stored as JSON (see tagFilter.ts); they're validated on the way in and
// on the way out.

import { getDb, folderScopeSql } from "./db";
import { filterMeasurers, filterSql, measurerRef, validateFilter, type FilterNode } from "./tagFilter";

export interface RecentFilter {
    id: number;
    tree: FilterNode;
}

/** Recent filters kept per library. */
const RECENT_LIMIT = 20;

function parseTree(json: string): FilterNode | null {
    try {
        return validateFilter(JSON.parse(json));
    } catch {
        return null;
    }
}

export function getRecentFilters(): RecentFilter[] {
    const rows = getDb()
        .prepare(`SELECT id, tree FROM feed_history ORDER BY used_at DESC, id DESC`)
        .all() as { id: number; tree: string }[];
    return rows.flatMap((r) => {
        const tree = parseTree(r.tree);
        return tree ? [{ id: r.id, tree }] : [];
    });
}

/** Puts a just-applied filter at the top of the recent ones; a matching
 *  entry moves up rather than repeating. */
export function pushRecentFilter(tree: unknown): void {
    const valid = validateFilter(tree);
    if (!valid) return;
    const json = JSON.stringify(valid);
    const db = getDb();
    db.transaction(() => {
        db.prepare(`DELETE FROM feed_history WHERE tree = ?`).run(json);
        db.prepare(`INSERT INTO feed_history (tree) VALUES (?)`).run(json);
        db.prepare(
            `DELETE FROM feed_history WHERE id NOT IN (
                SELECT id FROM feed_history ORDER BY used_at DESC, id DESC LIMIT ?)`,
        ).run(RECENT_LIMIT);
    })();
}

// The filter on screen, as the renderer last said (null: none). It goes in
// the recent ones when the renderer says it's used (focus left the bar) or,
// failing that, when the app quits or another library opens: a filter half
// built when the app closes is kept too.
let current: unknown = null;

export function setCurrentFilter(tree: unknown): void {
    current = tree;
}

/** Puts the filter on screen in the recent ones (nothing if none). */
export function commitCurrentFilter(): void {
    const tree = current;
    current = null;
    if (!tree) return;
    try {
        pushRecentFilter(tree);
    } catch {
        // No library open, or a bad tree: nothing to keep.
    }
}

/**
 * How many active files a filter matches: in the whole library, and within
 * the selected folders (null when none are selected).
 */
export function countFilter(
    tree: FilterNode | null,
    folderPrefixes: string[] | null,
): { matches: number; total: number; inFolders: number | null; unmeasured: number } {
    const db = getDb();
    const filter = filterSql(tree);
    const where = filter ? `AND ${filter.sql}` : "";
    const params = filter ? filter.params : [];
    const count = (extra: string, extraParams: unknown[]): number =>
        (
            db
                .prepare(`SELECT COUNT(*) AS n FROM files f WHERE f.status = 'active' AND f.held = 0 ${extra}`)
                .get(...extraParams) as { n: number }
        ).n;

    const total = count("", []);
    const matches = filter ? count(where, params) : total;
    let inFolders: number | null = null;
    const scope = folderScopeSql(folderPrefixes);
    if (scope) inFolders = count(`AND ${scope.sql} ${where}`, [...scope.params, ...params]);
    // Files the filter's measurers haven't measured yet (not counted as
    // matching or not: their numbers aren't in).
    let unmeasured = 0;
    for (const id of filterMeasurers(tree)) {
        const ref = measurerRef(id);
        if (!ref?.on || ref.types.length === 0) continue;
        unmeasured += count(
            `AND f.media_type IN (${ref.types.map(() => "?").join(", ")})
             AND NOT EXISTS (SELECT 1 FROM measurements m WHERE m.content_hash = f.content_hash AND m.measurer = ?)`,
            [...ref.types, id],
        );
    }
    return { matches, total, inFolders, unmeasured };
}
