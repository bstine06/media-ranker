import { describe, expect, it } from "vitest";
import type { DbFile } from "@renderer/shared/types/types";
import { folderOf, siblingOf } from "@renderer/lib/fileView";

// The file view's Q / E over Compare's sides, and C's folder.

const files = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, path: `a/${i + 1}.jpg` }) as DbFile);

describe("siblingOf", () => {
    it("steps left to right through the sides and stops at each end", () => {
        const three = files(3);
        expect(siblingOf(three, 1, "down")?.id).toBe(2);
        expect(siblingOf(three, 2, "down")?.id).toBe(3);
        expect(siblingOf(three, 3, "down")).toBeNull();
        expect(siblingOf(three, 3, "up")?.id).toBe(2);
        expect(siblingOf(three, 1, "up")).toBeNull();
    });
    it("a file no longer in the list goes nowhere; so does a lone file", () => {
        expect(siblingOf(files(2), 9, "down")).toBeNull();
        expect(siblingOf(files(1), 1, "down")).toBeNull();
        expect(siblingOf([], 1, "up")).toBeNull();
    });
});

describe("folderOf", () => {
    it("the top folder by name, or null for Unsorted", () => {
        expect(folderOf("Beach/day/1.jpg")).toBe("Beach");
        expect(folderOf("Beach/1.jpg")).toBe("Beach");
        expect(folderOf("1.jpg")).toBeNull();
    });
});
