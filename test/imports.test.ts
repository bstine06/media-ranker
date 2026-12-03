import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { dirname, join, relative, resolve } from "path";

// The backend (src/main) has no import loops: no file may import, even
// through others, one that imports it back. The db files are also layered
// (see src/main/db/index.ts). Type-only imports don't count (they're gone
// at run time).

const MAIN = join(__dirname, "..", "src", "main");

function tsFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) return tsFiles(p);
        return p.endsWith(".ts") && !p.endsWith(".d.ts") ? [p] : [];
    });
}

/** "./x" or "../x" from `file` → the file it means (x.ts or x/index.ts). */
function resolveImport(file: string, spec: string): string | null {
    const base = resolve(dirname(file), spec);
    if (existsSync(base + ".ts")) return base + ".ts";
    if (existsSync(join(base, "index.ts"))) return join(base, "index.ts");
    return null;
}

/** Each backend file (path under src/main, no .ts) → the backend files it
 *  imports values from. */
function importGraph(): Map<string, string[]> {
    const name = (p: string) => relative(MAIN, p).replace(/\.ts$/, "");
    const graph = new Map<string, string[]>();
    for (const file of tsFiles(MAIN)) {
        const text = readFileSync(file, "utf8");
        const deps: string[] = [];
        const imports = /^import\s+(type\s+)?([^;]*?)\s+from\s+"(\.{1,2}\/[^"]+)";/gms;
        for (const m of text.matchAll(imports)) {
            if (m[1]) continue; // import type …
            const what = m[2].trim();
            if (what.startsWith("{")) {
                const values = what
                    .slice(1, -1)
                    .split(",")
                    .map((s) => s.trim())
                    .filter((s) => s && !s.startsWith("type "));
                if (values.length === 0) continue;
            }
            const target = resolveImport(file, m[3]);
            if (target) deps.push(name(target));
        }
        graph.set(name(file), deps);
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

describe("backend imports", () => {
    it("have no loops", () => {
        expect(findCycle(importGraph())?.join(" → ") ?? null).toBeNull();
    });

    it("the check sees every backend file and their imports", () => {
        const graph = importGraph();
        expect(graph.get("index")).toContain("ipc/context");
        expect(graph.get("bake")).toContain("edit");
        expect(graph.get("edit")).toContain("turn");
        expect(graph.get("ipc/files")).toContain("db/index");
    });

    it("the check sees a loop when there is one", () => {
        const graph = new Map([
            ["a", ["b"]],
            ["b", ["c"]],
            ["c", ["a"]],
        ]);
        expect(findCycle(graph)).toEqual(["a", "b", "c", "a"]);
    });

    it("db: shared and connection import no other db file but types / connection", () => {
        const graph = importGraph();
        // Only imports of other db files count here.
        const db = (f: string) =>
            (graph.get(`db/${f}`) ?? []).filter((d) => d.startsWith("db/")).map((d) => d.slice(3));
        expect(db("connection")).toEqual([]);
        expect(db("shared").filter((d) => d !== "connection")).toEqual([]);
        expect(db("inheritance").filter((d) => !["connection", "shared"].includes(d))).toEqual([]);
    });
});
