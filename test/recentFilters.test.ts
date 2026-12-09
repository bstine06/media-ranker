import { describe, expect, it } from "vitest";
import { commitCurrentFilter, getRecentFilters, setCurrentFilter } from "../src/main/filters";
import { newLibrary } from "./helpers";

// The filter on screen goes in Recent once it's used (or the app quits),
// not at every step of building it.

describe("recent filters", () => {
    it("only the filter committed goes in, once", () => {
        newLibrary();
        setCurrentFilter({ kind: "tag", id: 1 });
        setCurrentFilter({ kind: "group", op: "and", items: [{ kind: "tag", id: 1 }, { kind: "tag", id: 2 }] });
        expect(getRecentFilters()).toEqual([]);
        commitCurrentFilter();
        expect(getRecentFilters().map((r) => r.tree)).toEqual([
            { kind: "group", op: "and", items: [{ kind: "tag", id: 1 }, { kind: "tag", id: 2 }] },
        ]);
        // Nothing new since: committing again adds nothing.
        commitCurrentFilter();
        expect(getRecentFilters()).toHaveLength(1);
    });

    it("no filter on screen: nothing goes in", () => {
        newLibrary();
        setCurrentFilter({ kind: "tag", id: 1 });
        setCurrentFilter(null);
        commitCurrentFilter();
        expect(getRecentFilters()).toEqual([]);
    });

    it("the same filter used again moves to the top", () => {
        newLibrary();
        for (const id of [1, 2, 1]) {
            setCurrentFilter({ kind: "tag", id });
            commitCurrentFilter();
        }
        expect(getRecentFilters().map((r) => r.tree)).toEqual([
            { kind: "tag", id: 1 },
            { kind: "tag", id: 2 },
        ]);
    });
});
