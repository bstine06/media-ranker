import { describe, expect, it } from "vitest";
import {
    SCROLL_MAX,
    SCROLL_MIN,
    SCROLL_RAMP_MS,
    SCROLL_ROLLBACK_MS,
    nextScrollSpeed,
    rolledBack,
    scrollRamp,
} from "@renderer/lib/passScroll";

// A pass's auto-scroll: its ease up to speed, 5 / 6, and how far a stop
// goes back.

describe("pass auto-scroll", () => {
    it("eases up from still to full speed", () => {
        expect(scrollRamp(0)).toBe(0);
        expect(scrollRamp(-50)).toBe(0);
        expect(scrollRamp(SCROLL_RAMP_MS / 2)).toBeCloseTo(0.5);
        expect(scrollRamp(SCROLL_RAMP_MS)).toBe(1);
        expect(scrollRamp(SCROLL_RAMP_MS * 3)).toBe(1);
        // Slow at the start: less than a straight climb.
        expect(scrollRamp(SCROLL_RAMP_MS / 5)).toBeLessThan(0.2);
    });

    it("5 / 6 step the speed in tens, within its limits", () => {
        expect(nextScrollSpeed(600, true)).toBe(690);
        expect(nextScrollSpeed(600, false)).toBe(520);
        expect(nextScrollSpeed(SCROLL_MAX, true)).toBe(SCROLL_MAX);
        expect(nextScrollSpeed(SCROLL_MIN, false)).toBe(SCROLL_MIN);
        // Back and forth comes back near where it was.
        expect(Math.abs(nextScrollSpeed(nextScrollSpeed(600, true), false) - 600)).toBeLessThanOrEqual(10);
    });

    it("a stop goes back to what was in the middle half a second before", () => {
        const now = 10_000;
        const passed = [
            { at: now - 1200, fileId: 1, tags: [7] },
            { at: now - 700, fileId: 2, tags: [7] },
            { at: now - 400, fileId: 3, tags: [7] },
            { at: now - 100, fileId: 4, tags: [] },
        ];
        // File 3 was in the middle at now − 500 (passed at now − 400): it
        // and file 4 come back.
        expect(rolledBack(passed, now).map((x) => x.fileId)).toEqual([3, 4]);
        // Nothing passed lately: no going back.
        expect(rolledBack(passed, now + SCROLL_ROLLBACK_MS + 200)).toEqual([]);
        expect(rolledBack([], now)).toEqual([]);
    });
});
