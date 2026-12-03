import { useEffect, useRef, useState } from "react";
import { wheelGestures } from "@renderer/lib/wheelGesture";

// Stepping through a list of files with the mouse (the file view): the
// scroll wheel and trackpad swipes, either way, and buttons at the picture's
// edges that show when the mouse comes near.

type Dir = "up" | "down";

/** Over the area (by position: the player may be drawn by the media layer,
 *  outside the area's own elements). */
function over(area: HTMLElement | null, x: number, y: number): DOMRect | null {
    if (!area) return null;
    const r = area.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? r : null;
}

/**
 * Wheel and swipes over `area` step one file per gesture, whichever way:
 * down or a swipe to the left (content moving left) is the next file; up or
 * a swipe to the right, the previous. A long fling still steps once.
 */
export function useWheelSteps(enabled: boolean, areaRef: React.RefObject<HTMLElement>, step: (dir: Dir) => void): void {
    const stepRef = useRef(step);
    stepRef.current = step;
    useEffect(() => {
        if (!enabled) return;
        const gesture = wheelGestures();
        const onWheel = (e: WheelEvent) => {
            if (e.ctrlKey || e.metaKey) return; // pinch / zoom
            if (!over(areaRef.current, e.clientX, e.clientY)) return;
            if (document.querySelector("[data-modal]")) return;
            // Nothing underneath scrolls or reacts meanwhile (Browse's grid;
            // Sweep's speed, with the file view open over it).
            e.preventDefault();
            e.stopPropagation();
            const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
            const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * scale;
            const dir = gesture(d, performance.now());
            if (dir) stepRef.current(dir);
        };
        window.addEventListener("wheel", onWheel, { passive: false, capture: true });
        return () => window.removeEventListener("wheel", onWheel, { capture: true });
    }, [enabled, areaRef]);
}

/** How close (px) the mouse comes to an edge of the area before its button shows. */
const NEAR = 140;

/** Whether the mouse is near the area's left or right edge (inside it). */
export function useEdgeNear(enabled: boolean, areaRef: React.RefObject<HTMLElement>): { left: boolean; right: boolean } {
    const [near, setNear] = useState({ left: false, right: false });
    useEffect(() => {
        const set = (left: boolean, right: boolean) =>
            setNear((n) => (n.left === left && n.right === right ? n : { left, right }));
        if (!enabled) {
            set(false, false);
            return;
        }
        const onMove = (e: MouseEvent) => {
            const r = over(areaRef.current, e.clientX, e.clientY);
            if (!r) set(false, false);
            else set(e.clientX - r.left < NEAR, r.right - e.clientX < NEAR);
        };
        const onLeave = () => set(false, false);
        window.addEventListener("mousemove", onMove, { passive: true });
        document.documentElement.addEventListener("mouseleave", onLeave);
        return () => {
            window.removeEventListener("mousemove", onMove);
            document.documentElement.removeEventListener("mouseleave", onLeave);
        };
    }, [enabled, areaRef]);
    return near;
}
