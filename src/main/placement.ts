// main/placement.ts
// Placement: files put up against the rest of the library in Compare until
// their scores settle (scores.ts): a collection's unsettled files, taking
// turns, or one file. Comparing a set only with itself orders it, but says
// nothing about where it belongs; this does.
//
// Each opponent is a settled file from outside the collection, near where
// the picks so far put the file (close matches tell the most), with some
// room either way.

import type { DbFile } from "./db";
import { getFileById } from "./db";
import { getFilteredFiles, longestUnseen, recordComparison, settledOf } from "./elo";
import { isUnsettled, outsideOf } from "./scores";

/** How far from its own place an opponent may be, as a share of the pool. */
const REACH = 0.05;

const library = (): DbFile[] => getFilteredFiles(null, null);

const unsettledIn = (folder: string): DbFile[] => {
    const outside = outsideOf(library());
    return getFilteredFiles([folder], null).filter((f) => isUnsettled(f, outside));
};

/** The collection's next file to place: the unsettled one not compared for
 *  the longest, so they take turns. */
export function getPlacementCandidate(folder: string, skipIds: number[]): DbFile | null {
    const skip = new Set(skipIds);
    const files = unsettledIn(folder).filter((f) => !skip.has(f.id));
    return files.length > 0 ? longestUnseen(files)[0] : null;
}

/** How many of the collection's files are unsettled. */
export const countPlacementCandidates = (folder: string): number => unsettledIn(folder).length;

/**
 * An opponent near the file's own place, from outside its collection when
 * there's any, skipping recent ones by stepping outward.
 */
export function getPlacementOpponent(fileId: number, recentIds: number[]): DbFile | null {
    const file = getFileById(fileId);
    if (!file) return null;
    const others = library().filter((f) => f.id !== fileId);
    const outside = others.filter((f) => file.folder_id == null || f.folder_id !== file.folder_id);
    const ranked = settledOf(outside.length > 0 ? outside : others).sort((a, b) => b.elo_score - a.elo_score);
    if (ranked.length === 0) return null;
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
