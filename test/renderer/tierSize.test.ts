import { describe, expect, it } from "vitest";
import { fmtPercent, tierView, typedTier } from "@renderer/lib/tierSize";

// Settings' top / bottom size rows: a % or a number of files, the one typed
// last kept, the other following; at most half the library.

describe("both ways of saying a size", () => {
    it("kept as %: the files follow", () => {
        expect(tierView({ unit: "percent", value: 10 }, 1000)).toEqual({ percent: 10, files: 100 });
        expect(tierView({ unit: "percent", value: 10 }, 1005)).toEqual({ percent: 10, files: 101 });
    });
    it("kept as files: the % follows", () => {
        expect(tierView({ unit: "files", value: 200 }, 1000)).toEqual({ percent: 20, files: 200 });
    });
    it("files past half a library that shrank: the % shows half, the count stays as typed", () => {
        expect(tierView({ unit: "files", value: 800 }, 1000)).toEqual({ percent: 50, files: 800 });
    });
    it("library size not known yet: only the kept one", () => {
        expect(tierView({ unit: "percent", value: 10 }, null)).toEqual({ percent: 10, files: null });
        expect(tierView({ unit: "files", value: 50 }, null)).toEqual({ percent: null, files: 50 });
    });
    it("an empty library: no %, nothing to divide", () => {
        expect(tierView({ unit: "files", value: 5 }, 0)).toEqual({ percent: null, files: 5 });
    });
});

describe("typing", () => {
    it("a % up to 50, held there", () => {
        expect(typedTier("percent", "12.5", 1000)).toEqual({ unit: "percent", value: 12.5 });
        expect(typedTier("percent", "80", 1000)).toEqual({ unit: "percent", value: 50 });
    });
    it("files: whole, at most half the library", () => {
        expect(typedTier("files", "200", 1000)).toEqual({ unit: "files", value: 200 });
        expect(typedTier("files", "700", 1000)).toEqual({ unit: "files", value: 500 });
        expect(typedTier("files", "12.4", 1000)).toEqual({ unit: "files", value: 12 });
        expect(typedTier("files", "700", null)).toEqual({ unit: "files", value: 700 });
    });
    it("on the way to a number: nothing yet", () => {
        for (const t of ["", " ", "0", "-3", "abc"]) {
            expect(typedTier("percent", t, 1000)).toBeNull();
            expect(typedTier("files", t, 1000)).toBeNull();
        }
        expect(typedTier("files", "0.4", 1000)).toBeNull();
    });
    it("% shown with one decimal at most", () => {
        expect(fmtPercent(9.3456)).toBe("9.3");
        expect(fmtPercent(10)).toBe("10");
    });
});
