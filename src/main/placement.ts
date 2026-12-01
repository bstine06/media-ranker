// main/placement.ts
// Placement matches: a file with fewer than `matches` comparisons is kept on
// screen in Compare until it has had that many, so new files get a real
// score on intake instead of sitting at the starting 1000.
//
// Each opponent is a file near where the picks so far put it (close matches
// tell the most), with some room either way. Its score comes from all its
// picks together (scores.ts), so one odd answer among ten doesn't shut it
// out of where it belongs.

import type { DbFile } from "./db";
import { getFileById } from "./db";
import { getFilteredFiles, recordComparison, type PoolFilter } from "./elo";

const filesIn = (pool: PoolFilter): DbFile[] =>
    getFilteredFiles(pool.folderPrefixes, pool.filter);

/** How far from its own place an opponent may be, as a share of the pool. */
const REACH = 0.05;

/**
 * The files a placement is measured against, best first: the pool minus the
 * file itself, preferring files with an established score. Uncompared files
 * all sit near the starting score and would skew it. The bar drops (full
 * placement, then 5, 3, 1 comparisons) until enough files clear it: a strict
 * bar in a mostly-new library would leave a few files facing every match.
 */
function rankedOpponents(pool: PoolFilter, fileId: number, matches: number): DbFile[] {
    const others = filesIn(pool).filter((f) => f.id !== fileId);
    const enough = Math.max(2, Math.min(200, Math.ceil(others.length * 0.25)));
    let chosen = others;
    for (const bar of [matches, 5, 3, 1]) {
        const established = others.filter((f) => f.comparison_count >= bar);
        if (established.length >= enough) {
            chosen = established;
            break;
        }
    }
    if (chosen === others) {
        // Not enough anywhere: anything compared at all, if that's two or more.
        const compared = others.filter((f) => f.comparison_count > 0);
        if (compared.length >= 2) chosen = compared;
    }
    return [...chosen].sort((a, b) => b.elo_score - a.elo_score);
}

/**
 * The next file to place: newest added first, from either side's pool.
 * `side` is the side it fits (a if both), so the opponent comes from the
 * other side's pool, or from `opponentPool` when given (placing one
 * collection's files against the whole library).
 */
export function getPlacementCandidate(
    laneA: PoolFilter,
    laneB: PoolFilter,
    matches: number,
    opponentPool?: PoolFilter,
): { file: DbFile; side: "a" | "b" } | null {
    const newestFirst = (files: DbFile[]) =>
        files
            .filter((f) => f.comparison_count < matches)
            .sort(
                (x, y) =>
                    y.date_indexed.localeCompare(x.date_indexed) || y.id - x.id,
            );
    const a = newestFirst(filesIn(laneA));
    const b = newestFirst(filesIn(laneB));
    const pick =
        a[0] && b[0]
            ? a[0].date_indexed >= b[0].date_indexed
                ? { file: a[0], side: "a" as const }
                : { file: b[0], side: "b" as const }
            : a[0]
              ? { file: a[0], side: "a" as const }
              : b[0]
                ? { file: b[0], side: "b" as const }
                : null;
    // Needs at least one possible opponent on the other side.
    if (!pick) return null;
    const opponents = filesIn(
        opponentPool ?? (pick.side === "a" ? laneB : laneA),
    ).filter(
        (f) => f.id !== pick.file.id,
    );
    return opponents.length > 0 ? pick : null;
}

/** How many files in either side's pool still need placement. */
export function countPlacementCandidates(
    laneA: PoolFilter,
    laneB: PoolFilter,
    matches: number,
): number {
    const ids = new Set<number>();
    for (const lane of [laneA, laneB]) {
        for (const f of filesIn(lane)) {
            if (f.comparison_count < matches) ids.add(f.id);
        }
    }
    return ids.size;
}

/**
 * An opponent near the file's own place, skipping recent ones by stepping
 * outward.
 */
export function getPlacementOpponent(
    fileId: number,
    pool: PoolFilter,
    matches: number,
    recentIds: number[],
): DbFile | null {
    const file = getFileById(fileId);
    const ranked = rankedOpponents(pool, fileId, matches);
    if (!file || ranked.length === 0) return null;
    const recent = new Set(recentIds);
    const place = ranked.filter((f) => f.elo_score > file.elo_score).length;
    const off = (Math.random() * 2 - 1) * REACH * ranked.length;
    const target = Math.max(0, Math.min(ranked.length - 1, Math.round(place + off)));
    for (let step = 0; step < ranked.length; step++) {
        for (const i of Math.random() < 0.5 ? [target - step, target + step] : [target + step, target - step]) {
            if (i >= 0 && i < ranked.length && !recent.has(ranked[i].id)) return ranked[i];
        }
    }
    return ranked[target];
}

/** Records a placement match: a pick like any other. */
export function recordPlacement(
    placingId: number,
    opponentId: number,
    placingWon: boolean,
    domainPath: string,
) {
    return placingWon
        ? recordComparison(placingId, opponentId, domainPath)
        : recordComparison(opponentId, placingId, domainPath);
}
