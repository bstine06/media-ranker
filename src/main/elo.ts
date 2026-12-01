import { getDb, folderScopeSql, updateEloScores } from "./db";
import type { DbFile } from "./db";
import { filterSql, type FilterNode } from "./tagFilter";
import { getRankPlaces, isUnsettled, lastCompared, outsideOf, picksChanged, scorePick, tryPicks, unsureOf } from "./scores";

/** Of a set, the best this many are in order. The rest are tied: each lost
 *  to all of these, and nothing is said between them. */
const ORDERED = 4;
/** What each result of an ordered set counts for: together, what the order
 *  tells (log2 of how many there are), against one bit for a single pick. */
const weightOf = (n: number): number => {
    const k = Math.min(n, ORDERED);
    let bits = 0;
    for (let i = n - k + 1; i <= n; i++) bits += Math.log2(i);
    return bits / ((k * (k - 1)) / 2 + k * (n - k));
};

/**
 * Records a pick, best first (2 files, or more in order), and updates their
 * scores (the others follow with the refit, see scores.ts). Returns them as
 * they are now, in that order.
 */
export function recordPick(order: number[], domainPath: string): DbFile[] | null {
    const db = getDb();
    const byId = db.prepare("SELECT * FROM files WHERE id = ?");
    const now = (): DbFile[] => order.map((id) => byId.get(id) as DbFile);
    if (order.length < 2 || new Set(order).size !== order.length || !now().every(Boolean)) return null;
    const weight = weightOf(order.length);
    try {
        db.transaction(() => {
            for (let i = 0; i < order.length; i++) {
                for (let j = i + 1; j < order.length && i < ORDERED; j++) {
                    const s = scorePick(order[i], order[j], weight);
                    updateEloScores(order[i], order[j], s.winner, s.loser, s.outside, weight, domainPath);
                }
            }
        })();
    } catch (err) {
        picksChanged(); // it wasn't written down after all
        throw err;
    }
    return now();
}

/** Where these files would be in the ranking with some dropped (in that
 *  order: each lost to all that were still there). Nothing is saved. */
export function previewDrops(ids: number[], dropped: number[], show: number[]): ReturnType<typeof getRankPlaces> {
    const weight = weightOf(ids.length);
    return tryPicks(() => {
        const tied = dropped.slice(0, Math.max(0, ids.length - ORDERED));
        let left = ids.filter((id) => !tied.includes(id));
        for (const id of dropped) {
            left = left.filter((x) => x !== id);
            for (const other of left) {
                const s = scorePick(other, id, weight);
                updateEloScores(other, id, s.winner, s.loser, s.outside, weight, "");
            }
        }
        return getRankPlaces(show);
    });
}

export function getFilteredFiles(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
): DbFile[] {
    const db = getDb();

    const conditions: string[] = [`f.status = 'active'`];
    const params: unknown[] = [];

    const inFolders = folderScopeSql(folderPrefixes);
    if (inFolders) {
        conditions.push(inFolders.sql);
        params.push(...inFolders.params);
    }

    const tagFilter = filterSql(filter);
    if (tagFilter) {
        conditions.push(tagFilter.sql);
        params.push(...tagFilter.params);
    }

    const whereClause = `WHERE ${conditions.join(" AND ")}`;

    // Alias the table so tag subqueries can reference it unambiguously
    return db
        .prepare(`SELECT f.* FROM files f ${whereClause}`)
        .all(...params) as DbFile[];
}

// What Compare draws from: its folders and the tag filter.
export interface PoolFilter {
    folderPrefixes: string[] | null;
    filter: FilterNode | null;
}

/** How Compare picks. */
export interface PickOptions {
    /** One unsettled file in every pair, against settled ones. */
    unsettled: boolean;
    /** On screen now: not straight back, unless there's nothing else. */
    avoid: number[];
}

const randomOf = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];

/** The files not compared for the longest first (ties in random order). */
function longestUnseen(files: DbFile[]): DbFile[] {
    return files
        .map((f) => ({ f, last: lastCompared(f.id), tie: Math.random() }))
        .sort((a, b) => a.last - b.last || a.tie - b.tie)
        .map((x) => x.f);
}

const without = (files: DbFile[], ids: Set<number>): DbFile[] => {
    const left = files.filter((f) => !ids.has(f.id));
    return left.length > 0 ? left : files;
};

/** Enough settled files to face the unsettled ones without wearing a few
 *  out; else the surest there are. */
function settledOf(files: DbFile[]): DbFile[] {
    const settled = files.filter((f) => !isUnsettled(f));
    const enough = Math.min(files.length, Math.max(10, Math.ceil(files.length * 0.25)));
    if (settled.length >= enough) return settled;
    return files
        .map((f) => ({ f, sd: unsureOf(f), tie: Math.random() }))
        .sort((a, b) => a.sd - b.sd || a.tie - b.tie)
        .slice(0, enough)
        .map((x) => x.f);
}

const isNew = (f: DbFile): boolean => f.comparison_count === 0;
/** A file that's never been compared faces one that has: two new ones always
 *  give the same result, and say nothing about the rest. The first few picks
 *  (nothing to face yet) are new against new. */
const STARTERS = 20;
function comparedOf(files: DbFile[]): DbFile[] {
    const compared = files.filter((f) => !isNew(f));
    return compared.length >= Math.min(STARTERS, Math.max(2, Math.ceil(files.length / 4))) ? compared : files;
}

// Picks an opponent for `file` from `others` (which must not contain it):
// not seen lately, and usually with a similar score. `beside`: the files
// it'd be shown with.
function pickOpponent(
    file: DbFile,
    others: DbFile[],
    { unsettled, avoid }: PickOptions,
    beside: DbFile[] = [file],
    size = 2,
): DbFile {
    let from = without(others, new Set(avoid));
    // (In a bigger set, up to half are new.)
    if (beside.filter(isNew).length >= Math.max(1, size >> 1)) from = comparedOf(from);
    if (unsettled) {
        if (isUnsettled(file, from)) {
            // Files from other collections say where it belongs.
            const outside = from.filter((f) => file.folder_id == null || f.folder_id !== file.folder_id);
            from = settledOf(outside.length > 0 ? outside : from);
        } else {
            const among = outsideOf([file]);
            const open = from.filter((f) => isUnsettled(f, among));
            if (open.length > 0) from = open;
        }
    }
    const unseen = longestUnseen(from);
    const pool = unseen.slice(0, Math.max(2, Math.ceil(unseen.length * 0.67)));
    if (Math.random() < 0.1) return randomOf(pool);
    // (A new file's score says nothing yet: a wide range, so the few files
    // it can face early on take turns.)
    const reach = isNew(file) ? 0.5 : 0.2;
    const near = new Set(
        [...pool]
            .sort((a, b) => Math.abs(a.elo_score - file.elo_score) - Math.abs(b.elo_score - file.elo_score))
            .slice(0, Math.max(2, Math.floor(pool.length * reach))),
    );
    const list = pool.filter((f) => near.has(f)); // still longest unseen first
    return randomOf(list.slice(0, Math.max(1, Math.ceil(list.length / 4))));
}

/**
 * The next files to compare (`size` of them, or as many as there are): the
 * one not compared for the longest, give or take, and opponents for it, in
 * any order. `pin`: this file instead, whatever the filters say. `include`:
 * these too, if they're among them (they were taken off the screen before
 * they were picked).
 */
export function getSet(
    pool: PoolFilter,
    size: number,
    options: PickOptions,
    include: number[] = [],
    pin: number | null = null,
): DbFile[] | null {
    const files = getFilteredFiles(pool.folderPrefixes, pool.filter);
    const pinned =
        pin === null
            ? undefined
            : (getDb().prepare(`SELECT * FROM files WHERE id = ? AND status = 'active'`).get(pin) as DbFile | undefined);
    const held = include.filter((id) => id !== pinned?.id).map((id) => files.find((f) => f.id === id));
    const set = [pinned, ...held].filter((f): f is DbFile => !!f).slice(0, size);
    if (set.length === 0) {
        if (files.length < 2) return null;
        let anchors = without(files, new Set(options.avoid));
        if (options.unsettled) {
            const among = outsideOf(files);
            const open = anchors.filter((f) => isUnsettled(f, among));
            if (open.length > 0) anchors = open;
            else options = { ...options, unsettled: false };
        }
        const unseen = longestUnseen(anchors);
        set.push(randomOf(unseen.slice(0, Math.max(1, Math.floor(unseen.length * 0.05)))));
    }
    fill(set, files, size, options);
    if (set.length < 2) return null;
    return set
        .map((f) => ({ f, order: Math.random() }))
        .sort((a, b) => a.order - b.order)
        .map((x) => x.f);
}

/** Adds opponents for the set's first file until it has `size`. */
function fill(set: DbFile[], files: DbFile[], size: number, options: PickOptions): void {
    while (set.length < size) {
        const others = files.filter((f) => !set.some((s) => s.id === f.id));
        if (others.length === 0) return;
        set.push(pickOpponent(set[0], others, options, set, size));
    }
}

/**
 * The files on screen after the filters change, or with a place to fill
 * (null): each that still fits stays where it is, and the others' places get
 * new ones. `fixed` ones stay whatever the filters say (the first of them, a
 * pinned one, is who the new ones are matched to).
 */
export function refitSet(
    ids: (number | null)[],
    pool: PoolFilter,
    fixed: number[],
    unsettled = false,
): DbFile[] | null {
    const byId = getDb().prepare(`SELECT * FROM files WHERE id = ? AND status = 'active'`);
    const files = getFilteredFiles(pool.folderPrefixes, pool.filter);
    const places = ids.map((id) => {
        const f = id === null ? undefined : (byId.get(id) as DbFile | undefined);
        return f && (fixed.includes(f.id) || files.some((p) => p.id === f.id)) ? f : null;
    });
    const kept = places.filter((f): f is DbFile => f !== null);
    if (kept.length === ids.length) return kept;
    const given = ids.filter((id): id is number => id !== null);
    if (kept.length === 0) return getSet(pool, ids.length, { unsettled, avoid: given });
    const set = [...kept].sort((a, b) => Number(b.id === fixed[0]) - Number(a.id === fixed[0]));
    const n = set.length;
    // Not ones that were just taken away, if it can.
    fill(set, files.filter((f) => !given.includes(f.id)), ids.length, { unsettled, avoid: [] });
    fill(set, files, ids.length, { unsettled, avoid: [] });
    if (set.length < 2) return null;
    const added = set.slice(n);
    return places.map((f) => f ?? added.shift() ?? null).filter((f): f is DbFile => f !== null);
}
