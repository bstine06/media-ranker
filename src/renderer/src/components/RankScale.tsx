import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DbFile } from "@renderer/shared/types/types";
import { makeLens, mix, placeOn, posOf, rulerMarks, type Lens, type Pos } from "@renderer/lib/rankScale";

// Compare's scale, on the line between the two sides (lib/rankScale): each
// file's mark on its own side, with its number: a swelling of the line where
// it could be, sharpening to a spike as it settles. On a pick they glide to
// their new places; the lens holds still meanwhile and is made anew for the
// next pair.

/** A refit moving a file a little while its pair is up. */
const DRIFT_MS = 400;
const APPEAR_MS = 140;

/** What's on the scale: kept outside the drawing, which is taken out and put
 *  back when it's lifted above a file view's flight. */
export class ScaleState {
    ids: [number, number] | null = null;
    total = 0;
    lens: Lens | null = null;
    from: Pos[] = [];
    to: Pos[] = [];
    start = 0;
    ms = 0;
    shownAt = 0;
    /** Where files were last seen (an undone pick glides back from there). */
    last = new Map<number, Pos>();
    /** The next change is a pick's (it takes the transition's time). */
    picking = false;
    listeners = new Set<() => void>();

    now(): Pos[] {
        const t = this.ms > 0 ? Math.min(1, (performance.now() - this.start) / this.ms) : 1;
        const k = 1 - (1 - t) ** 3;
        return this.to.map((p, i) => mix(this.from[i], p, k));
    }
    get moving(): boolean {
        const t = performance.now();
        return t - this.start < this.ms || t - this.shownAt < APPEAR_MS;
    }
    show(ids: [number, number], total: number, places: Pos[], glideFrom: Pos[] | null, ms: number): void {
        const same = this.ids?.[0] === ids[0] && this.ids?.[1] === ids[1];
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
    pair: [DbFile, DbFile] | null,
    on: boolean,
    glideMs: number,
    undone: React.MutableRefObject<boolean>,
): ScaleState {
    const [state] = useState(() => new ScaleState());
    const a = pair?.[0].id;
    const b = pair?.[1].id;
    const glide = useRef(glideMs);
    glide.current = glideMs;
    const seq = useRef(0);
    useEffect(() => {
        if (!on || a == null || b == null) {
            seq.current++;
            state.clear();
            return;
        }
        const load = (): void => {
            const n = ++seq.current;
            window.api
                .getRankPlaces([a, b])
                .then(({ total, places }) => {
                    if (n !== seq.current) return;
                    if (total < 2 || places.length !== 2) return state.clear();
                    const pos = places.map(posOf);
                    const fresh = state.ids?.[0] !== a || state.ids?.[1] !== b;
                    const back = fresh && undone.current ? [a, b].map((id) => state.last.get(id)) : [];
                    if (fresh) undone.current = false;
                    const from = back.length === 2 && back.every(Boolean) ? (back as Pos[]) : null;
                    // A pick's glide isn't cut off by the refit that follows it.
                    const left = fresh ? 0 : state.start + state.ms - performance.now();
                    const ms = glide.current === 0 ? 0 : fresh || state.picking ? glide.current : left > 0 ? left : DRIFT_MS;
                    state.picking = false;
                    state.show([a, b], total, pos, from, ms);
                })
                .catch(() => {});
        };
        load();
        return window.api.onRanksChanged(load);
    }, [state, a, b, on, undone]);
    return state;
}
/** Half the drawing's width. */
const HALF = 90;
/** Full height: the ends just clear of the focus line at the top. (A number
 *  there moves in so it isn't cut off.) */
const PAD = 5;
const LABEL_ROOM = 12;
/** Half a settled file's spike at its base, px. */
const SPIKE = 1.5;

export function RankScale({ state }: { state: ScaleState }): JSX.Element {
    const ref = useRef<HTMLCanvasElement>(null);
    useLayoutEffect(() => {
        const canvas = ref.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;
        let raf = 0;
        let marksFor: { lens: Lens; h: number; marks: { y: number; size: number }[] } | null = null;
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
            line(HALF, 0, HALF, h, "rgba(0,0,0,0.35)", 5);
            if (marksFor?.lens !== lens || marksFor.h !== inner) {
                marksFor = { lens, h: inner, marks: rulerMarks(lens, inner) };
            }
            for (const m of marksFor.marks) {
                const y = Math.round(PAD + m.y * inner) + 0.5;
                const r = 2 + m.size * 4;
                line(HALF - r, y, HALF + r, y, `rgba(255,255,255,${0.14 + m.size * 0.2})`);
            }
            line(HALF, 0, HALF, h, "rgba(255,255,255,0.35)");
            for (const y of [PAD, h - PAD]) line(HALF - 5, y, HALF + 5, y, "rgba(255,255,255,0.45)");

            const appear = Math.min(1, (performance.now() - state.shownAt) / APPEAR_MS);
            state.now().forEach((p, i) => {
                const dir = i === 0 ? -1 : 1;
                const y = yOf(p.rank);
                ctx.globalAlpha = appear;
                // One shape: the line swells where the file could be, most
                // where it likeliest is. The surer, the shorter and further
                // out, down to a spike (settled).
                const up = Math.max(SPIKE, y - yOf(p.lo));
                const down = Math.max(SPIKE, yOf(p.hi) - y);
                const sharp = Math.pow(SPIKE / ((up + down) / 2), 0.42);
                const peak = 2.4 + (6.6 + 8 * sharp) * p.tick;
                // A narrow bump with a rounded tip at its rank (narrower than
                // it's really unsure: easier to read), a round-ended needle
                // once sharp. Never compared: no rank, just the swelling.
                const needle = sharp * sharp;
                const out = (t: number): number => {
                    const round = Math.cos((Math.PI * t) / 2);
                    const bump = Math.exp(-((t * 5.5) ** 2)) * (1 - needle) + Math.pow(round, 0.6) * needle;
                    const flat = 2.4 * (1 - p.tick);
                    return HALF + dir * (flat * round ** 2 + (peak - flat) * bump);
                };
                const edge: [number, number][] = [];
                for (let k = -40; k <= 40; k++) {
                    const t = (k / 40) ** 2; // (closer together near the tip)
                    edge.push([t === 1 ? HALF : out(t), y + t * (k < 0 ? -up : down)]);
                }
                // Outlined where it stands out from the line.
                ctx.beginPath();
                edge.filter(([x]) => Math.abs(x - HALF) > 1).forEach(([x, ey]) => ctx.lineTo(x, ey));
                ctx.lineJoin = "round";
                ctx.lineWidth = 1.5;
                ctx.strokeStyle = "rgba(0,0,0,0.5)";
                ctx.stroke();
                ctx.beginPath();
                edge.forEach(([x, ey]) => ctx.lineTo(x, ey));
                ctx.closePath();
                ctx.fillStyle = "#fff";
                ctx.fill();
                if (p.tick > 0.01) {
                    ctx.globalAlpha = appear * p.tick;
                    const text = `${p.unsure > 0.5 ? "~" : ""}#${Math.max(1, Math.round(p.rank)).toLocaleString()}`;
                    ctx.font = "500 11px ui-sans-serif, system-ui, -apple-system, sans-serif";
                    ctx.textBaseline = "middle";
                    ctx.textAlign = dir < 0 ? "right" : "left";
                    const w = ctx.measureText(text).width + 14;
                    const x = HALF + dir * (peak + 4);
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
            className="pointer-events-none absolute inset-y-0 left-1/2 z-30 h-full"
            style={{ width: HALF * 2, marginLeft: -HALF }}
        />
    );
}
