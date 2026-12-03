import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";

// The db files are layered (see src/main/db/index.ts): none may import,
// even through others, one that imports it back. Type-only imports don't
// count (they're gone at run time).

const DIR = join(__dirname, "..", "src", "main", "db");

/** Each db file → the db files it imports values from. */
function importGraph(): Map<string, string[]> {
    const graph = new Map<string, string[]>();
    for (const name of readdirSync(DIR).filter((f) => f.endsWith(".ts"))) {
        const text = readFileSync(join(DIR, name), "utf8");
        const deps: string[] = [];
        for (const m of text.matchAll(/^import\s+(type\s+)?\{([^}]*)\}\s+from\s+"\.\/(\w+)";/gm)) {
            if (m[1]) continue; // import type { … }
            const values = m[2]
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s && !s.startsWith("type "));
            if (values.length > 0) deps.push(m[3]);
        }
        graph.set(name.replace(/\.ts$/, ""), deps);
    }
    return graph;
}

/** A loop of imports, as file names (first = last), or null. */
function findCycle(graph: Map<string, string[]>): string[] | null {
    const state = new Map<string, "open" | "done">();
    const path: string[] = [];
    const visit = (v: string): string[] | null => {
        state.set(v, "open");
        path.push(v);
        for (const w of graph.get(v) ?? []) {
            if (state.get(w) === "open") return [...path.slice(path.indexOf(w)), w];
            if (!state.has(w)) {
                const found = visit(w);
                if (found) return found;
            }
        }
        state.set(v, "done");
        path.pop();
        return null;
    };
    for (const v of graph.keys()) {
        if (!state.has(v)) {
            const found = visit(v);
            if (found) return found;
        }
    }
    return null;
}

describe("db imports", () => {
    it("have no loops", () => {
        expect(findCycle(importGraph())?.join(" → ") ?? null).toBeNull();
    });

    it("the check sees a loop when there is one", () => {
        const graph = new Map([
            ["a", ["b"]],
            ["b", ["c"]],
            ["c", ["a"]],
        ]);
        expect(findCycle(graph)).toEqual(["a", "b", "c", "a"]);
    });

    it("shared and connection import no other db file but types / connection", () => {
        const graph = importGraph();
        expect(graph.get("connection")).toEqual([]);
        expect(graph.get("shared")?.filter((d) => d !== "connection")).toEqual([]);
        expect(graph.get("inheritance")?.filter((d) => !["connection", "shared"].includes(d))).toEqual([]);
    });
});
