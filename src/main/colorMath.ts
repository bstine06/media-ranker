// main/colorMath.ts
// The sums behind color search (colors.ts): a picture's colors as CIELAB
// (where equal distances look about equally different), its palette (the
// few main colors and how much of it each covers) and its layout (an 8 × 8
// grid of average colors), and how far apart two of each are.
//
// Pictures come in as tiny RGB images, SIDE × SIDE (stretched to a square:
// the layout is "where in the frame", whatever its shape).

/** The tiny image's side (px). */
export const SIDE = 32;
/** The layout grid's side (cells). */
export const GRID = 8;
/** Colors in a palette (at most). */
export const PALETTE_SIZE = 5;
/** Bytes per stored layout grid (Lab, a byte each). */
export const GRID_BYTES = GRID * GRID * 3;

export type Lab = [number, number, number];

const linear = (c: number): number => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const f = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);

/** sRGB (0–255) to CIELAB (D65). */
export function rgbToLab(r: number, g: number, b: number): Lab {
    const R = linear(r);
    const G = linear(g);
    const B = linear(b);
    const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
    const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
    const fx = f(x);
    const fy = f(y);
    const fz = f(z);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** How different two colors look (CIE76: distance in Lab). */
export const deltaE = (p: ArrayLike<number>, i: number, q: ArrayLike<number>, j: number): number =>
    Math.hypot(p[i] - q[j], p[i + 1] - q[j + 1], p[i + 2] - q[j + 2]);

/** Every pixel of a tiny RGB image (rgb24) as Lab, three numbers each. */
export function pixelsToLab(rgb: Uint8Array): Float32Array {
    const n = Math.floor(rgb.length / 3);
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
        const [L, a, b] = rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
        out[i * 3] = L;
        out[i * 3 + 1] = a;
        out[i * 3 + 2] = b;
    }
    return out;
}

/** A SIDE × SIDE image's layout: each cell's average color (Lab). */
export function layoutGrid(lab: Float32Array, side = SIDE): Float32Array {
    const out = new Float32Array(GRID * GRID * 3);
    const cell = side / GRID;
    for (let y = 0; y < side; y++) {
        for (let x = 0; x < side; x++) {
            const c = (Math.floor(y / cell) * GRID + Math.floor(x / cell)) * 3;
            const p = (y * side + x) * 3;
            out[c] += lab[p];
            out[c + 1] += lab[p + 1];
            out[c + 2] += lab[p + 2];
        }
    }
    const n = cell * cell;
    for (let i = 0; i < out.length; i++) out[i] /= n;
    return out;
}

/** A layout grid turned this many quarter turns counter-clockwise (a
 *  file's rotation setting: grids are kept as the file is on disk). */
export function turnGrid(grid: Float32Array, turns: number): Float32Array {
    const k = ((turns % 4) + 4) % 4;
    if (k === 0) return grid;
    let g = grid;
    for (let t = 0; t < k; t++) {
        const next = new Float32Array(g.length);
        for (let i = 0; i < GRID; i++) {
            for (let j = 0; j < GRID; j++) {
                const from = (j * GRID + (GRID - 1 - i)) * 3;
                const to = (i * GRID + j) * 3;
                next[to] = g[from];
                next[to + 1] = g[from + 1];
                next[to + 2] = g[from + 2];
            }
        }
        g = next;
    }
    return g;
}

/** How far apart two layouts are: the average difference cell by cell. */
export function layoutDistance(a: Float32Array, b: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < GRID * GRID * 3; i += 3) sum += deltaE(a, i, b, i);
    return sum / (GRID * GRID);
}

/** A palette: its colors (Lab, three numbers each) and the share of the
 *  picture each covers (adding up to 1). */
export interface Palette {
    colors: Float32Array;
    weights: Float32Array;
}

/**
 * The main colors of these pixels (Lab): k-means, started from spread-out
 * colors (each the one furthest from those picked so far), so the same
 * picture always gives the same palette.
 */
export function palette(lab: Float32Array, k = PALETTE_SIZE): Palette {
    const n = Math.floor(lab.length / 3);
    if (n === 0) return { colors: new Float32Array(0), weights: new Float32Array(0) };
    const centres: number[][] = [];
    // The first: the average color; then each the pixel furthest from all.
    const mean = [0, 0, 0];
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) mean[c] += lab[i * 3 + c] / n;
    const nearest = new Float32Array(n).fill(Infinity);
    let pick = 0;
    let best = -1;
    for (let i = 0; i < n; i++) {
        const d = Math.hypot(lab[i * 3] - mean[0], lab[i * 3 + 1] - mean[1], lab[i * 3 + 2] - mean[2]);
        if (d > best) {
            best = d;
            pick = i;
        }
    }
    centres.push([mean[0], mean[1], mean[2]]);
    while (centres.length < k) {
        const c = centres[centres.length - 1];
        best = -1;
        for (let i = 0; i < n; i++) {
            const d = Math.hypot(lab[i * 3] - c[0], lab[i * 3 + 1] - c[1], lab[i * 3 + 2] - c[2]);
            if (d < nearest[i]) nearest[i] = d;
            if (nearest[i] > best) {
                best = nearest[i];
                pick = i;
            }
        }
        // Every pixel already on a color picked: no more colors.
        if (best < 1) break;
        centres.push([lab[pick * 3], lab[pick * 3 + 1], lab[pick * 3 + 2]]);
    }
    const assign = new Int32Array(n).fill(-1);
    for (let round = 0; round < 12; round++) {
        let moved = false;
        for (let i = 0; i < n; i++) {
            let at = 0;
            let d0 = Infinity;
            for (let c = 0; c < centres.length; c++) {
                const d = Math.hypot(lab[i * 3] - centres[c][0], lab[i * 3 + 1] - centres[c][1], lab[i * 3 + 2] - centres[c][2]);
                if (d < d0) {
                    d0 = d;
                    at = c;
                }
            }
            if (assign[i] !== at) {
                assign[i] = at;
                moved = true;
            }
        }
        const sums = centres.map(() => [0, 0, 0, 0]);
        for (let i = 0; i < n; i++) {
            const s = sums[assign[i]];
            s[0] += lab[i * 3];
            s[1] += lab[i * 3 + 1];
            s[2] += lab[i * 3 + 2];
            s[3]++;
        }
        for (let c = 0; c < centres.length; c++) {
            if (sums[c][3] > 0) centres[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
        }
        if (!moved) break;
    }
    const counts = new Array(centres.length).fill(0);
    for (let i = 0; i < n; i++) counts[assign[i]]++;
    // Largest share first; empty ones dropped.
    const order = centres.map((_, c) => c).filter((c) => counts[c] > 0).sort((a, b) => counts[b] - counts[a]);
    const colors = new Float32Array(order.length * 3);
    const weights = new Float32Array(order.length);
    order.forEach((c, i) => {
        colors.set(centres[c], i * 3);
        weights[i] = counts[c] / n;
    });
    return { colors, weights };
}

/**
 * How far apart two palettes are: the least color difference it takes to
 * turn one into the other, moving each share to the nearest colors that
 * still have room (earth mover's distance, worked out greedily: cheapest
 * pairs first; with five colors a side it's close to exact). So 90 %
 * white with a little blue and 90 % blue with a little white are far apart.
 */
export function paletteDistance(p: Palette, q: Palette): number {
    const pairs: { i: number; j: number; d: number }[] = [];
    for (let i = 0; i < p.weights.length; i++) {
        for (let j = 0; j < q.weights.length; j++) pairs.push({ i, j, d: deltaE(p.colors, i * 3, q.colors, j * 3) });
    }
    if (pairs.length === 0) return Infinity;
    pairs.sort((a, b) => a.d - b.d);
    const left = Array.from(p.weights);
    const room = Array.from(q.weights);
    let cost = 0;
    for (const { i, j, d } of pairs) {
        const m = Math.min(left[i], room[j]);
        if (m <= 0) continue;
        cost += m * d;
        left[i] -= m;
        room[j] -= m;
    }
    return cost;
}

// ── Kept as bytes ──
// Lab in a byte a number: L 0–100 as 0–250, a and b from −128 as 0–255
// (well within what one step of a byte can be told apart).

export function gridToBytes(grid: Float32Array): Uint8Array {
    const out = new Uint8Array(grid.length);
    for (let i = 0; i < grid.length; i += 3) {
        out[i] = Math.max(0, Math.min(250, Math.round(grid[i] * 2.5)));
        out[i + 1] = Math.max(0, Math.min(255, Math.round(grid[i + 1] + 128)));
        out[i + 2] = Math.max(0, Math.min(255, Math.round(grid[i + 2] + 128)));
    }
    return out;
}

export function bytesToGrid(bytes: Uint8Array, at = 0): Float32Array {
    const out = new Float32Array(GRID_BYTES);
    for (let i = 0; i < GRID_BYTES; i += 3) {
        out[i] = bytes[at + i] / 2.5;
        out[i + 1] = bytes[at + i + 1] - 128;
        out[i + 2] = bytes[at + i + 2] - 128;
    }
    return out;
}

/** A palette as bytes: four a color (L, a, b, its share 0–255). */
export function paletteToBytes(p: Palette): Uint8Array {
    const out = new Uint8Array(p.weights.length * 4);
    for (let i = 0; i < p.weights.length; i++) {
        out[i * 4] = Math.max(0, Math.min(250, Math.round(p.colors[i * 3] * 2.5)));
        out[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(p.colors[i * 3 + 1] + 128)));
        out[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(p.colors[i * 3 + 2] + 128)));
        out[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(p.weights[i] * 255)));
    }
    return out;
}

export function bytesToPalette(bytes: Uint8Array): Palette {
    const n = Math.floor(bytes.length / 4);
    const colors = new Float32Array(n * 3);
    const weights = new Float32Array(n);
    let total = 0;
    for (let i = 0; i < n; i++) {
        colors[i * 3] = bytes[i * 4] / 2.5;
        colors[i * 3 + 1] = bytes[i * 4 + 1] - 128;
        colors[i * 3 + 2] = bytes[i * 4 + 2] - 128;
        weights[i] = bytes[i * 4 + 3];
        total += weights[i];
    }
    if (total > 0) for (let i = 0; i < n; i++) weights[i] /= total;
    return { colors, weights };
}
