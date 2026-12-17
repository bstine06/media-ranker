import type { DbFile } from "@renderer/shared/types/types";

// A duplicates round (Pass lobby → Cull → Duplicates): each group of
// near-copies, two at a time, winner stays. The copy kept meets the group's
// next one; the other is marked to go. Keep both: that one isn't a copy, it
// leaves the group and stays. Nothing happens until the end, where the
// copies going are reviewed and deleted in one step, each leaving its tags,
// noes and picks to its group's last copy standing (main: duplicates:finish).

export interface DupGroup {
    files: DbFile[];
    /** The copy kept so far (an index into files). */
    winner: number;
    /** The one it meets now; files.length when the group is done. */
    next: number;
    /** Marked to go (ids). */
    going: number[];
    /** Kept as not a copy, with the copy it was shown against: [kept so far, it]. */
    apart: [number, number][];
}

export interface DupRound {
    groups: DupGroup[];
    /** The group on screen; groups.length at the end. */
    pos: number;
    /** Copies taken back in the review (kept after all). */
    spared: number[];
}

export function startDupRound(groups: DbFile[][]): DupRound {
    return {
        groups: groups.filter((g) => g.length > 1).map((files) => ({ files, winner: 0, next: 1, going: [], apart: [] })),
        pos: 0,
        spared: [],
    };
}

export const dupAtEnd = (r: DupRound): boolean => r.pos >= r.groups.length;

/** The two shown now: [the copy kept so far, the next], or null at the end. */
export function dupPair(r: DupRound): [DbFile, DbFile] | null {
    const g = r.groups[r.pos];
    if (!g) return null;
    return [g.files[g.winner], g.files[g.next]];
}

function advance(r: DupRound, g: DupGroup): DupRound {
    const groups = r.groups.slice();
    groups[r.pos] = g;
    // Done with this group: on to the next.
    return { ...r, groups, pos: g.next >= g.files.length ? r.pos + 1 : r.pos };
}

/** Keep `fileId` (one of the two shown): the other is marked to go. */
export function dupKeep(r: DupRound, fileId: number): DupRound {
    const g = r.groups[r.pos];
    if (!g) return r;
    const a = g.files[g.winner];
    const b = g.files[g.next];
    if (fileId !== a.id && fileId !== b.id) return r;
    const keepB = fileId === b.id;
    return advance(r, {
        ...g,
        winner: keepB ? g.next : g.winner,
        next: g.next + 1,
        going: [...g.going, keepB ? a.id : b.id],
    });
}

/** Keep both: the next one isn't a copy; it stays, and leaves the group. */
export function dupKeepBoth(r: DupRound): DupRound {
    const g = r.groups[r.pos];
    if (!g) return r;
    return advance(r, { ...g, next: g.next + 1, apart: [...g.apart, [g.files[g.winner].id, g.files[g.next].id]] });
}

/** Every copy marked to go, with the copy it leaves its answers to. */
export function dupGoing(r: DupRound): { file: DbFile; keep: DbFile }[] {
    return r.groups.flatMap((g) =>
        g.going.map((id) => ({ file: g.files.find((f) => f.id === id)!, keep: g.files[g.winner] })),
    );
}

/** In the review: keep one after all (again: it goes again). */
export function dupToggleSpared(r: DupRound, fileId: number): DupRound {
    return {
        ...r,
        spared: r.spared.includes(fileId) ? r.spared.filter((id) => id !== fileId) : [...r.spared, fileId],
    };
}

/** What the end sends: copies going (not spared) into their keepers, and
 *  pairs kept as not copies. */
export function dupFinish(r: DupRound): { merges: { keep: number; drop: number }[]; apart: [number, number][] } {
    return {
        merges: dupGoing(r)
            .filter((x) => !r.spared.includes(x.file.id))
            .map((x) => ({ keep: x.keep.id, drop: x.file.id })),
        apart: r.groups.flatMap((g) => g.apart),
    };
}

/** A file deleted or moved out elsewhere: out of its group. A group left with
 *  one copy (or none to meet) is done. */
export function dupDrop(r: DupRound, fileId: number): DupRound {
    let pos = r.pos;
    const groups = r.groups.map((g, gi) => {
        const i = g.files.findIndex((f) => f.id === fileId);
        if (i < 0) return g;
        // The kept copy so far went: the next one takes its place.
        const files = g.files.filter((f) => f.id !== fileId);
        let winner = g.winner > i ? g.winner - 1 : g.winner;
        let next = g.next > i ? g.next - 1 : g.next;
        if (i === g.winner) {
            winner = Math.min(next, files.length - 1);
            next = winner + 1;
        }
        const out = { ...g, files, winner, next, going: g.going.filter((id) => id !== fileId) };
        if (gi === pos && out.next >= out.files.length) pos = gi + 1;
        return out;
    });
    return { ...r, groups, pos };
}

/** Counts for the strip and the end card. */
export function dupSummary(r: DupRound): { going: number; apart: number; groups: number } {
    return {
        going: r.groups.reduce((n, g) => n + g.going.length, 0) - r.spared.length,
        apart: r.groups.reduce((n, g) => n + g.apart.length, 0),
        groups: r.groups.length,
    };
}
