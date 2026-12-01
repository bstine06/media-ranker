import { getDb, folderScopeSql, updateEloScores } from "./db";
import type { DbFile } from "./db";
import { filterSql, type FilterNode } from "./tagFilter";
import { isUnsettled, lastCompared, outsideOf, picksChanged, scorePick, unsureOf } from "./scores";

// Library-wide rank (1 = best) among active files.
function rankOf(id: number): number {
    return (
        getDb()
            .prepare(
                `SELECT COUNT(*) AS n FROM files
                 WHERE status = 'active' AND id != ?
                 AND elo_score > (SELECT elo_score FROM files WHERE id = ?)`,
            )
            .get(id, id) as { n: number }
    ).n + 1;
}

/**
 * Records a pick and updates both files' scores (the others follow with the
 * refit, see scores.ts).
 */
export function recordComparison(winnerId: number, loserId: number, domainPath: string) {
    const db = getDb();
    const getFile = (id: number) =>
        db.prepare("SELECT * FROM files WHERE id = ?").get(id) as DbFile | undefined;
    if (!getFile(winnerId) || !getFile(loserId)) return null;

    const winnerRankBefore = rankOf(winnerId);
    const loserRankBefore = rankOf(loserId);
    const scores = scorePick(winnerId, loserId);
    let comparisonId: number;
    try {
        comparisonId = updateEloScores(winnerId, loserId, scores.winner, scores.loser, scores.outside, domainPath);
    } catch (err) {
        picksChanged(); // it wasn't written down after all
        throw err;
    }
    return {
        comparisonId,
        newWinnerScore: scores.winner.score,
        newLoserScore: scores.loser.score,
        winner: getFile(winnerId)!,
        loser: getFile(loserId)!,
        winnerRank: { before: winnerRankBefore, after: rankOf(winnerId) },
        loserRank: { before: loserRankBefore, after: rankOf(loserId) },
    };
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

// What one side of Compare draws from: its folders and the tag filter.
export interface PoolFilter {
    folderPrefixes: string[] | null;
    filter: FilterNode | null;
}

/** How Compare picks. */
export interface PickOptions {
    /** One unsettled file in every pair, against a settled one. */
    unsettled: boolean;
    /** On screen now: not straight back, unless there's nothing else. */
    avoid: number[];
}

const randomOf = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];

/** The files not compared for the longest first (ties in random order). */
export function longestUnseen(files: DbFile[]): DbFile[] {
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
export function settledOf(files: DbFile[]): DbFile[] {
    const settled = files.filter((f) => !isUnsettled(f));
    const enough = Math.min(files.length, Math.max(10, Math.ceil(files.length * 0.25)));
    if (settled.length >= enough) return settled;
    return files
        .map((f) => ({ f, sd: unsureOf(f), tie: Math.random() }))
        .sort((a, b) => a.sd - b.sd || a.tie - b.tie)
        .slice(0, enough)
        .map((x) => x.f);
}

// Picks an opponent for `file` from `others` (which must not contain it):
// not seen lately, and usually with a similar score.
function pickOpponent(file: DbFile, others: DbFile[], { unsettled, avoid }: PickOptions): DbFile {
    let from = without(others, new Set(avoid));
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
    const near = new Set(
        [...pool]
            .sort((a, b) => Math.abs(a.elo_score - file.elo_score) - Math.abs(b.elo_score - file.elo_score))
            .slice(0, Math.max(2, Math.floor(pool.length * 0.2))),
    );
    const list = pool.filter((f) => near.has(f)); // still longest unseen first
    return randomOf(list.slice(0, Math.max(1, Math.ceil(list.length / 4))));
}

// A pair with each side drawn from its own pool (they may overlap; a file
// never faces itself): the file not compared for the longest, give or take,
// on either side, and an opponent for it.
export function getLanePair(laneA: PoolFilter, laneB: PoolFilter, options: PickOptions): [DbFile, DbFile] | null {
    const poolA = getFilteredFiles(laneA.folderPrefixes, laneA.filter);
    const poolB = getFilteredFiles(laneB.folderPrefixes, laneB.filter);
    if (poolA.length === 0 || poolB.length === 0) return null;

    const anchorIsA = Math.random() < 0.5;
    const anchorPool = anchorIsA ? poolA : poolB;
    const otherPool = anchorIsA ? poolB : poolA;

    // Anchors that have at least one possible opponent.
    const otherIds = new Set(otherPool.map((f) => f.id));
    let anchors = anchorPool.filter((f) => otherIds.size > 1 || !otherIds.has(f.id));
    if (anchors.length === 0) return null;
    anchors = without(anchors, new Set(options.avoid));
    if (options.unsettled) {
        const among = outsideOf(otherPool);
        const open = anchors.filter((f) => isUnsettled(f, among));
        if (open.length > 0) anchors = open;
        else options = { ...options, unsettled: false };
    }
    const unseen = longestUnseen(anchors);
    const anchor = randomOf(unseen.slice(0, Math.max(1, Math.floor(unseen.length * 0.05))));
    const opponent = pickOpponent(
        anchor,
        otherPool.filter((f) => f.id !== anchor.id),
        options,
    );
    return anchorIsA ? [anchor, opponent] : [opponent, anchor];
}

export function getPair(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    options: PickOptions,
): [DbFile, DbFile] | null {
    const pool = { folderPrefixes, filter };
    return getLanePair(pool, pool, options);
}

// After the filters change: keep each side of the current pair that still
// fits its side's filter, and replace only the side(s) that don't. A king is
// exempt (it stays whatever the filters say). Returns null if a side can't
// be filled.
export function refitPair(
    ids: [number, number],
    laneA: PoolFilter,
    laneB: PoolFilter,
    kingSide: "a" | "b" | null,
    recentIds: number[] = [],
    unsettled = false,
): [DbFile, DbFile] | null {
    const db = getDb();
    const byId = (id: number): DbFile | undefined =>
        db
            .prepare(`SELECT * FROM files WHERE id = ? AND status = 'active'`)
            .get(id) as DbFile | undefined;
    const pools = [laneA, laneB].map((l) =>
        getFilteredFiles(l.folderPrefixes, l.filter),
    );
    const current = ids.map(byId);
    const fits = [0, 1].map((i) => {
        const f = current[i];
        if (!f) return false;
        if (kingSide === (i === 0 ? "a" : "b")) return true;
        return pools[i].some((p) => p.id === f.id);
    });

    if (fits[0] && fits[1]) return [current[0]!, current[1]!];
    if (!fits[0] && !fits[1]) return getLanePair(laneA, laneB, { unsettled, avoid: ids });

    const keep = fits[0] ? 0 : 1;
    const replace = 1 - keep;
    const kept = current[keep]!;
    const candidates = pools[replace].filter((f) => f.id !== kept.id);
    if (candidates.length === 0) return null;
    // A king's challenger skips recent opponents when it can.
    const recent = new Set(kingSide ? recentIds : []);
    const fresh = candidates.filter((f) => !recent.has(f.id));
    const replacement = pickOpponent(
        kept,
        fresh.length > 0 ? fresh : candidates,
        { unsettled, avoid: [] },
    );
    return keep === 0 ? [kept, replacement] : [replacement, kept];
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
