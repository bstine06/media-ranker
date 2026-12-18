// main/dupMath.ts
// Are two files copies of each other? Decided on small color pictures of
// them ("prints", made in modelLearner.ts): a photo is one, a video several
// a second. The embeddings only pick which pairs to look at: the same
// person at the same spot on two days looks alike to the Model, and isn't
// a copy.
//
// Two pictures match when nearly every cell of each is within the range of
// the cells around the same spot in the other: a slight crop or a frame
// taken a moment later shifts edges and passes, other clothes don't. The
// limits were measured on made-up clips: re-encodes, GIFs, trims and 3%
// crops pass; another shirt, another shade of it, or other movement in the
// same room don't (nor do crops of 5% a side). Two videos match when one lines up with the other frame
// after frame from some starting point, so a trimmed copy still does.

/** Cells per side of a print: photos have no timing to go by, so more. */
export const PHOTO_SIDE = 32;
export const VIDEO_SIDE = 16;
/** Prints a second of a video. */
export const PRINT_FPS = 4;

/** A cell is off when it's this far (of 255) outside the other's range… */
const CELL_OFF = 20;
/** …and pictures match with at most this share of their cells off. */
const OFF_SHARE = 0.03;
/** Videos: the shorter one must overlap the longer by this share of it… */
const OVERLAP = 0.6;
/** …and this share of the overlapping frames must match. */
const FRAMES_MATCH = 0.8;
/** Videos under this many prints (2 s) have too little timing to go by: they
 *  only match ones as long (a still would match every video with that
 *  moment in it, and chain them all into one group). */
const SHORT = 2 * PRINT_FPS;
/** Frames tried first at each starting point; under half matching: no. */
const PROBES = 24;

/** A file's prints, one after another, RGB, side × side each. `lo` and
 *  `hi`: each cell's range with the cells around it. */
export interface Prints {
    side: number;
    count: number;
    data: Uint8Array;
    lo: Uint8Array;
    hi: Uint8Array;
}

export function printsOf(data: Uint8Array, side: number): Prints {
    const size = side * side * 3;
    const count = Math.floor(data.length / size);
    const lo = new Uint8Array(count * size);
    const hi = new Uint8Array(count * size);
    for (let f = 0; f < count; f++)
        for (let y = 0; y < side; y++)
            for (let x = 0; x < side; x++)
                for (let c = 0; c < 3; c++) {
                    let min = 255;
                    let max = 0;
                    for (let v = Math.max(0, y - 1); v <= Math.min(side - 1, y + 1); v++)
                        for (let u = Math.max(0, x - 1); u <= Math.min(side - 1, x + 1); u++) {
                            const d = data[f * size + (v * side + u) * 3 + c];
                            if (d < min) min = d;
                            if (d > max) max = d;
                        }
                    const o = f * size + (y * side + x) * 3 + c;
                    lo[o] = min;
                    hi[o] = max;
                }
    return { side, count, data, lo, hi };
}

/** Whether picture i of a and picture j of b are the same picture. */
export function samePicture(a: Prints, i: number, b: Prints, j: number): boolean {
    const size = a.side * a.side * 3;
    const allowed = OFF_SHARE * a.side * a.side;
    let off = 0;
    for (let p = i * size, q = j * size, end = p + size; p < end; p += 3, q += 3) {
        for (let c = 0; c < 3; c++) {
            const v = a.data[p + c];
            const w = b.data[q + c];
            if (
                v < b.lo[q + c] - CELL_OFF ||
                v > b.hi[q + c] + CELL_OFF ||
                w < a.lo[p + c] - CELL_OFF ||
                w > a.hi[p + c] + CELL_OFF
            ) {
                if (++off > allowed) return false;
                break;
            }
        }
    }
    return true;
}

/** Whether two photos, or two videos, are copies. */
export function sameFile(a: Prints, b: Prints): boolean {
    if (a.count === 0 || b.count === 0 || a.side !== b.side) return false;
    const [short, long] = a.count <= b.count ? [a, b] : [b, a];
    if (short.count < SHORT && long.count - short.count > 1) return false;
    const need = Math.max(1, Math.ceil(short.count * OVERLAP));
    // Starting points: the short one's first frame at `at` in the long one
    // (below 0: both were trimmed, at different ends). Whole copies first.
    const first = need - short.count;
    const last = long.count - need;
    if (linesUp(short, long, 0)) return true;
    for (let at = first; at <= last; at++) if (at !== 0 && linesUp(short, long, at)) return true;
    return false;
}

function linesUp(short: Prints, long: Prints, at: number): boolean {
    const from = Math.max(0, -at);
    const to = Math.min(short.count, long.count - at);
    const n = to - from;
    // A copy's frames are sampled up to a frame off: the neighbours count.
    const hit = (i: number) => {
        const j = i + at;
        return (
            samePicture(short, i, long, j) ||
            (j > 0 && samePicture(short, i, long, j - 1)) ||
            (j + 1 < long.count && samePicture(short, i, long, j + 1))
        );
    };
    if (n > PROBES * 2) {
        let hits = 0;
        for (let k = 0; k < PROBES; k++) if (hit(from + Math.floor(((k + 0.5) * n) / PROBES))) hits++;
        if (hits < PROBES / 2) return false;
    }
    let misses = 0;
    const allowed = Math.floor(n * (1 - FRAMES_MATCH));
    for (let i = from; i < to; i++) if (!hit(i) && ++misses > allowed) return false;
    return true;
}

/** Every pair at least `bar` alike (a before b in the list), comparing all
 *  of them. `vecs`: unit vectors, one after another. */
export function alikePairs(vecs: Float32Array, dim: number, bar: number): [number, number][] {
    const n = Math.floor(vecs.length / dim);
    const out: [number, number][] = [];
    const whole = dim - (dim % 4);
    for (let i = 0; i < n; i++) {
        const a = vecs.subarray(i * dim, (i + 1) * dim);
        for (let j = i + 1; j < n; j++) {
            const o = j * dim;
            let s0 = 0;
            let s1 = 0;
            let s2 = 0;
            let s3 = 0;
            let k = 0;
            for (; k < whole; k += 4) {
                s0 += a[k] * vecs[o + k];
                s1 += a[k + 1] * vecs[o + k + 1];
                s2 += a[k + 2] * vecs[o + k + 2];
                s3 += a[k + 3] * vecs[o + k + 3];
            }
            for (; k < dim; k++) s0 += a[k] * vecs[o + k];
            if (s0 + s1 + s2 + s3 >= bar) out.push([i, j]);
        }
    }
    return out;
}
