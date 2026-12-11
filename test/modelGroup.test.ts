import { describe, expect, it } from "vitest";
import { groupCount } from "../src/main/modelGroup";

// Pass's multicards: how many of a round's files go on them, from the share
// of noes among the tag's answers.

describe("multicard share", () => {
    it("half the answers no: a quarter of the files", () => {
        expect(groupCount(1000, 50, 50)).toBe(250);
    });
    it("a tenth no: a twentieth", () => {
        expect(groupCount(1000, 90, 10)).toBe(50);
    });
    it("all no: half", () => {
        expect(groupCount(1000, 0, 40)).toBe(500);
    });
    it("no files or no answers: none", () => {
        expect(groupCount(0, 10, 10)).toBe(0);
        expect(groupCount(100, 0, 0)).toBe(0);
    });
});
