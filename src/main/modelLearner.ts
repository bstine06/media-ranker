// main/modelLearner.ts
// The Model's learning, in its own process (main/model.ts starts it): for
// each tag, learns from its yes and no answers what the tag looks like, and
// tests itself on answers it was not shown, to tell whether the model can
// see that tag at all.
//
// A video's guess comes from its best frame: a yes only means some moment
// shows the tag, so each yes video lends the frame that looks most like the
// tag (picked again as the learning improves), while every frame of a no
// file is a no.
//
// In:  { type: "learn", indexPath, model, tags: [{ id, yes, no }] }
// Out: { type: "tag", result } per tag, then { type: "end" }

import Database from "better-sqlite3";

const DIM = 768;
/** Frames of a no file used (spread over it): more add little. */
const NO_FRAMES = 30;
/** Answers needed on each side before it says anything. */
const MIN_EACH = 5;
/** And before it says it can't see a tag. */
const MIN_CANT = 15;
/** How well it must rank (see `auc`) to count as seeing the tag. */
const SEES = 0.7;
const FOLDS = 5;

export interface TagSkill {
    id: number;
    /** Answers it could use (files read so far). */
    yes: number;
    no: number;
    verdict: "sees" | "cant" | "more";
    /** Of a yes file and a no file it wasn't shown, how often it ranks the
     *  yes higher (0.5: a coin flip). Null: too few answers. */
    auc: number | null;
}

const port = process.parentPort;
port.on("message", (e: { data: { type: string; indexPath: string; model: string; tags: { id: number; yes: number[]; no: number[] }[] } }) => {
    if (e.data.type === "learn") learnAll(e.data.indexPath, e.data.model, e.data.tags);
});

function learnAll(indexPath: string, model: string, tags: { id: number; yes: number[]; no: number[] }[]): void {
    let db: Database.Database;
    try {
        db = new Database(indexPath, { readonly: true, fileMustExist: true });
    } catch {
        port.postMessage({ type: "end" });
        return;
    }
    const ok = new Set(
        (db.prepare(`SELECT file_id FROM items WHERE model = ? AND error IS NULL AND frames > 0`).all(model) as {
            file_id: number;
        }[]).map((r) => r.file_id),
    );
    const frameQuery = db.prepare(`SELECT vec FROM frames WHERE file_id = ? ORDER BY t`);
    const cache = new Map<number, Float32Array[]>();
    const framesOf = (id: number): Float32Array[] => {
        let f = cache.get(id);
        if (!f) {
            f = (frameQuery.all(id) as { vec: Buffer }[]).map((r) => fromHalf(r.vec));
            cache.set(id, f);
        }
        return f;
    };
    for (const t of tags) {
        const yes = t.yes.filter((id) => ok.has(id));
        const no = t.no.filter((id) => ok.has(id));
        port.postMessage({ type: "tag", result: judge(t.id, yes.map(framesOf), no.map((id) => spread(framesOf(id), NO_FRAMES))) });
    }
    db.close();
    port.postMessage({ type: "end" });
}

/** Learns the tag on most answers, guesses the rest, five times over. */
function judge(id: number, yes: Float32Array[][], no: Float32Array[][]): TagSkill {
    const base = { id, yes: yes.length, no: no.length };
    if (yes.length < MIN_EACH || no.length < MIN_EACH) return { ...base, verdict: "more", auc: null };
    const folds = Math.min(FOLDS, yes.length, no.length);
    const yesScores: number[] = [];
    const noScores: number[] = [];
    const yi = shuffled(yes.length);
    const ni = shuffled(no.length);
    for (let k = 0; k < folds; k++) {
        const trainYes = yi.filter((_, i) => i % folds !== k).map((i) => yes[i]);
        const trainNo = ni.filter((_, i) => i % folds !== k).map((i) => no[i]);
        const m = learn(trainYes, trainNo);
        yi.forEach((i, j) => j % folds === k && yesScores.push(best(m, yes[i])));
        ni.forEach((i, j) => j % folds === k && noScores.push(best(m, no[i])));
    }
    const auc = aucOf(yesScores, noScores);
    // How sure: the usual error of this measure for these counts.
    const se = aucError(auc, yesScores.length, noScores.length);
    const low = auc - 1.64 * se;
    const high = auc + 1.64 * se;
    const verdict =
        low >= SEES ? "sees" : high < SEES && yes.length >= MIN_CANT && no.length >= MIN_CANT ? "cant" : "more";
    return { ...base, verdict, auc };
}

interface Learned {
    w: Float32Array;
    b: number;
}
const dot = (a: Float32Array, b: Float32Array): number => {
    let s = 0;
    for (let i = 0; i < DIM; i++) s += a[i] * b[i];
    return s;
};
const best = (m: Learned, frames: Float32Array[]): number => {
    let top = -Infinity;
    for (const f of frames) top = Math.max(top, dot(m.w, f) + m.b);
    return top;
};

/** Yes files lend their most tag-like frame; no files all of theirs. */
function learn(yes: Float32Array[][], no: Float32Array[][]): Learned {
    const negs = no.flat();
    // A first guess at the direction: yes frames on average, minus no frames.
    const w = new Float32Array(DIM);
    for (const fs of yes) for (const f of fs) for (let i = 0; i < DIM; i++) w[i] += f[i] / fs.length / yes.length;
    for (const f of negs) for (let i = 0; i < DIM; i++) w[i] -= f[i] / negs.length;
    let m: Learned = { w, b: 0 };
    for (let round = 0; round < 3; round++) {
        const picks = yes.map((fs) => fs.reduce((a, f) => (dot(m.w, f) > dot(m.w, a) ? f : a), fs[0]));
        m = logistic(picks, negs);
    }
    return m;
}

/** Plain logistic regression, the two sides weighted equally. */
function logistic(pos: Float32Array[], neg: Float32Array[]): Learned {
    // Fingerprints are length 1, so each number is small: scaled up to learn.
    const S = Math.sqrt(DIM);
    const w = new Float32Array(DIM);
    let b = 0;
    const lr = 0.5;
    const l2 = 1e-3;
    const g = new Float32Array(DIM);
    const wp = 0.5 / pos.length;
    const wn = 0.5 / neg.length;
    for (let it = 0; it < 150; it++) {
        g.fill(0);
        let gb = 0;
        const step = (x: Float32Array, y: number, weight: number) => {
            let z = b;
            for (let i = 0; i < DIM; i++) z += w[i] * x[i] * S;
            const p = 1 / (1 + Math.exp(-z));
            const d = (p - y) * weight;
            for (let i = 0; i < DIM; i++) g[i] += d * x[i] * S;
            gb += d;
        };
        for (const x of pos) step(x, 1, wp);
        for (const x of neg) step(x, 0, wn);
        for (let i = 0; i < DIM; i++) w[i] -= lr * (g[i] + l2 * w[i]);
        b -= lr * gb;
    }
    for (let i = 0; i < DIM; i++) w[i] *= S;
    return { w, b };
}

/** Share of (yes, no) pairs the yes wins; ties count half. */
function aucOf(yes: number[], no: number[]): number {
    const all = [...yes.map((s) => [s, 1]), ...no.map((s) => [s, 0])].sort((a, b) => a[0] - b[0]);
    let rankSum = 0;
    for (let i = 0; i < all.length; ) {
        let j = i;
        while (j < all.length && all[j][0] === all[i][0]) j++;
        const rank = (i + j + 1) / 2;
        for (let k = i; k < j; k++) if (all[k][1] === 1) rankSum += rank;
        i = j;
    }
    return (rankSum - (yes.length * (yes.length + 1)) / 2) / (yes.length * no.length);
}

/** Hanley & McNeil's standard error of an AUC. */
function aucError(a: number, np: number, nn: number): number {
    const q1 = a / (2 - a);
    const q2 = (2 * a * a) / (1 + a);
    return Math.sqrt((a * (1 - a) + (np - 1) * (q1 - a * a) + (nn - 1) * (q2 - a * a)) / (np * nn));
}

function spread<T>(list: T[], n: number): T[] {
    if (list.length <= n) return list;
    return Array.from({ length: n }, (_, k) => list[Math.floor(((k + 0.5) * list.length) / n)]);
}

/** A fixed order (the same answers give the same result every time). */
function shuffled(n: number): number[] {
    const a = Array.from({ length: n }, (_, i) => i);
    let seed = 12345;
    for (let i = n - 1; i > 0; i--) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const j = seed % (i + 1);
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function fromHalf(buf: Buffer): Float32Array {
    const out = new Float32Array(DIM);
    for (let i = 0; i < DIM; i++) {
        const h = buf.readUInt16LE(i * 2);
        const s = h & 0x8000 ? -1 : 1;
        const e = (h >> 10) & 31;
        const f = h & 1023;
        out[i] = e === 0 ? s * 2 ** -14 * (f / 1024) : e === 31 ? s * Infinity : s * 2 ** (e - 15) * (1 + f / 1024);
    }
    return out;
}
