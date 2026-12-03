import { useEffect, useState } from "react";

// The file view's previous / next buttons at the picture's edges show when
// the mouse comes near.

/** Over the area (by position: the player may be drawn by the media layer,
 *  outside the area's own elements). */
function over(area: HTMLElement | null, x: number, y: number): DOMRect | null {
    if (!area) return null;
    const r = area.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom ? r : null;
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
