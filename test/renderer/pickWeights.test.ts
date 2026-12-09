import { describe, expect, it } from "vitest";
import { HALF_AFTER, withPick } from "@renderer/lib/pickWeights";
import { searchTags } from "@renderer/lib/tagSearch";

// Searches learn from picks: what's picked more, lately (counted in picks,
// not time), comes higher.

describe("pick weights", () => {
    it("a pick counts half after HALF_AFTER more picks", () => {
        let w = withPick({}, "forest");
        for (let i = 0; i < HALF_AFTER; i++) w = withPick(w, "other");
        expect(w.forest).toBeCloseTo(0.5, 5);
    });
    it("picks add up; long-faded ones are forgotten", () => {
        let w = withPick(withPick({}, "a"), "a");
        expect(w.a).toBeCloseTo(1 + Math.pow(0.5, 1 / HALF_AFTER), 5);
        for (let i = 0; i < 200; i++) w = withPick(w, "b");
        expect(w.a).toBeUndefined();
    });
});

describe("search order with picks", () => {
    const tags = [{ name: "forest" }, { name: "fore" }, { name: "forests" }, { name: "rainforest" }];
    it("what's picked more comes higher among the same kind of match", () => {
        const w: Record<string, number> = { forests: 2 };
        expect(searchTags("for", tags, 8, (t) => w[t.name] ?? 0).map((t) => t.name)[0]).toBe("forests");
    });
    it("a pick can lift a weaker kind of match above a better one", () => {
        const w: Record<string, number> = { rainforest: 1 };
        // rainforest only contains "fores"; picked once, it passes the
        // names that start with it.
        expect(searchTags("fores", tags, 8, (t) => w[t.name] ?? 0).map((t) => t.name)[0]).toBe("rainforest");
    });
    it("a name exactly what's typed stays first", () => {
        const w: Record<string, number> = { forest: 9 };
        expect(searchTags("fore", tags, 8, (t) => w[t.name] ?? 0).map((t) => t.name)[0]).toBe("fore");
    });
    it("no weights: the order as before", () => {
        expect(searchTags("fore", tags).map((t) => t.name)).toEqual(["fore", "forest", "forests", "rainforest"]);
    });
});
