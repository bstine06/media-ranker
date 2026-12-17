import { describe, expect, it } from "vitest";
import { pull, settleLayout, venn, type LayoutNode } from "@renderer/lib/tagWebLayout";

// The tag web's drawing maths.

const overlap = (r1: number, r2: number, d: number): number => {
    if (d >= r1 + r2) return 0;
    if (d <= Math.abs(r1 - r2)) return Math.PI * Math.min(r1, r2) ** 2;
    const a = r1 * r1 * Math.acos((d * d + r1 * r1 - r2 * r2) / (2 * d * r1));
    const b = r2 * r2 * Math.acos((d * d + r2 * r2 - r1 * r1) / (2 * d * r2));
    return a + b - 0.5 * Math.sqrt((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
};

describe("tag web layout", () => {
    it("pull grows with lift and stays 0–1", () => {
        expect(pull(1)).toBe(0);
        expect(pull(2)).toBeGreaterThan(0);
        expect(pull(3)).toBeGreaterThan(pull(2));
        expect(pull(50)).toBe(1);
    });

    it("pulls linked tags closer than unlinked ones", () => {
        const nodes: LayoutNode[] = [1, 2, 3, 4].map((id, i) => ({ id, r: 10, x: Math.cos(i) * 100, y: Math.sin(i) * 100 }));
        settleLayout(nodes, [{ a: 1, b: 2, strength: 1 }]);
        const dist = (a: number, b: number) => Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y);
        expect(dist(0, 1)).toBeLessThan(dist(2, 3));
        for (const n of nodes) expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true);
    });

    it("keeps a fixed node where it is", () => {
        const nodes: LayoutNode[] = [
            { id: 1, r: 10, x: 0, y: 0, fixed: true },
            { id: 2, r: 10, x: 5, y: 5 },
        ];
        settleLayout(nodes, [{ a: 1, b: 2, strength: 0.5 }]);
        expect(nodes[0]).toMatchObject({ x: 0, y: 0 });
    });

    it("venn circles overlap by the share both have", () => {
        const v = venn(100, 50, 20, 80);
        expect(v.ra).toBeCloseTo(40);
        const per = (Math.PI * 40 * 40) / 100;
        expect(overlap(v.ra, v.rb, v.d) / per).toBeCloseTo(20, 0);
        expect(venn(100, 50, 0, 80).d).toBeGreaterThanOrEqual(venn(100, 50, 0, 80).ra + venn(100, 50, 0, 80).rb - 0.01);
    });
});
