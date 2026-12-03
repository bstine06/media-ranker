import React, { useEffect, useRef, useState } from "react";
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

/** A stamp in the middle of its (positioned) parent; `n` restarts it. */
export function HeartStamp({ n, size }: { n: number; size: number }): JSX.Element {
    return (
        <HeartIcon
            key={n}
            className="pointer-events-none absolute left-1/2 top-1/2 z-30 text-pink-500"
            style={{
                width: size,
                height: size,
                filter: "drop-shadow(0 4px 18px rgba(0,0,0,0.45))",
                animation: "heart-stamp 800ms ease-out forwards",
            }}
        />
    );
}

/** How big a stamp is on media this size. */
export const stampSize = (w: number, h: number): number => Math.max(48, Math.min(140, Math.min(w, h) * 0.35));

type StampAt = { id: number; rect: { left: number; top: number; width: number; height: number } };
const listeners = new Set<(s: StampAt) => void>();
let stampId = 0;

/**
 * Hearts a file. `at`: where to stamp it (the media's element or its box on
 * screen); null: the caller draws its own stamp (Sweep's tiles move).
 */
export function heartFile(file: DbFile, at: Element | DOMRect | null): void {
    window.api.heartFile(file.id).catch((err: unknown) => console.error("Heart failed:", err));
    if (!at) return;
    const r = at instanceof Element ? at.getBoundingClientRect() : at;
    const s: StampAt = { id: ++stampId, rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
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
                    <HeartStamp n={s.id} size={stampSize(s.rect.width, s.rect.height)} />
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
    target: () => { file: DbFile; at: Element | DOMRect | null } | null,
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
            heartFile(t.file, t.at);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active]);
}
