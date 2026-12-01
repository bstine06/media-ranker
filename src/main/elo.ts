import { getDb, folderScopeSql, updateEloScores } from "./db";
import type { DbFile } from "./db";
import { filterSql, type FilterNode } from "./tagFilter";
import { getRankPlaces, isUnsettled, lastCompared, outsideOf, picksChanged, scorePick, tryPicks, unsureOf } from "./scores";

/** What each of the three results of an ordered three counts for: together,
 *  what an ordering tells (log2 of 6 bits, against 3 for three picks). */
const THREE_WEIGHT = Math.log2(6) / 3;

/**
 * Records a pick, best first (2 files, or 3 in order), and updates their
 * scores (the others follow with the refit, see scores.ts). Returns them as
 * they are now, in that order.
 */
export function recordPick(order: number[], domainPath: string): DbFile[] | null {
    const db = getDb();
    const byId = db.prepare("SELECT * FROM files WHERE id = ?");
    const now = (): DbFile[] => order.map((id) => byId.get(id) as DbFile);
    if (order.length < 2 || new Set(order).size !== order.length || !now().every(Boolean)) return null;
    const weight = order.length === 3 ? THREE_WEIGHT : 1;
    try {
        db.transaction(() => {
            for (let i = 0; i < order.length; i++) {
                for (let j = i + 1; j < order.length; j++) {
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

/** Where three files would be in the ranking with one picked as 1st (it beats
 *  both others; their own order is still open). Nothing is saved. */
export function previewFirst(first: number, ids: number[]): ReturnType<typeof getRankPlaces> {
    const others = ids.filter((id) => id !== first);
    return tryPicks(() => {
        for (const id of others) {
            const s = scorePick(first, id, THREE_WEIGHT);
            updateEloScores(first, id, s.winner, s.loser, s.outside, THREE_WEIGHT, "");
        }
        return getRankPlaces(ids);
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
): DbFile {
    let from = without(others, new Set(avoid));
    if (beside.some(isNew)) from = comparedOf(from);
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
 * The next files to compare (2 or 3, as many as there are): the one not
 * compared for the longest, give or take, and opponents for it, in any
 * order. `include`: this file instead, if it's among them (it was taken off
 * the screen before it was picked).
 */
export function getSet(
    pool: PoolFilter,
    size: number,
    options: PickOptions,
    include: number | null = null,
): DbFile[] | null {
    const files = getFilteredFiles(pool.folderPrefixes, pool.filter);
    if (files.length < 2) return null;

    let anchor = include === null ? undefined : files.find((f) => f.id === include);
    if (!anchor) {
        let anchors = without(files, new Set(options.avoid));
        if (options.unsettled) {
            const among = outsideOf(files);
            const open = anchors.filter((f) => isUnsettled(f, among));
            if (open.length > 0) anchors = open;
            else options = { ...options, unsettled: false };
        }
        const unseen = longestUnseen(anchors);
        anchor = randomOf(unseen.slice(0, Math.max(1, Math.floor(unseen.length * 0.05))));
    }
    const set = [anchor];
    fill(set, files, size, options);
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
        set.push(pickOpponent(set[0], others, options, set));
    }
}

/**
 * The files on screen after the filters change, or with a place to fill
 * (null): each that still fits stays where it is, and the others' places get
 * new ones. `fixed` ones stay whatever the filters say (a king).
 */
export function refitSet(
    ids: (number | null)[],
    pool: PoolFilter,
    fixed: number[],
    recentIds: number[] = [],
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
    if (kept.length === 0) {
        return getSet(pool, ids.length, { unsettled, avoid: ids.filter((id): id is number => id !== null) });
    }
    // Not ones seen lately (a king's challengers), or just taken away.
    const recent = new Set(recentIds);
    const shown = new Set<number>([...kept.map((f) => f.id), ...ids.filter((id): id is number => id !== null)]);
    const set = [...kept];
    fill(set, without(files.filter((f) => !recent.has(f.id)), shown), ids.length, { unsettled, avoid: [] });
    fill(set, files, ids.length, { unsettled, avoid: [] });
    if (set.length < 2) return null;
    const added = set.slice(kept.length);
    return places.map((f) => f ?? added.shift() ?? null).filter((f): f is DbFile => f !== null);
}

// King of the Hill: find a challenger for a fixed file. Challengers come from
// the current filters (the king itself may be outside them). Recently-faced
// challengers are skipped when possible so the king doesn't see repeats.
export function getChallenger(
    kingId: number,
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    recentIds: number[] = [],
    options: PickOptions = { unsettled: false, avoid: [] },
): DbFile | null {
    const king = getDb()
        .prepare(`SELECT * FROM files WHERE id = ? AND status = 'active'`)
        .get(kingId) as DbFile | undefined;
    if (!king) return null;

    const candidates = getFilteredFiles(folderPrefixes, filter).filter(
        (f) => f.id !== kingId,
    );
    if (candidates.length === 0) return null;

    const recent = new Set(recentIds);
    const fresh = candidates.filter((f) => !recent.has(f.id));
    return pickOpponent(king, fresh.length > 0 ? fresh : candidates, options);
}
