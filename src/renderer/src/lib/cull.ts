import type { DbFile, TierSize } from "@renderer/shared/types/types";

// A cull round in Pass: the scope's lowest-ranked files, worst first.
// Stepping past a file (E) marks it for deletion; Space keeps it; S keeps it
// and puts it in Compare's queue. Nothing is deleted during the round: at
// the end, Review & delete shows what's going, and one confirm deletes it
// (one undo step). Marks live only as long as the round (which is saved,
// so it outlasts a restart: cullToSaved / cullFromSaved).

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

/** Held files (cull first, main/held.ts) for a folder's cull: the saved
 *  round if there is one (files held since come at the end), else all of
 *  them in the order they came in. */
export function heldRound(json: string | null, held: DbFile[]): CullRound | null {
    if (held.length === 0) return null;
    const saved = json ? cullFromSaved(json, held) : null;
    if (!saved) return { files: held, pos: 0, marks: {} };
    const inRound = new Set(saved.files.map((f) => f.id));
    const added = held.filter((f) => !inRound.has(f.id));
    return added.length > 0 ? { ...saved, files: [...saved.files, ...added] } : saved;
}

/** Review's Keep all: nothing is going. */
export function cullKeepAll(r: CullRound): CullRound {
    const marks = { ...r.marks };
    for (const id of Object.keys(marks)) if (marks[Number(id)] === "delete") marks[Number(id)] = "keep";
    return { ...r, marks };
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

/** The round as saved: file ids, the place, the marks. */
export interface SavedCull {
    v: 1;
    fileIds: number[];
    pos: number;
    marks: Record<number, CullMark>;
}

export const cullToSaved = (r: CullRound): string =>
    JSON.stringify({ v: 1, fileIds: r.files.map((f) => f.id), pos: r.pos, marks: r.marks } satisfies SavedCull);

/** The file ids a saved round needs (empty if it's unreadable). */
export function savedCullIds(json: string): number[] {
    try {
        const raw = JSON.parse(json);
        return raw?.v === 1 && Array.isArray(raw.fileIds) ? raw.fileIds.filter((x: unknown) => typeof x === "number") : [];
    } catch {
        return [];
    }
}

/** A saved round back, with `found` (the files still in the library, any
 *  order): the rest drop out and the place moves to match. Null if
 *  unreadable or nothing's left. */
export function cullFromSaved(json: string, found: DbFile[]): CullRound | null {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let raw: any;
    try {
        raw = JSON.parse(json);
    } catch {
        return null;
    }
    if (raw?.v !== 1 || !Array.isArray(raw.fileIds)) return null;
    const byId = new Map(found.map((f) => [f.id, f]));
    const ids: number[] = raw.fileIds;
    const files = ids.map((id) => byId.get(id)).filter((f): f is DbFile => !!f);
    if (files.length === 0) return null;
    const pos = Math.max(0, Math.min(Number(raw.pos) || 0, ids.length));
    const goneBefore = ids.slice(0, pos).filter((id) => !byId.has(id)).length;
    const marks: Record<number, CullMark> = {};
    for (const f of files) {
        const m = raw.marks?.[f.id];
        if (m === "delete" || m === "keep" || m === "compare") marks[f.id] = m;
    }
    return { files, pos: pos - goneBefore, marks };
}
