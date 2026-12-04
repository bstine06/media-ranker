import React, { useEffect, useMemo, useState } from "react";
import type { DbFile } from "@renderer/shared/types/types";

// Hearts (the name stuck; the mark is Compare's icon now): "place this one
// properly" (main/hearts.ts), for the best and the worst alike, so not a
// like. S anywhere (a click in Sweep): Compare's mark stamps the file, and
// that's all that shows. No mark stays on a file; only Compare badges files
// still waiting. One undo step each.

/** Compare's mark, filled: two overlapping tiles, the back one lighter (the
 *  sidebar's CompareIcon is the same shape, outlined). */
export function CompareMark({ className = "", style }: { className?: string; style?: React.CSSProperties }): JSX.Element {
    return (
        <svg viewBox="0 0 24 24" className={className} style={style} fill="currentColor" aria-hidden>
            <rect x="2" y="2.5" width="12" height="15" rx="4" opacity="0.55" />
            <rect x="10" y="6.5" width="12" height="15" rx="4" />
        </svg>
    );
}

/**
 * A stamp in its (positioned) parent, centred on `at` (fractions of the
 * parent; the middle by default). `n` restarts it. `stick`: pops in and
 * stays (Sweep: it rides along with the file until that leaves the
 * screen); otherwise it floats up and fades.
 */
export function HeartStamp({
    n,
    size,
    at = { x: 0.5, y: 0.5 },
    stick = false,
}: {
    n: number;
    size: number;
    at?: { x: number; y: number };
    stick?: boolean;
}): JSX.Element {
    // Each stamp lands at its own tilt, -15° to 15°.
    const tilt = useMemo(() => Math.random() * 30 - 15, [n]);
    return (
        <CompareMark
            key={n}
            className="pointer-events-none absolute z-30 text-pink-500"
            style={{
                left: `${at.x * 100}%`,
                top: `${at.y * 100}%`,
                ["--tilt" as string]: `${tilt}deg`,
                width: size,
                height: size,
                filter: "drop-shadow(0 4px 18px rgba(0,0,0,0.45))",
                animation: stick ? "heart-stick 450ms ease-out forwards" : "heart-stamp 800ms ease-out forwards",
            }}
        />
    );
}

/** How big a stamp is in a lane this tall (Sweep): 8% of it, 26–56 px.
 *  Every other view uses the window's height, so its hearts match a
 *  one-lane Sweep's, whatever the file's shape or the box it's in. */
export const stampSize = (laneHeight: number): number => Math.max(26, Math.min(56, laneHeight * 0.08));

type StampAt = { id: number; rect: { left: number; top: number; width: number; height: number }; size: number };
const listeners = new Set<(s: StampAt) => void>();
let stampId = 0;

/**
 * Hearts a file. `at`: where to stamp it (centred on the media's element or
 * its box on screen); null: the caller draws its own stamp (Sweep's tiles
 * move).
 */
export function heartFile(file: DbFile, at: Element | DOMRect | null): void {
    window.api.heartFile(file.id).catch((err: unknown) => console.error("Heart failed:", err));
    if (!at) return;
    const r = at instanceof Element ? at.getBoundingClientRect() : at;
    const s: StampAt = {
        id: ++stampId,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        size: stampSize(window.innerHeight),
    };
    for (const l of listeners) l(s);
}

/** Draws the stamps heartFile asks for, over everything (once, in App). */
export function HeartStamps(): JSX.Element {
    const [stamps, setStamps] = useState<StampAt[]>([]);
    useEffect(() => {
        const on = (s: StampAt) => {
            setStamps((list) => [...list, s]);
            setTimeout(() => setStamps((list) => list.filter((x) => x.id !== s.id)), 900);
        };
        listeners.add(on);
        return () => {
            listeners.delete(on);
        };
    }, []);
    return (
        <>
            {stamps.map((s) => (
                <div key={s.id} className="pointer-events-none fixed z-[90]" style={s.rect}>
                    <HeartStamp n={s.id} size={s.size} />
                </div>
            ))}
        </>
    );
}

