// The tag web's drawing maths (Stats → Tags): which pairs get a line, a
// force layout that pulls linked tags together, and the circles of a
// pair's Venn. Pure: no React.

/** A pair turns up together at least this many times more than if the two
 *  tags were unrelated: a line. */
export const LINE_LIFT = 1.5;
/** And at least this many files together. */
export const LINE_MIN_FILES = 3;
/** From this much more: a strong (thick) line. */
export const STRONG_LIFT = 3;

/** 0–1: how hard a line pulls (LINE_LIFT → 0, 4× and over → 1). */
export function pull(lift: number): number {
    return Math.max(0, Math.min(1, Math.log(lift / LINE_LIFT) / Math.log(4 / LINE_LIFT)));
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
    /** 0–1 (see pull). */
    strength: number;
}

/** A start spot for a tag never placed before: the same each time. */
export function seedSpot(id: number): { x: number; y: number } {
    const a = (id * 2.399963) % (Math.PI * 2);
    const d = 80 + ((id * 37) % 160);
    return { x: Math.cos(a) * d, y: Math.sin(a) * d };
}

/**
 * Moves the nodes (in place) so linked ones sit close and the rest spread
 * out: every pair pushes apart, each link pulls (stronger ones closer), a
 * light pull to the middle keeps loose tags in view.
 */
export function settleLayout(nodes: LayoutNode[], links: LayoutLink[], steps = 400): void {
    const at = new Map(nodes.map((n, i) => [n.id, i]));
    const vx = new Float64Array(nodes.length);
    const vy = new Float64Array(nodes.length);
    for (let step = 0; step < steps; step++) {
        const heat = 1 - step / steps;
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
                const room = nodes[i].r + nodes[j].r + 18;
                // Push apart, hard when overlapping.
                const push = 2200 / d2 + (d < room ? (room - d) * 0.5 : 0);
                fx[i] -= (dx / d) * push;
                fy[i] -= (dy / d) * push;
                fx[j] += (dx / d) * push;
                fy[j] += (dy / d) * push;
            }
        }
        for (const l of links) {
            const i = at.get(l.a);
            const j = at.get(l.b);
            if (i === undefined || j === undefined) continue;
            const dx = nodes[j].x - nodes[i].x;
            const dy = nodes[j].y - nodes[i].y;
            const d = Math.sqrt(dx * dx + dy * dy) || 0.1;
            const rest = nodes[i].r + nodes[j].r + 120 - 70 * l.strength;
            const k = 0.02 + 0.04 * l.strength;
            const f = (d - rest) * k;
            fx[i] += (dx / d) * f;
            fy[i] += (dy / d) * f;
            fx[j] -= (dx / d) * f;
            fy[j] -= (dy / d) * f;
        }
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            if (n.fixed) continue;
            fx[i] -= n.x * 0.012;
            fy[i] -= n.y * 0.012;
            vx[i] = (vx[i] + fx[i]) * 0.8;
            vy[i] = (vy[i] + fy[i]) * 0.8;
            const cap = 4 + 30 * heat;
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
