import { describe, expect, it } from "vitest";
import { inSelection } from "@renderer/lib/selection";

// Browse narrows to the selection itself: the same rule as main's.

describe("inSelection", () => {
    it("null is everything, [] is nothing", () => {
        expect(inSelection("Beach/a.jpg", null)).toBe(true);
        expect(inSelection("a.jpg", null)).toBe(true);
        expect(inSelection("Beach/a.jpg", [])).toBe(false);
    });
    it("a collection holds the files under it, and only those", () => {
        expect(inSelection("Beach/a.jpg", ["Beach"])).toBe(true);
        expect(inSelection("Beach/sub/a.jpg", ["Beach"])).toBe(true);
        expect(inSelection("Beaches/a.jpg", ["Beach"])).toBe(false);
        expect(inSelection("a.jpg", ["Beach"])).toBe(false);
    });
    it('"" is Unsorted: files directly in the library folder', () => {
        expect(inSelection("a.jpg", [""])).toBe(true);
        expect(inSelection("Beach/a.jpg", [""])).toBe(false);
        expect(inSelection("Beach/a.jpg", ["", "Beach"])).toBe(true);
    });
});
