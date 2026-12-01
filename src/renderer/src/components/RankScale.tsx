import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DbFile } from "@renderer/shared/types/types";
import { makeLens, mix, placeOn, posOf, type Lens, type Pos } from "@renderer/lib/rankScale";

// Compare's scale, on the line between two files (with three, the same scale
// on both lines; lib/rankScale): each
// file's mark on its own side, with its number: a bar along the line that
// shrinks, and a tick across it that grows, as it settles. On a pick they glide to
// their new places; the lens holds still meanwhile and is made anew for the
// next pair.

/** A refit moving a file a little while its pair is up. */
const DRIFT_MS = 400;

const sameIds = (a: number[] | null, b: number[]): boolean =>
    a?.length === b.length && a.every((id, i) => id === b[i]);

/** What's on the scale: kept outside the drawing, which is taken out and put
 *  back when it's lifted above a file view's flight. */
export class ScaleState {
    ids: number[] | null = null;
    total = 0;
    lens: Lens | null = null;
    from: Pos[] = [];
    to: Pos[] = [];
    start = 0;
    ms = 0;
    shownAt = 0;
    /** A new pair's marks fade in over this, as its pictures come in. */
    appearMs = 0;
    /** Where files were last seen (an undone pick glides back from there). */
    last = new Map<number, Pos>();
    /** The next change is a pick's (it takes the transition's time). */
    picking = false;
    /** A pick is being saved: the places as they are, no preview. */
    saving = false;
    listeners = new Set<() => void>();

    now(): Pos[] {
        const t = this.ms > 0 ? Math.min(1, (performance.now() - this.start) / this.ms) : 1;
        const k = 1 - (1 - t) ** 3;
        return this.to.map((p, i) => mix(this.from[i], p, k));
    }
    get moving(): boolean {
        const t = performance.now();
        return t - this.start < this.ms || t - this.shownAt < this.appearMs;
    }
    show(ids: number[], total: number, places: Pos[], glideFrom: Pos[] | null, ms: number): void {
        const same = sameIds(this.ids, ids);
        const t = performance.now();
        if (same) {
            this.from = this.now();
        } else {
            this.lens = makeLens(places, total);
            this.from = glideFrom ?? places;
            this.shownAt = t;
        }
        this.ids = ids;
        this.total = total;
        this.to = places;
        this.start = t;
        this.ms = same || glideFrom ? ms : 0;
        ids.forEach((id, i) => {
            this.last.delete(id);
            this.last.set(id, places[i]);
        });
        while (this.last.size > 400) this.last.delete(this.last.keys().next().value as number);
        this.changed();
    }
    /** As it is now, for a set on its way out. */
    frozen(): ScaleState {
        const s = Object.assign(new ScaleState(), this, { listeners: new Set<() => void>(), appearMs: 0, ms: 0 });
        return s;
    }
    /** To the end of the glide, now. */
    settle(): void {
        this.ms = 0;
        this.changed();
    }
    clear(): void {
        this.ids = null;
        this.lens = null;
        this.changed();
    }
    changed(): void {
        this.listeners.forEach((f) => f());
    }
}

/** The scale for the pair on screen, kept up to date. `glideMs`: how long a
 *  pick's glide takes. `undone`: set when a pick was undone (the pair coming
 *  back glides from where its files were). */
export function useRankScale(
    pair: DbFile[] | null,
    on: boolean,
    glideMs: number,
    appearMs: number,
    undone: React.MutableRefObject<boolean>,
    /** The ones dropped so far: shown as if that were saved. */
    dropped: number[],
    /** Everything this set is about (the pair is what the scale shows). */
    all: number[],
): ScaleState {
    const [state] = useState(() => new ScaleState());
    const key = pair ? pair.map((f) => f.id).join(",") : "";
    state.appearMs = appearMs;
    const glide = useRef(glideMs);
    glide.current = glideMs;
    const seq = useRef(0);
    const droppedRef = useRef(dropped);
    droppedRef.current = dropped;
    const allRef = useRef(all);
    allRef.current = all;
    const droppedKey = dropped.join(",");
    const loadRef = useRef<() => void>(() => {});
    useEffect(() => {
        const ids = key ? key.split(",").map(Number) : [];
        if (!on || ids.length < 2) {
            seq.current++;
            loadRef.current = () => {};
            state.clear();
            return;
        }
        const load = (): void => {
            const n = ++seq.current;
            const out = state.saving ? [] : droppedRef.current;
            (out.length > 0 ? window.api.previewDrops(allRef.current, out, ids) : window.api.getRankPlaces(ids))
                .then(({ total, places }) => {
                    if (n !== seq.current) return;
                    if (total < 2 || places.length !== ids.length) return state.clear();
                    const pos = places.map(posOf);
                    const fresh = !sameIds(state.ids, ids);
                    const back = fresh && undone.current ? ids.map((id) => state.last.get(id)) : [];
                    if (fresh) undone.current = false;
                    const from = back.length === ids.length && back.every(Boolean) ? (back as Pos[]) : null;
                    // A pick's glide isn't cut off by the refit that follows it.
                    const left = fresh ? 0 : state.start + state.ms - performance.now();
                    const ms = glide.current === 0 ? 0 : fresh || state.picking ? glide.current : left > 0 ? left : DRIFT_MS;
                    state.picking = false;
                    state.show(ids, total, pos, from, ms);
                })
                .catch(() => {});
        };
        loadRef.current = load;
        load();
        return window.api.onRanksChanged(load);
    }, [state, key, on, undone]);
    // One dropped, or brought back: the marks move at once.
    const shownDrops = useRef(droppedKey);
    useEffect(() => {
        if (shownDrops.current === droppedKey) return;
        shownDrops.current = droppedKey;
        if (state.saving) return;
        state.picking = true;
        loadRef.current();
    }, [state, droppedKey]);
    return state;
}
/** Half the drawing's width. */
const HALF = 100;
/** Full height: the ends just clear of the focus line at the top. (A number
 *  there moves in so it isn't cut off.) */
const PAD = 5;
const LABEL_ROOM = 12;
/** A mark's lines' thickness, and its tick's width once settled (px). */
const THIN = 1;
const FAT = 12;
/** The longest a mark gets, of the whole height. */
const MAX_BLOCK = 0.1;

/** `left` / `right`: the file with its mark on that side (none, for now). `style`: where its line is. */
export function RankScale({
    state,
    left,
    right,
    line = true,
    style,
}: {
    state: ScaleState;
    left: number | null;
    right: number | null;
    /** Its line (off when another one is on the same spot). */
    line?: boolean;
    style: React.CSSProperties;
}): JSX.Element {
    const sides = useRef({ left, right, line });
    sides.current = { left, right, line };
    const askRef = useRef<() => void>(() => {});
    useLayoutEffect(() => askRef.current(), [left, right, line]);
    const ref = useRef<HTMLCanvasElement>(null);
    useLayoutEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;
        let raf = 0;
        const draw = (): void => {
            raf = 0;
            const h = canvas.clientHeight;
            const dpr = window.devicePixelRatio || 1;
            if (canvas.width !== Math.round(HALF * 2 * dpr) || canvas.height !== Math.round(h * dpr)) {
                canvas.width = Math.round(HALF * 2 * dpr);
                canvas.height = Math.round(h * dpr);
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, HALF * 2, h);
            const { lens } = state;
            const inner = h - PAD * 2;
            if (!lens || inner < 60) return;
            const yOf = (rank: number): number => PAD + placeOn(lens, rank) * inner;

            ctx.lineWidth = 1;
            const line = (x1: number, y1: number, x2: number, y2: number, style: string, w = 1): void => {
                ctx.lineWidth = w;
                ctx.strokeStyle = style;
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.stroke();
            };
            // A soft dark edge, so it reads over bright pictures.
            if (sides.current.line) {
                line(HALF, 0, HALF, h, "rgba(0,0,0,0.35)", 5);
                line(HALF, 0, HALF, h, "rgba(255,255,255,0.35)");
            }

            const appear = state.appearMs > 0 ? Math.min(1, (performance.now() - state.shownAt) / state.appearMs) : 1;
            state.now().forEach((p, i) => {
                const id = state.ids?.[i];
                const dir = id === sides.current.left ? -1 : id === sides.current.right ? 1 : 0;
                if (dir === 0) return;
                const y = yOf(p.rank);
                ctx.globalAlpha = appear;
                // A bar along the line that shrinks as the file settles, and a
                // tick across it that grows (more towards the end),
                // drawn as one shape (one edge, one fill: no overlap shows).
                // Fainter if it has never been compared.
                const length = THIN + Math.max(0, inner * MAX_BLOCK - THIN) * p.toGo;
                const wide = THIN + (FAT - THIN) * (1 - p.toGo) ** 4;
                const top = Math.max(0, y - length / 2);
                const bottom = Math.min(h, y + length / 2);
                const shape = (grow: number): void => {
                    const box = (w: number, t: number, b: number): void =>
                        ctx.rect((dir < 0 ? HALF - 1 - w : HALF + 1) - grow, t - grow, w + grow * 2, b - t + grow * 2);
                    ctx.beginPath();
                    box(THIN, top, bottom);
                    box(wide, y - THIN / 2, y + THIN / 2);
                    ctx.fill();
                };
                ctx.fillStyle = "rgba(0,0,0,0.5)";
                shape(1);
                ctx.fillStyle = `rgba(255,255,255,${0.35 + 0.65 * p.tick})`;
                shape(0);
                if (p.tick > 0.01) {
                    ctx.globalAlpha = appear * p.tick;
                    const text = `${p.unsure > 0.5 ? "~" : ""}#${Math.max(1, Math.round(p.rank)).toLocaleString()}`;
                    ctx.font = "500 11px ui-sans-serif, system-ui, -apple-system, sans-serif";
                    ctx.textBaseline = "middle";
                    ctx.textAlign = dir < 0 ? "right" : "left";
                    const w = ctx.measureText(text).width + 14;
                    const x = HALF + dir * (FAT + 5);
                    const ly = Math.max(LABEL_ROOM, Math.min(h - LABEL_ROOM, y));
                    ctx.fillStyle = "rgba(0,0,0,0.6)";
                    ctx.beginPath();
                    ctx.roundRect(dir < 0 ? x - w : x, ly - 9, w, 18, 9);
                    ctx.fill();
                    ctx.fillStyle = "rgba(255,255,255,0.9)";
                    ctx.fillText(text, x + dir * 7, ly + 0.5);
                }
                ctx.globalAlpha = 1;
            });
            if (state.moving) raf = requestAnimationFrame(draw);
        };
        const ask = (): void => {
            if (!raf) raf = requestAnimationFrame(draw);
        };
        draw();
        askRef.current = ask;
        state.listeners.add(ask);
        const ro = new ResizeObserver(() => {
            cancelAnimationFrame(raf);
            draw();
        });
        ro.observe(canvas);
        return () => {
            state.listeners.delete(ask);
            ro.disconnect();
            cancelAnimationFrame(raf);
        };
    }, [state]);
    return (
        <canvas
            ref={ref}
            className="pointer-events-none absolute inset-y-0 z-30 h-full"
            style={{ ...style, width: HALF * 2, marginLeft: -HALF }}
        />
    );
}
