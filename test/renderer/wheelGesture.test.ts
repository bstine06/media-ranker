import { describe, expect, it } from "vitest";
import { QUIET_MS, wheelGestures } from "@renderer/lib/wheelGesture";

// The file view's wheel / swipe stepping: one step per gesture.

/** Feeds [delta, ms] events; the steps taken. */
function run(events: [number, number][]): string[] {
    const g = wheelGestures();
    return events.map(([d, t]) => g(d, t)).filter((s): s is "up" | "down" => s !== null);
}

/** A trackpad fling: a push, then momentum dying down every 16 ms. */
function fling(sign: 1 | -1, start: number, frames = 60): [number, number][] {
    const out: [number, number][] = [];
    let d = 40;
    for (let i = 0; i < frames; i++) {
        out.push([sign * Math.max(1, Math.round(d)), start + i * 16]);
        d *= 0.93;
    }
    return out;
}

describe("wheel gestures", () => {
    it("a long fling steps once", () => {
        expect(run(fling(1, 0))).toEqual(["down"]);
        expect(run(fling(-1, 0))).toEqual(["up"]);
    });

    it("mouse wheel clicks apart: one step each", () => {
        const t = QUIET_MS + 50;
        expect(run([[100, 0], [100, t], [-100, 2 * t]])).toEqual(["down", "down", "up"]);
    });

    it("a fast spin of the wheel is one gesture", () => {
        expect(run([[100, 0], [100, 30], [100, 60], [100, 90]])).toEqual(["down"]);
    });

    it("a resting finger's drift doesn't step", () => {
        expect(run([[2, 0], [1, 16], [3, 32], [-2, 48]])).toEqual([]);
    });

    it("small movements add up within a gesture", () => {
        expect(run([[4, 0], [4, 16], [4, 32]])).toEqual(["down"]);
    });

    it("a new swipe while the last one's momentum is dying down steps again", () => {
        const first = fling(1, 0, 30); // still coasting at ~5px
        const end = first[first.length - 1][1];
        expect(run([...first, ...fling(1, end + 16, 10)])).toEqual(["down", "down"]);
    });

    it("after a quiet moment, the next gesture steps again", () => {
        const first = fling(1, 0, 20);
        const end = first[first.length - 1][1];
        expect(run([...first, ...fling(-1, end + QUIET_MS + 10, 20)])).toEqual(["down", "up"]);
    });
});
