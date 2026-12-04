import type { DbFile, TierSize } from "@renderer/shared/types/types";

// A cull round in Pass: the scope's lowest-ranked files, worst first.
// Stepping past a file (E) marks it for deletion; Space keeps it; S keeps it
// and puts it in Compare's queue. Nothing is deleted during the round: at
// the end, Review & delete shows what's going, and one confirm deletes it
// (one undo step). Marks live only as long as the round.

/** What becomes of a file at the end. */
export type CullMark = "delete" | "keep" | "compare";

export interface CullRound {
    files: DbFile[];
    /** The current file's index; files.length: the end card. */
    pos: number;
    marks: Record<number, CullMark>;
}

/** How many files a round of this size takes from `n` ranked ones. */
export function cullCount(size: TierSize, n: number): number {
    if (n <= 0) return 0;
    if (size.unit === "files") return Math.min(n, Math.max(1, Math.round(size.value)));
    return Math.min(n, Math.max(1, Math.round((n * size.value) / 100)));
}

export const startCull = (ranked: DbFile[], size: TierSize): CullRound => ({
    files: ranked.slice(0, cullCount(size, ranked.length)),
    pos: 0,
    marks: {},
});

export const atEnd = (r: CullRound): boolean => r.pos >= r.files.length;

/** E: on to the next file; the one left behind is deleted unless kept. */
export function cullNext(r: CullRound): CullRound {
    if (atEnd(r)) return r;
    const f = r.files[r.pos];
    const marks = r.marks[f.id] ? r.marks : { ...r.marks, [f.id]: "delete" as const };
    return { ...r, marks, pos: r.pos + 1 };
}

/** Q: the file before (from the end card: the last file). */
export const cullBack = (r: CullRound): CullRound => (r.pos > 0 ? { ...r, pos: r.pos - 1 } : r);

/** Space: kept, or not any more (deleted again if it had been stepped past;
 *  the current file goes back to undecided). */
export function cullToggleKeep(r: CullRound, fileId: number): CullRound {
    const i = r.files.findIndex((f) => f.id === fileId);
    if (i < 0) return r;
    const marks = { ...r.marks };
    const kept = marks[fileId] === "keep" || marks[fileId] === "compare";
    if (!kept) marks[fileId] = "keep";
    else if (i < r.pos) marks[fileId] = "delete";
    else delete marks[fileId];
    return { ...r, marks };
}

/** S: kept, and to be ranked properly in Compare. */
export const cullCompare = (r: CullRound, fileId: number): CullRound => ({
    ...r,
    marks: { ...r.marks, [fileId]: "compare" },
});

/** The review's click: going ↔ kept. */
export function cullReviewToggle(r: CullRound, fileId: number): CullRound {
    const marks = { ...r.marks };
    marks[fileId] = marks[fileId] === "delete" ? "keep" : "delete";
    return { ...r, marks };
}

export function cullSummary(r: CullRound): { delete: number; keep: number; compare: number } {
    const out = { delete: 0, keep: 0, compare: 0 };
    for (const f of r.files) {
        const m = r.marks[f.id];
        if (m) out[m]++;
    }
    return out;
}

/** The files marked for deletion, in round order. */
export const cullGoing = (r: CullRound): DbFile[] => r.files.filter((f) => r.marks[f.id] === "delete");

/** A file's record replaced (e.g. after a turn). */
export const cullReplace = (r: CullRound, file: DbFile): CullRound =>
    r.files.some((f) => f.id === file.id) ? { ...r, files: r.files.map((f) => (f.id === file.id ? file : f)) } : r;

/** Files gone from the library (deleted elsewhere): out of the round. */
export function cullDrop(r: CullRound, ids: Set<number>): CullRound {
    if (!r.files.some((f) => ids.has(f.id))) return r;
    const before = r.files.slice(0, r.pos).filter((f) => ids.has(f.id)).length;
    return { ...r, files: r.files.filter((f) => !ids.has(f.id)), pos: r.pos - before };
}
