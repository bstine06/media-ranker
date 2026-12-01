import type { RankPlace } from "@renderer/shared/types/types";

// Compare's scale: the whole library as one line, #1 at the top, the last
// at the bottom, with a lens: the stretch around each file is magnified and
// the rest squeezed to make room. The ends never move.

/** How much of the line each file's stretch takes (40% for both). */
const SHARE = 0.2;
/** A stretch covers this many places either side, at least, … */
const REACH = 20;
/** … and this share of the library. */
const REACH_SHARE = 0.005;

interface Bump {
    center: number;
    half: number;
    amount: number;
}

export interface Lens {
    total: number;
    bumps: Bump[];
    mass: number;
}

/** 0 at -1, 1 at 1, smooth: a raised cosine's running total. */
const ramp = (t: number): number =>
    t <= -1 ? 0 : t >= 1 ? 1 : 0.5 * (t + 1 + Math.sin(Math.PI * t) / Math.PI);

export const fractionOf = (rank: number, total: number): number =>
    total > 1 ? Math.max(0, Math.min(1, (rank - 1) / (total - 1))) : 0.5;

/** The lens for these files. One that could be nearly anywhere (a wide band)
 *  isn't magnified: there's nothing exact to look at yet. */
export function makeLens(places: Pos[], total: number): Lens {
    const n = places.length;
    const wanted = places.map((p) => ({
        center: fractionOf(p.rank, total),
        half: Math.max(REACH / Math.max(1, total), REACH_SHARE, ((p.lo < p.hi ? p.hi - p.lo : 0) / Math.max(1, total)) * 0.6),
    }));
    // The share each takes of the stretched line: mass = 1 + what's added.
    const used = wanted.filter((w) => 2 * w.half < SHARE);
    const mass0 = (1 - 2 * used.reduce((s, w) => s + w.half, 0)) / (1 - Math.min(n, used.length) * SHARE);
    const bumps: Bump[] = used
        .map((w) => ({ ...w, amount: Math.max(0, SHARE * mass0 - 2 * w.half) }))
        .filter((b) => b.amount > 0);
    const lens: Lens = { total, bumps, mass: 1 };
    lens.mass = raw(lens, 1);
    return lens;
}

function raw(lens: Lens, u: number): number {
    let y = u;
    for (const b of lens.bumps) y += b.amount * (ramp((u - b.center) / b.half) - ramp(-b.center / b.half));
    return y;
}

/** Where a rank is on the line: 0 (top) to 1 (bottom). */
export const placeOn = (lens: Lens, rank: number): number => raw(lens, fractionOf(rank, lens.total)) / lens.mass;

/** The ruler's marks: places on the line, and how big each is (0–1). Round
 *  ranks, finer ones only where the lens gives them room. */
export function rulerMarks(lens: Lens, height: number): { y: number; size: number }[] {
    const { total } = lens;
    if (total < 2) return [];
    const marks: { y: number; size: number }[] = [];
    const taken = new Set<number>();
    const steps: number[] = [];
    for (let p = 1; p <= total; p *= 10) steps.push(p, p * 5);
    steps.reverse();
    const ranges = lens.bumps.map((b) => [
        Math.max(1, Math.floor(1 + (b.center - b.half) * (total - 1))),
        Math.min(total, Math.ceil(1 + (b.center + b.half) * (total - 1))),
    ]);
    for (const step of steps) {
        if (step >= total) continue;
        const spans = total / step <= 400 ? [[1, total]] : ranges;
        for (const [from, to] of spans) {
            for (let r = Math.max(step, Math.ceil(from / step) * step); r <= to; r += step) {
                if (taken.has(r)) continue;
                const y = placeOn(lens, r);
                // Room for it and its neighbours of the same step?
                const gap = Math.min(
                    y - placeOn(lens, Math.max(1, r - step)),
                    placeOn(lens, Math.min(total, r + step)) - y || Infinity,
                );
                if (gap * height < 4.5) continue;
                taken.add(r);
                marks.push({ y, size: Math.min(1, (gap * height) / 40) });
            }
        }
    }
    return marks;
}

/** A file on the scale, every value between two states while it glides. */
export interface Pos {
    rank: number;
    lo: number;
    hi: number;
    /** 1: has a tick (it has been compared). */
    tick: number;
    /** 1: unsettled (its band shows). */
    unsure: number;
}

export function posOf(p: RankPlace): Pos {
    const middle = (p.lo + p.hi) / 2;
    const rank = p.rank ?? middle;
    return p.settled
        ? { rank, lo: rank, hi: rank, tick: 1, unsure: 0 }
        : { rank, lo: Math.min(p.lo, rank), hi: Math.max(p.hi, rank), tick: p.rank === null ? 0 : 1, unsure: 1 };
}

export const mix = (a: Pos, b: Pos, k: number): Pos => ({
    rank: a.rank + (b.rank - a.rank) * k,
    lo: a.lo + (b.lo - a.lo) * k,
    hi: a.hi + (b.hi - a.hi) * k,
    tick: a.tick + (b.tick - a.tick) * k,
    unsure: a.unsure + (b.unsure - a.unsure) * k,
});
