import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DbFile } from "@renderer/shared/types/types";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { KEYS, isTyping } from "@renderer/lib/keys";
import { toThumbnailUrl } from "@renderer/lib/media";
import { turnedAspect } from "@renderer/lib/turn";

// Pieces shared by Sweep's moving lanes and the stepped lanes (a tag
// round, a cull), so they look and behave the same: a file's shape before
// it loads, F / Esc full screen, and the stepped lane's sizing, row and
// glide. (The media in a tile is the file's media layer player.)

/** A file's own shape (width / height, unturned) from its thumbnail,
 *  before the media itself loads. Tiles take the turned shape from it
 *  (lib/turn: turnedAspect). */
export async function measureAspect(file: DbFile): Promise<number> {
    const fallback = file.media_type === "video" ? 16 / 9 : 1;
    const path = await window.api.getThumbnailPath(file.content_hash);
    if (!path) return fallback;
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () =>
            resolve(img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : fallback);
        img.onerror = () => resolve(fallback);
        img.src = toThumbnailUrl(path);
    });
}

/**
 * F: full screen (the window's own, with the sidebar hidden by the app).
 * Esc leaves it (and first closes the file view, if one is open over the
 * view). Leaving the view leaves full screen too. Only a full screen F
 * started is undone; one the user chose themselves stays.
 */
export function useLaneFullscreen({
    active,
    immersive,
    setImmersive,
    pickingRef,
    inspected,
    closeInspected,
    ownKeys = false,
}: {
    active: boolean;
    immersive: boolean;
    setImmersive: (on: boolean) => void;
    pickingRef: React.MutableRefObject<boolean>;
    /** A file view open over the lane: Esc closes it, F waits. */
    inspected: boolean;
    closeInspected: () => void;
    /** The view closes its file view itself (its Esc and G are left alone). */
    ownKeys?: boolean;
}): { fullscreen: boolean; setFullscreen: (on: boolean) => void } {
    const fullscreen = immersive;
    const byUs = useRef(false);
    const setFullscreen = useCallback(
        (on: boolean) => {
            setImmersive(on);
            if (on) {
                byUs.current = true;
                window.api.setFullscreen(true);
            } else if (byUs.current) {
                byUs.current = false;
                window.api.setFullscreen(false);
            }
        },
        [setImmersive],
    );
    // The window left full screen some other way (the green button).
    useEffect(() => {
        if (!immersive) byUs.current = false;
    }, [immersive]);
    // Leaving the view leaves full screen: only when this view goes from
    // active to inactive. (Every lane view stays mounted; one that's merely
    // inactive mustn't undo another view's full screen.)
    const wasActive = useRef(active);
    useEffect(() => {
        if (wasActive.current && !active && immersive) setFullscreen(false);
        wasActive.current = active;
    }, [active, immersive, setFullscreen]);
    useEffect(() => {
        if (!active) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (inspected && ownKeys) return;
            if (inspected) {
                // Esc, or G again (it opened it), closes the file view.
                if (e.code === "Escape") closeInspected();
                else if (
                    e.code === "KeyG" &&
                    !e.repeat &&
                    !pickingRef.current &&
                    !isTyping() &&
                    !document.querySelector("[data-modal]")
                ) {
                    e.preventDefault();
                    // Nothing else gets this press: the view's own G comes
                    // back on as the file view closes and would open it again.
                    e.stopPropagation();
                    closeInspected();
                }
                return;
            }
            if (pickingRef.current || isTyping()) return;
            // A dialog (or a pass's look at a collection) keeps its keys.
            if (document.querySelector("[data-modal]")) return;
            if (e.code === KEYS.fullscreen && !e.repeat) {
                e.preventDefault();
                setFullscreen(!fullscreen);
            } else if (e.code === "Escape" && fullscreen) {
                e.preventDefault();
                setFullscreen(false);
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [active, inspected, closeInspected, ownKeys, fullscreen, setFullscreen, pickingRef]);
    return { fullscreen, setFullscreen };
}

// ── The stepped lane (a tag round, a cull) ──────────────────────────────

/** A step's slide. */
export const GLIDE_MS = 280;
export const GLIDE_EASE = "cubic-bezier(0.25, 0.8, 0.3, 1)";

/** The element's size, kept up to date (a hidden one keeps its last size:
 *  nothing jumps on coming back). */
export function useBoxSize(ref: React.RefObject<HTMLElement>): { width: number; height: number } {
    const [box, setBox] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) return;
        const ro = new ResizeObserver(() => {
            if (el.clientWidth > 0) setBox({ width: el.clientWidth, height: el.clientHeight });
        });
        ro.observe(el);
        setBox({ width: el.clientWidth, height: el.clientHeight });
        return () => ro.disconnect();
    }, [ref]);
    return box;
}

/** The shapes of the files in the lane: measured from thumbnails, then
 *  each player's own (onShape). aspectOf: the turned shape a tile takes. */
export function useAspects(files: DbFile[]): {
    aspectOf: (file: DbFile) => number;
    onShape: (id: number, aspect: number) => void;
} {
    const [aspects, setAspects] = useState<Record<number, number>>({});
    const ids = files.map((f) => f.id).join(",");
    useEffect(() => {
        const need = files.filter((f) => aspects[f.id] == null);
        if (need.length === 0) return;
        let gone = false;
        Promise.all(need.map(async (f) => [f.id, await measureAspect(f)] as const)).then((rows) => {
            if (!gone) setAspects((a) => ({ ...a, ...Object.fromEntries(rows) }));
        });
        return () => {
            gone = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ids]);
    const onShape = useCallback((id: number, aspect: number) => {
        setAspects((a) => (Math.abs((a[id] ?? 0) - aspect) < 0.01 ? a : { ...a, [id]: aspect }));
    }, []);
    const aspectOf = (f: DbFile) => turnedAspect(f, aspects[f.id] ?? (f.media_type === "video" ? 16 / 9 : 1));
    return { aspectOf, onShape };
}

export interface LaneSlot {
    w: number;
    h: number;
    /** The media's top inside the tile (centred). */
    top: number;
}

/** A tile's size, the same wherever it is in the lane: full height, unless
 *  that would be wider than the screen; then one screen wide with the media
 *  fit inside and centred. So nothing resizes on a step, the row slides. */
export function laneSlot(aspect: number, laneH: number, W: number): LaneSlot {
    const w = Math.min(aspect * laneH, W);
    const h = aspect > 0 ? w / aspect : laneH;
    return { w, h, top: (laneH - h) / 2 };
}

export type Placed<T> = LaneSlot & { item: T; x: number; isCurrent: boolean };

/** One row, edge to edge, the current item centred; nearby ones off screen
 *  laid out too, so they slide in. `left` and `right`: nearest first. */
export function layoutRow<T>(left: T[], current: T, right: T[], slotOf: (item: T) => LaneSlot, W: number): Placed<T>[] {
    const out: Placed<T>[] = [];
    const cur = slotOf(current);
    const curLeft = (W - cur.w) / 2;
    let x = curLeft;
    for (const item of left) {
        const s = slotOf(item);
        x -= s.w;
        out.unshift({ item, x, ...s, isCurrent: false });
    }
    out.push({ item: current, x: curLeft, ...cur, isCurrent: true });
    x = curLeft + cur.w;
    for (const item of right) {
        const s = slotOf(item);
        out.push({ item, x, ...s, isCurrent: false });
        x += s.w;
    }
    return out;
}

/**
 * A step: the row is laid out around the new current item at once, then
 * put back where it was on screen (the old item in the middle, or wherever
 * a glide in progress had it) and slides from there to rest. One moving
 * piece, so no gaps open between tiles. `layout`: each item's key → its
 * place in this render's row.
 */
export function useRowGlide(
    rowRef: React.RefObject<HTMLElement>,
    currentKey: string,
    layout: Map<string, { x: number; w: number }>,
    W: number,
): void {
    const lastKey = useRef("");
    useLayoutEffect(() => {
        const row = rowRef.current;
        const prevKey = lastKey.current;
        lastKey.current = currentKey;
        if (!row || !prevKey || prevKey === currentKey) return;
        const old = layout.get(prevKey);
        if (!old) {
            row.style.transition = "none";
            row.style.transform = "translate3d(0, 0, 0)";
            return;
        }
        // Where the row is on screen right now (mid-glide or at rest).
        const m = new DOMMatrixReadOnly(getComputedStyle(row).transform);
        const from = m.m41 + W / 2 - (old.x + old.w / 2);
        row.style.transition = "none";
        row.style.transform = `translate3d(${from}px, 0, 0)`;
        void row.offsetWidth; // apply it before the glide starts
        row.style.transition = `transform ${GLIDE_MS}ms ${GLIDE_EASE}`;
        row.style.transform = "translate3d(0, 0, 0)";
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentKey]);
}
