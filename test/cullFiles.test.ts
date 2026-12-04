import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "../src/main/db";
import { getCullFiles } from "../src/main/pass";
import { addFile, newLibrary } from "./helpers";

// A cull round's candidates: ranked files in the scope, lowest score first.

beforeEach(() => {
    newLibrary();
});
const rank = (id: number, score: number) =>
    getDb().prepare(`UPDATE files SET elo_score = ?, comparison_count = 3 WHERE id = ?`).run(score, id);

describe("cull candidates", () => {
    it("lowest score first, never-compared files left out, the scope kept", () => {
        const a = addFile("beach/a.jpg");
        const b = addFile("beach/b.jpg");
        const c = addFile("beach/c.jpg");
        const d = addFile("forest/d.jpg");
        rank(a.id, 1600);
        rank(b.id, 1400);
        rank(d.id, 1000);
        // c: never compared
        expect(getCullFiles(null, null).map((f) => f.path)).toEqual(["forest/d.jpg", "beach/b.jpg", "beach/a.jpg"]);
        expect(getCullFiles(["beach"], null).map((f) => f.path)).toEqual(["beach/b.jpg", "beach/a.jpg"]);
        expect(c.id).toBeGreaterThan(0);
    });
});
