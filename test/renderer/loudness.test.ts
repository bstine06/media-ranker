import { describe, expect, it } from "vitest";
import { MAX_BOOST_DB, TARGET_LUFS, gainFor } from "@renderer/lib/loudnessGain";

// A file's loudness as one gain that brings it to the target level.

const db = (gain: number) => 20 * Math.log10(gain);

describe("the gain for a loudness", () => {
    it("at the target: as it is", () => {
        expect(gainFor(TARGET_LUFS)).toBeCloseTo(1);
    });
    it("louder: turned down by the difference", () => {
        expect(db(gainFor(-6))).toBeCloseTo(TARGET_LUFS + 6);
    });
    it("quieter: turned up, at most MAX_BOOST_DB", () => {
        expect(db(gainFor(-22))).toBeCloseTo(6);
        expect(db(gainFor(-40))).toBeCloseTo(MAX_BOOST_DB);
    });
    it("not measured, no sound, or near silent: as it is", () => {
        expect(gainFor(undefined)).toBe(1);
        expect(gainFor(null)).toBe(1);
        expect(gainFor(-70)).toBe(1);
    });
});
