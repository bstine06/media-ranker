// The tag web's drawing maths (Stats → Tags): which pairs get a line, a
// force layout that pulls linked tags together, and the circles of a
// pair's Venn. Pure: no React.

/** A pair is linked when it turns up together at least this many times more
 *  than if the two tags were unrelated (low, as a tag on most files can't
 *  get far above 1)… */
const LINK_LIFT = 1.1;
/** …on at least this many files… */
const LINK_MIN_FILES = 3;
/** …and that's unlikely to be luck (see solidity; about 1 in 600). */
const LINK_SURE = 10;
/** The share of the links on screen drawn at full strength. */
const FULL_SHARE = 0.03;

interface PairCounts {
    both: number;
    over: number;
    withA: number;
    withB: number;
}

/** How sure it is that a pair turns up together more than by chance (the
 *  log-likelihood ratio of its yes/no table): many files at 2× beat three
 *  files at 10×. */
export function solidity(p: PairCounts): number {
    const { both, over, withA, withB } = p;
    const cell = (n: number, row: number, col: number) => (n > 0 ? n * Math.log((n * over) / (row * col)) : 0);
    return (
        2 *
        (cell(both, withA, withB) +
            cell(withA - both, withA, over - withB) +
            cell(withB - both, over - withA, withB) +
            cell(over - withA - withB + both, over - withA, over - withB))
    );
}

/** How related a linked pair is, whatever the number of files (0: not
 *  linked). Only to compare pairs with each other. */
export function relation(p: PairCounts): number {
    if (p.both < LINK_MIN_FILES || p.both * p.over < LINK_LIFT * p.withA * p.withB) return 0;
    const sure = solidity(p);
    return sure < LINK_SURE ? 0 : Math.sqrt(sure / p.over);
}

/** Each link's strength, 0–1, against the strongest ones on screen. */
export function strengths(relations: number[]): number[] {
    const top = [...relations].sort((a, b) => b - a)[Math.floor(relations.length * FULL_SHARE)] ?? 0;
    return relations.map((r) => (top > 0 ? Math.min(1, r / top) : 0));
}

export interface LayoutNode {
    id: number;
    r: number;
    x: number;
    y: number;
    /** Held in place (the pinned tag, or one dragged). */
    fixed?: boolean;
}
export interface LayoutLink {
    a: number;
    b: number;
    /** 0–1 (see strengths). */
    strength: number;
}

/** A start spot for a tag never placed before: the same each time. */
export function seedSpot(id: number): { x: number; y: number } {
    const a = (id * 2.399963) % (Math.PI * 2);
    const d = 80 + ((id * 37) % 160);
    return { x: Math.cos(a) * d, y: Math.sin(a) * d };
}

// The layout's strengths, tuned on made-up libraries with known groups of
// tags (is closeness how related two tags are, do neighbours belong
// together).
/** How hard tags push each other away. */
const PUSH = 12000;
/** How hard a link pulls at full strength; weak ones far less (squared), so
 *  every link counts without all of them becoming one clump. */
const LINK = 0.4;
/** A tag's links together pull this hard at most (or it would jitter). */
const LINKS_MAX = 1.5;
/** The pull to the middle (sideways less in a wide box). */
const MIDDLE = 0.0116;
/** Room kept between bubbles (their names go there). */
const GAP = 24;
/** Bubbles pass through each other for this share of the steps, so groups
 *  can sort themselves out; then they turn solid. */
const FREE = 0.5;
/** Filling the box spreads the web out by this much at most, each way (a
 *  few tags aren't flung to the edges). */
const SPREAD_MAX = 2;

/**
 * Moves the nodes (in place) so linked ones sit close and the rest spread
 * out: every pair pushes apart, each link pulls (stronger ones closer), a
 * light pull to the middle keeps loose tags in view. `aspect`: the box's
 * width over its height, which the web takes on.
 */
export function settleLayout(nodes: LayoutNode[], links: LayoutLink[], aspect = 1.5, steps = 600): void {
    const middleX = MIDDLE / Math.sqrt(aspect);
    const middleY = MIDDLE * Math.sqrt(aspect);
    const at = new Map(nodes.map((n, i) => [n.id, i]));
    const pulls = links.map((l) => LINK * l.strength * l.strength);
    const total = new Float64Array(nodes.length);
    links.forEach((l, n) => {
        for (const id of [l.a, l.b]) {
            const i = at.get(id);
            if (i !== undefined) total[i] += pulls[n];
        }
    });
    const vx = new Float64Array(nodes.length);
    const vy = new Float64Array(nodes.length);
    for (let step = 0; step < steps; step++) {
        const heat = 1 - step / steps;
        const solid = Math.max(0, Math.min(1, (step / steps - FREE) / 0.3));
        const fx = new Float64Array(nodes.length);
        const fy = new Float64Array(nodes.length);
        for (let i = 0; i < nodes.length; i++) {
            for (let j = i + 1; j < nodes.length; j++) {
                let dx = nodes[j].x - nodes[i].x;
                let dy = nodes[j].y - nodes[i].y;
                let d2 = dx * dx + dy * dy;
                if (d2 < 0.01) {
                    dx = 0.1 * (j - i);
                    dy = 0.1;
                    d2 = dx * dx + dy * dy;
                }
                const d = Math.sqrt(d2);
                const room = nodes[i].r + nodes[j].r + GAP;
                const push = Math.min(PUSH / d2, 30) + (d < room ? (room - d) * 0.5 * solid : 0);
                fx[i] -= (dx / d) * push;
                fy[i] -= (dy / d) * push;
                fx[j] += (dx / d) * push;
                fy[j] += (dy / d) * push;
            }
        }
        for (let n = 0; n < links.length; n++) {
            const l = links[n];
            const i = at.get(l.a);
            const j = at.get(l.b);
            if (i === undefined || j === undefined) continue;
            const dx = nodes[j].x - nodes[i].x;
            const dy = nodes[j].y - nodes[i].y;
            const d = Math.sqrt(dx * dx + dy * dy) || 0.1;
            const rest = nodes[i].r + nodes[j].r + GAP;
            const k = pulls[n] / Math.max(1, total[i] / LINKS_MAX, total[j] / LINKS_MAX);
            const f = (d - rest) * k;
            fx[i] += (dx / d) * f;
            fy[i] += (dy / d) * f;
            fx[j] -= (dx / d) * f;
            fy[j] -= (dy / d) * f;
        }
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            if (n.fixed) continue;
            fx[i] -= n.x * middleX;
            fy[i] -= n.y * middleY;
            vx[i] = (vx[i] + fx[i]) * 0.7;
            vy[i] = (vy[i] + fy[i]) * 0.7;
            const cap = 2 + 30 * heat;
            const v = Math.sqrt(vx[i] * vx[i] + vy[i] * vy[i]);
            if (v > cap) {
                vx[i] *= cap / v;
                vy[i] *= cap / v;
            }
            n.x += vx[i];
            n.y += vy[i];
        }
    }
}

/** The area the nodes take up, names too. */
function bounds(nodes: LayoutNode[]): { left: number; right: number; top: number; bottom: number } {
    return {
        left: Math.min(...nodes.map((n) => n.x - Math.max(n.r, 40))),
        right: Math.max(...nodes.map((n) => n.x + Math.max(n.r, 40))),
        top: Math.min(...nodes.map((n) => n.y - n.r - 8)),
        bottom: Math.max(...nodes.map((n) => n.y + n.r + 22)),
    };
}

/** Spreads the nodes out (in place, from the middle) until they reach the
 *  box's edges both ways, at the zoom that shows them all. Only ever
 *  further apart, so nothing starts to overlap. */
export function fillBox(nodes: LayoutNode[], width: number, height: number): void {
    if (nodes.length < 2) return;
    const { zoom } = fitView(nodes, width, height);
    const b = bounds(nodes);
    const spread = (centres: number[], taken: number, room: number): number => {
        const span = Math.max(...centres) - Math.min(...centres);
        // What the outer bubbles and names need doesn't grow.
        return span < 1 ? 1 : Math.max(1, Math.min(SPREAD_MAX, (room - (taken - span)) / span));
    };
    const sx = spread(nodes.map((n) => n.x), b.right - b.left, width / zoom);
    const sy = spread(nodes.map((n) => n.y), b.bottom - b.top, height / zoom);
    for (const n of nodes) {
        n.x *= sx;
        n.y *= sy;
    }
}

/** The view that shows every node (names too) in a box: centred on them,
 *  zoomed out if needed, never in. */
export function fitView(nodes: LayoutNode[], width: number, height: number): { x: number; y: number; zoom: number } {
    if (nodes.length === 0) return { x: 0, y: 0, zoom: 1 };
    const { left, right, top, bottom } = bounds(nodes);
    const zoom = Math.max(0.3, Math.min(1, width / (right - left), height / (bottom - top)));
    return { x: (-(left + right) / 2) * zoom, y: (-(top + bottom) / 2) * zoom, zoom };
}

// ── Bubbles inside bubbles: a tag that implies another sits in its bubble ──

/** The bubble each tag sits in: of the tags on screen it implies, the one
 *  with the fewest files (the closest fit; of equals, the one that implies
 *  the other). `ruled`: every implication, chains included. */
export function homesOf(
    tags: { id: number; yes: number }[],
    ruled: { from: number; to: number }[],
): Map<number, number> {
    const yes = new Map(tags.map((t) => [t.id, t.yes]));
    const above = new Map<number, number>();
    for (const r of ruled) above.set(r.from, (above.get(r.from) ?? 0) + 1);
    const closer = (a: number, b: number): boolean => {
        const files = yes.get(a)! - yes.get(b)!;
        const chain = (above.get(b) ?? 0) - (above.get(a) ?? 0);
        return (files || chain || a - b) < 0;
    };
    const homes = new Map<number, number>();
    for (const { from, to } of ruled) {
        if (!yes.has(from) || !yes.has(to)) continue;
        const now = homes.get(from);
        if (now === undefined || closer(to, now)) homes.set(from, to);
    }
    return homes;
}

/** The bubbles a tag sits in, the closest first. */
export function outwards(id: number, homes: Map<number, number>): number[] {
    const out: number[] = [];
    for (let at = homes.get(id); at !== undefined; at = homes.get(at)) out.push(at);
    return out;
}

/** Circles side by side in as small a circle as it finds, around 0, 0;
 *  `r`: that circle's radius. */
export function packCircles(radii: number[]): { spots: { x: number; y: number }[]; r: number } {
    const order = radii.map((_, i) => i).sort((a, b) => radii[b] - radii[a]);
    const placed: { x: number; y: number; r: number; i: number }[] = [];
    for (const i of order) {
        const r = radii[i];
        // Touching one already placed (or two), as near the middle as fits.
        let best: { x: number; y: number } | null = placed.length === 0 ? { x: 0, y: 0 } : null;
        for (const p of placed) {
            for (let k = 0; k < 48; k++) {
                const a = (k * Math.PI) / 24;
                const x = p.x + Math.cos(a) * (p.r + r);
                const y = p.y + Math.sin(a) * (p.r + r);
                if (best && Math.hypot(x, y) >= Math.hypot(best.x, best.y) - 1e-6) continue;
                if (placed.every((q) => Math.hypot(q.x - x, q.y - y) >= q.r + r - 1e-6)) best = { x, y };
            }
        }
        placed.push({ ...best!, r, i });
    }
    // The middle that needs the smallest circle: step toward the farthest.
    let cx = 0;
    let cy = 0;
    const reach = (p: { x: number; y: number; r: number }) => Math.hypot(p.x - cx, p.y - cy) + p.r;
    for (let k = 1; k <= 300; k++) {
        const far = placed.reduce((m, p) => (reach(p) > reach(m) ? p : m), placed[0]);
        if (!far) break;
        cx += (far.x - cx) / (k + 1);
        cy += (far.y - cy) / (k + 1);
    }
    const spots = new Array<{ x: number; y: number }>(radii.length);
    for (const p of placed) spots[p.i] = { x: p.x - cx, y: p.y - cy };
    return { spots, r: Math.max(0, ...placed.map(reach)) };
}

export interface Nested {
    /** Its bubble's size: grown if needed to hold what's inside. */
    r: number;
    /** The outermost bubble it's in (itself when in none), and where in it. */
    root: number;
    dx: number;
    dy: number;
    /** Bubbles around it; whether it has some inside. */
    depth: number;
    holds: boolean;
}

/** Every tag's bubble with those inside it packed. `name`: half the width of
 *  its name, which is kept clear inside a bubble. */
export function nest(tags: { id: number; r: number; name: number }[], homes: Map<number, number>): Map<number, Nested> {
    const inside = new Map<number, typeof tags>();
    for (const t of tags) {
        const home = homes.get(t.id);
        if (home !== undefined) inside.set(home, [...(inside.get(home) ?? []), t]);
    }
    const out = new Map<number, Nested>();
    const spotIn = new Map<number, { x: number; y: number }>();
    const size = (t: (typeof tags)[number]): number => {
        const kids = inside.get(t.id) ?? [];
        let r = t.r;
        if (kids.length > 0) {
            const pack = packCircles(kids.map((k) => Math.max(size(k) + 15, k.name)));
            kids.forEach((k, i) => spotIn.set(k.id, pack.spots[i]));
            r = Math.max(r, pack.r + 4);
        }
        out.set(t.id, { r, root: t.id, dx: 0, dy: 0, depth: 0, holds: kids.length > 0 });
        return r;
    };
    const place = (t: (typeof tags)[number], root: number, dx: number, dy: number, depth: number): void => {
        Object.assign(out.get(t.id)!, { root, dx, dy, depth });
        for (const k of inside.get(t.id) ?? []) {
            const at = spotIn.get(k.id)!;
            place(k, root, dx + at.x, dy + at.y, depth + 1);
        }
    };
    for (const t of tags) {
        if (homes.has(t.id)) continue;
        size(t);
        place(t, t.id, 0, 0, 0);
    }
    return out;
}

/** Area shared by two circles (radii r1, r2) d apart. */
function lens(r1: number, r2: number, d: number): number {
    if (d >= r1 + r2) return 0;
    if (d <= Math.abs(r1 - r2)) return Math.PI * Math.min(r1, r2) ** 2;
    const a = r1 * r1 * Math.acos((d * d + r1 * r1 - r2 * r2) / (2 * d * r1));
    const b = r2 * r2 * Math.acos((d * d + r2 * r2 - r1 * r1) / (2 * d * r2));
    const c = 0.5 * Math.sqrt((-d + r1 + r2) * (d + r1 - r2) * (d - r1 + r2) * (d + r1 + r2));
    return a + b - c;
}

/**
 * A pair's Venn: circles with areas for a and b, overlapping by the area for
 * both. Radii and the distance between centres, with the bigger circle
 * `size` across.
 */
export function venn(a: number, b: number, both: number, size: number): { ra: number; rb: number; d: number } {
    // Area per file: the bigger circle is `size` across.
    const perFile = (Math.PI * (size / 2) ** 2) / Math.max(a, b, 1);
    const ra = Math.sqrt((a * perFile) / Math.PI);
    const rb = Math.sqrt((b * perFile) / Math.PI);
    const want = both * perFile;
    // The distance whose overlap matches: the overlap shrinks as d grows.
    let lo = Math.abs(ra - rb);
    let hi = ra + rb;
    for (let k = 0; k < 40; k++) {
        const mid = (lo + hi) / 2;
        if (lens(ra, rb, mid) > want) lo = mid;
        else hi = mid;
    }
    return { ra, rb, d: (lo + hi) / 2 };
}
