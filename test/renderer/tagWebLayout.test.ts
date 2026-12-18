import { describe, expect, it } from "vitest";
import { fillBox, fitView, homesOf, nest, outwards, packCircles, relation, seedSpot, settleLayout, solidity, strengths, venn, type LayoutNode } from "@renderer/lib/tagWebLayout";

// The tag web's drawing maths.

const overlap = (r1: number, r2: number, d: number): number => {
    if (d >= r1 + r2) return 0;
    if (d <= Math.abs(r1 - r2)) return Math.PI * Math.min(r1, r2) ** 2;
    const a = r1 * r1 * Math.acos((d * d + r1 * r1 - r2 * r2) / (2 * d * r1));
    const b = r2 * r2 * Math.acos((d * d + r2 * r2 - r1 * r1) / (2 * d * r2));
    return a + b - 0.5 * Math.sqrt((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
};

describe("tag web layout", () => {
    it("many files at 2× are more solid than three at 10×; unrelated tags aren't", () => {
        const many = solidity({ both: 60, over: 1000, withA: 200, withB: 150 });
        const fluke = solidity({ both: 3, over: 1000, withA: 20, withB: 15 });
        expect(many).toBeGreaterThan(fluke);
        expect(fluke).toBeGreaterThan(0);
        expect(solidity({ both: 30, over: 1000, withA: 200, withB: 150 })).toBeCloseTo(0);
        expect(Number.isFinite(solidity({ both: 10, over: 10, withA: 10, withB: 10 }))).toBe(true);
    });

    it("a tag on most files still gets links; luck and unrelated tags don't", () => {
        // On 75% of files, but on 95% of the other tag's.
        expect(relation({ both: 190, over: 1000, withA: 750, withB: 200 })).toBeGreaterThan(0);
        expect(relation({ both: 3, over: 1000, withA: 60, withB: 25 })).toBe(0);
        expect(relation({ both: 150, over: 1000, withA: 750, withB: 200 })).toBe(0);
    });

    it("strengths are 0–1, against the strongest on screen", () => {
        expect(strengths([0.2, 0.8, 0.4])).toEqual([0.25, 1, 0.5]);
        expect(strengths([])).toEqual([]);
    });

    it("stronger links sit closer, and many links at once stay steady", () => {
        const nodes: LayoutNode[] = [1, 2, 3].map((id) => ({ id, r: 10, ...seedSpot(id) }));
        settleLayout(nodes, [
            { a: 1, b: 2, strength: 1 },
            { a: 1, b: 3, strength: 0.3 },
        ]);
        const dist = (a: number, b: number) => Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y);
        expect(dist(0, 1)).toBeLessThan(dist(0, 2));
        // 60 tags, every pair at full strength.
        const many: LayoutNode[] = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, r: 10, ...seedSpot(i + 1) }));
        const all = many.flatMap((a) => many.filter((b) => b.id > a.id).map((b) => ({ a: a.id, b: b.id, strength: 1 })));
        settleLayout(many, all);
        for (const n of many) expect(Math.abs(n.x) + Math.abs(n.y)).toBeLessThan(2000);
    });

    it("pulls linked tags closer than unlinked ones", () => {
        const nodes: LayoutNode[] = [1, 2, 3, 4].map((id, i) => ({ id, r: 10, x: Math.cos(i) * 100, y: Math.sin(i) * 100 }));
        settleLayout(nodes, [{ a: 1, b: 2, strength: 1 }]);
        const dist = (a: number, b: number) => Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y);
        expect(dist(0, 1)).toBeLessThan(dist(2, 3));
        for (const n of nodes) expect(Number.isFinite(n.x) && Number.isFinite(n.y)).toBe(true);
    });

    it("sorts groups of linked tags apart, without bubbles overlapping", () => {
        // 6 groups of 5, mixed up at the start, each linked in a ring.
        const nodes: LayoutNode[] = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, r: 15, ...seedSpot(i + 1) }));
        const links = nodes.map((n) => ({ a: n.id, b: n.id <= 24 ? n.id + 6 : n.id - 24, strength: 0.5 }));
        settleLayout(nodes, links);
        const dist = (a: LayoutNode, b: LayoutNode) => Math.hypot(a.x - b.x, a.y - b.y);
        for (const n of nodes) {
            const others = nodes.filter((o) => o !== n).sort((a, b) => dist(a, n) - dist(b, n));
            expect(others[0].id % 6).toBe(n.id % 6);
            expect(dist(others[0], n)).toBeGreaterThan(30);
        }
    });

    it("fits every bubble in the box, never zooming in", () => {
        const nodes: LayoutNode[] = [
            { id: 1, r: 20, x: -900, y: 0 },
            { id: 2, r: 20, x: 300, y: 500 },
        ];
        const v = fitView(nodes, 800, 600);
        for (const n of nodes) {
            expect(Math.abs(n.x * v.zoom + v.x) + n.r * v.zoom).toBeLessThanOrEqual(400);
            expect(Math.abs(n.y * v.zoom + v.y) + n.r * v.zoom).toBeLessThanOrEqual(300);
        }
        expect(fitView([{ id: 1, r: 20, x: 0, y: 0 }], 800, 600).zoom).toBe(1);
    });

    it("reaches the box's edges, whatever its shape", () => {
        for (const width of [700, 1000, 1500]) {
            const nodes: LayoutNode[] = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, r: 14, ...seedSpot(i + 1) }));
            const links = nodes.slice(0, 32).map((n) => ({ a: n.id, b: n.id + 8, strength: 0.5 }));
            settleLayout(nodes, links, width / 600);
            fillBox(nodes, width, 600);
            const v = fitView(nodes, width, 600);
            const xs = nodes.map((n) => n.x * v.zoom);
            const ys = nodes.map((n) => n.y * v.zoom);
            expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(width * 0.85);
            expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(600 * 0.85);
        }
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

describe("bubbles inside bubbles", () => {
    const tags = [
        { id: 1, yes: 100 }, // animal
        { id: 2, yes: 100 }, // cat: every animal so far is a cat
        { id: 3, yes: 20 }, // kitten
        { id: 4, yes: 300 }, // outdoors
    ];
    // kitten → cat → animal, kitten → outdoors.
    const ruled = [
        { from: 3, to: 4 },
        { from: 3, to: 1 },
        { from: 3, to: 2 },
        { from: 2, to: 1 },
    ];

    it("a tag sits in the closest of what it implies, chains in order", () => {
        const homes = homesOf(tags, ruled);
        expect([...homes].sort((a, b) => a[0] - b[0])).toEqual([[2, 1], [3, 2]]);
        expect(outwards(3, homes)).toEqual([2, 1]);
        // Cat not on screen: straight into animal.
        expect(homesOf(tags.filter((t) => t.id !== 2), ruled).get(3)).toBe(1);
    });

    it("packed circles don't overlap and stay in theirs", () => {
        const radii = [30, 12, 25, 8, 19, 22, 14];
        const { spots, r } = packCircles(radii);
        spots.forEach((a, i) => {
            expect(Math.hypot(a.x, a.y) + radii[i]).toBeLessThanOrEqual(r + 1e-6);
            for (let j = 0; j < i; j++)
                expect(Math.hypot(a.x - spots[j].x, a.y - spots[j].y)).toBeGreaterThanOrEqual(radii[i] + radii[j] - 1e-3);
        });
        expect(r).toBeLessThan(80);
        expect(packCircles([10])).toEqual({ spots: [{ x: 0, y: 0 }], r: 10 });
    });

    it("every bubble is inside the one it belongs to", () => {
        const homes = homesOf(tags, ruled);
        const n = nest(tags.map((t) => ({ id: t.id, r: t.id === 3 ? 12 : 20, name: 20 })), homes);
        for (const [id, home] of homes) {
            const [a, b] = [n.get(id)!, n.get(home)!];
            expect(Math.hypot(a.dx - b.dx, a.dy - b.dy) + a.r).toBeLessThanOrEqual(b.r);
        }
        expect(n.get(3)).toMatchObject({ root: 1, depth: 2, holds: false });
        expect(n.get(4)).toMatchObject({ root: 4, depth: 0, r: 20 });
    });
});
