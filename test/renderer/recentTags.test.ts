import { beforeEach, describe, expect, it } from "vitest";
import { noteRecentTag, onRecentTags, recentTagIds } from "@renderer/lib/recentTags";

// Recent tags (the file view's tag box lists them): per library, most
// recent first, each once.

beforeEach(() => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
    };
});

describe("recent tags", () => {
    it("most recent first, each once", () => {
        noteRecentTag("/lib", 1);
        noteRecentTag("/lib", 2);
        noteRecentTag("/lib", 1);
        expect(recentTagIds("/lib")).toEqual([1, 2]);
    });

    it("kept per library; none without one", () => {
        noteRecentTag("/a", 1);
        noteRecentTag("/b", 2);
        noteRecentTag(null, 3);
        expect(recentTagIds("/a")).toEqual([1]);
        expect(recentTagIds("/b")).toEqual([2]);
        expect(recentTagIds(null)).toEqual([]);
    });

    it("keeps the latest 30", () => {
        for (let i = 0; i < 40; i++) noteRecentTag("/lib", i);
        const ids = recentTagIds("/lib");
        expect(ids).toHaveLength(30);
        expect(ids[0]).toBe(39);
    });

    it("tells listeners", () => {
        let n = 0;
        const off = onRecentTags(() => n++);
        noteRecentTag("/lib", 1);
        off();
        noteRecentTag("/lib", 2);
        expect(n).toBe(1);
    });
});
