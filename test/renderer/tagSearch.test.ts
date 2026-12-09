import { describe, expect, it } from "vitest";
import { searchTags } from "@renderer/lib/tagSearch";

// The forgiving tag search (the tag pointer's picker; Browse search's tag
// suggestions).

const tags = ["beach", "beach ball", "sunset", "sun", "ocean-beach", "bread", "dog", "golden hour"].map((name, id) => ({
    id,
    name,
}));
const names = (q: string, max?: number) => searchTags(q, tags, max).map((t) => t.name);

describe("tag search", () => {
    it("nothing typed: nothing", () => {
        expect(names("")).toEqual([]);
    });

    it("start of the name first, shorter first", () => {
        expect(names("beach").slice(0, 2)).toEqual(["beach", "beach ball"]);
        expect(names("sun").slice(0, 2)).toEqual(["sun", "sunset"]);
    });

    it("a word's start comes after the name's start", () => {
        expect(names("beach")).toEqual(["beach", "beach ball", "ocean-beach"]);
        expect(names("hour")).toEqual(["golden hour"]);
    });

    it("a typo or two still finds it", () => {
        expect(names("beahc")).toContain("beach");
        expect(names("sunest")).toContain("sunset");
    });

    it("letters in order, not out of order", () => {
        expect(names("gh")).toContain("golden hour");
        expect(names("hg")).not.toContain("golden hour");
    });

    it("at most `max`", () => {
        expect(names("b", 2)).toHaveLength(2);
    });

    it("plain search words find no tag", () => {
        expect(names("a dog running on the beach at sunset")).toEqual([]);
    });
});

describe("case", () => {
    it("ignores case on both sides (collection names have capitals)", () => {
        const cols = [{ name: "Forest Walks" }, { name: "Beach" }, { name: "beachside" }];
        expect(searchTags("forest", cols).map((c) => c.name)).toEqual(["Forest Walks"]);
        expect(searchTags("BEACH", cols).map((c) => c.name)).toEqual(["Beach", "beachside"]);
        expect(searchTags("Walsk", cols).map((c) => c.name)).toEqual(["Forest Walks"]);
    });
});
