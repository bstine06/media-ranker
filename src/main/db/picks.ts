import { getDb } from "./connection";

// Compare's picks: recording one, counting them, resetting all scores,
// whether a pick is between collections, the library ranks.

/** SQL: files a and b aren't in the same collection (a file in none isn't in
 *  the same one as anything). 1 or 0. */
export const OUTSIDE = `(a.folder_id IS NULL OR a.folder_id IS NOT b.folder_id)`;

/** Whether a pick between these files is one between collections. */
export function isOutsidePick(fileA: number, fileB: number): boolean {
    const row = getDb()
        .prepare(`SELECT ${OUTSIDE} AS o FROM files a, files b WHERE a.id = ? AND b.id = ?`)
        .get(fileA, fileB) as { o: number } | undefined;
    return row?.o === 1;
}

export const countPicks = (): number =>
    (
        getDb()
            .prepare(`SELECT (SELECT COUNT(*) FROM comparisons) + (SELECT COUNT(*) FROM kept_comparisons) AS n`)
            .get() as { n: number }
    ).n;

/** Every pick gone and every score back to the start, as if nothing had ever
 *  been compared. (The scores from before all-picks scoring, old_elo, stay
 *  saved, but count for nothing.) */
export function resetAllScores(): void {
    const db = getDb();
    db.transaction(() => {
        db.exec(`
            DELETE FROM comparisons;
            DELETE FROM kept_comparisons;
            UPDATE files SET elo_score = 1000, comparison_count = 0, score_sd = NULL, settled = 0, base_missing = 0;
        `);
    })();
}

/**
 * Every ranked file's place in the whole library, best = 1. Files never
 * compared are left out (they all sit at the starting score, so a place
 * would mean nothing) and don't push anyone down. Ties share a place.
 */
export function getLibraryRanks(): { ranks: [number, number][]; total: number } {
    const rows = getDb()
        .prepare(
            `SELECT id, RANK() OVER (ORDER BY elo_score DESC) AS place
             FROM files
             WHERE status = 'active' AND held = 0 AND comparison_count > 0`,
        )
        .all() as { id: number; place: number }[];
    return { ranks: rows.map((r) => [r.id, r.place]), total: rows.length };
}

// ── Elo queries ──────────────────────────────────────────────────────────────

export function updateEloScores(
    winnerId: number,
    loserId: number,
    winner: { score: number; sd: number; settled: number },
    loser: { score: number; sd: number; settled: number },
    outside: boolean,
    weight: number,
): number {
    const db = getDb();
    const updateScore = db.prepare(
        `UPDATE files SET elo_score = ?, score_sd = ?, settled = ?, comparison_count = comparison_count + 1 WHERE id = ?`,
    );
    const insertComparison = db.prepare(
        `INSERT INTO comparisons (winner_id, loser_id, outside, weight) VALUES (?, ?, ?, ?)`,
    );
    return db.transaction(() => {
        updateScore.run(winner.score, winner.sd, winner.settled, winnerId);
        updateScore.run(loser.score, loser.sd, loser.settled, loserId);
        const info = insertComparison.run(winnerId, loserId, outside ? 1 : 0, weight);
        return Number(info.lastInsertRowid);
    })();
}
