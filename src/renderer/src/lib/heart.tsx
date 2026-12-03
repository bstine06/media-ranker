import React, { useEffect, useMemo, useRef, useState } from "react";
import type { DbFile } from "@renderer/shared/types/types";
import { KEYS, isTyping } from "./keys";

// Hearts: "place this one properly" (main/hearts.ts). S anywhere (a click in
// Sweep): a heart stamp flashes on the file, and that's all that shows. No
// "liked" mark stays on a file; only Compare badges files still waiting.
// One undo step each.

/** The heart, filled. */
export function HeartIcon({ className = "", style }: { className?: string; style?: React.CSSProperties }): JSX.Element {
    return (
        <svg viewBox="0 0 24 24" className={className} style={style} fill="currentColor" aria-hidden>
            <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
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
        <HeartIcon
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

/** How big a stamp is in a container (a lane, a Compare column, the file
 *  view's media area) this tall: the same for every file in it, whatever
 *  its shape. */
export const stampSize = (containerHeight: number): number => Math.max(40, Math.min(140, containerHeight * 0.3));

/** Sweep's stamps: much smaller (they stay on the file, near the heart
 *  cursor's size rather than a splash over the picture). */
export const sweepStampSize = (laneHeight: number): number => Math.max(26, Math.min(56, laneHeight * 0.08));

type StampAt = { id: number; rect: { left: number; top: number; width: number; height: number }; size: number };
const listeners = new Set<(s: StampAt) => void>();
let stampId = 0;

/**
 * Hearts a file. `at`: where to stamp it (centred on the media's element or
 * its box on screen); null: the caller draws its own stamp (Sweep's tiles
 * move). `sizeBy`: the container whose height sets the stamp's size (by
 * default `at` itself), so files of any shape get the same size heart.
 */
export function heartFile(file: DbFile, at: Element | DOMRect | null, sizeBy?: Element | null): void {
    window.api.heartFile(file.id).catch((err: unknown) => console.error("Heart failed:", err));
    if (!at) return;
    const r = at instanceof Element ? at.getBoundingClientRect() : at;
    const h = sizeBy ? sizeBy.getBoundingClientRect().height : r.height;
    const s: StampAt = {
        id: ++stampId,
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        size: stampSize(h),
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

/**
 * S hearts the view's file while `active`. `target`: the file and where it
 * is on screen, or null (nothing to heart).
 */
export function useHeartKey(
    active: boolean,
    target: () => { file: DbFile; at: Element | DOMRect | null; sizeBy?: Element | null } | null,
): void {
    const targetRef = useRef(target);
    targetRef.current = target;
    useEffect(() => {
        if (!active) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.code !== KEYS.heart || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
            if (isTyping() || document.querySelector("[data-modal]")) return;
            const t = targetRef.current();
            if (!t) return;
            e.preventDefault();
            heartFile(t.file, t.at, t.sizeBy);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active]);
}
