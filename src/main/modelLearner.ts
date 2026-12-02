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
// A yes given in a model round has a moment ("yes, here"): that yes lends
// the frame near it instead, unless those frames don't look like the tag
// at all (the moment was likely wrong), when it falls back as before.
//
// In:  { type: "learn", indexPath, model, tags: [{ id, yes, no, moments }] }
// Out: { type: "tag", result } per tag, then { type: "end" }
// In:  { type: "rank", indexPath, model, yes, no, moments, candidates,
//        description?, textVec?, textModel?, tokenizer? }
// Out: { type: "ranked", order, moments, textVec?, error? }: candidates least
//      sure first (read ones; the rest after, as given), each read video's
//      best moment in seconds. A tag with a description and fewer than
//      FEW answers either way goes by the description instead: best
//      matches first (textVec: its embedding, for main to keep).

import Database from "better-sqlite3";
import * as ort from "onnxruntime-node";
import { loadTokenizer } from "./siglipTokenizer";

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

/** A file's frames (in time order) and their times; a yes's moment. */
interface Bag {
    frames: Float32Array[];
    times: number[];
    moment?: number;
}
/** Frames this near a moment are "at" it (frames are about 2 s apart). */
const MOMENT_S = 3;

interface LearnMsg {
    type: "learn";
    indexPath: string;
    model: string;
    tags: { id: number; yes: number[]; no: number[]; moments?: Record<number, number> }[];
}
interface RankMsg {
    type: "rank";
    indexPath: string;
    model: string;
    yes: number[];
    no: number[];
    moments: Record<number, number>;
    candidates: number[];
    description?: string;
    textVec?: number[];
    textModel?: string;
    tokenizer?: string;
}
/** Below this many answers either way, a description beats learning. */
const FEW = 3;

const port = process.parentPort;
port.on("message", (e: { data: LearnMsg | RankMsg }) => {
    if (e.data.type === "learn") learnAll(e.data);
    else if (e.data.type === "rank") rank(e.data);
});

/** The library's embeddings, read as needed. */
function openIndex(indexPath: string, model: string) {
    const db = new Database(indexPath, { readonly: true, fileMustExist: true });
    const ok = new Set(
        (db.prepare(`SELECT file_id FROM items WHERE model = ? AND error IS NULL AND frames > 0`).all(model) as {
            file_id: number;
        }[]).map((r) => r.file_id),
    );
    const frameQuery = db.prepare(`SELECT t, vec FROM frames WHERE file_id = ? ORDER BY t`);
    const cache = new Map<number, Bag>();
    const bagOf = (id: number): Bag => {
        let b = cache.get(id);
        if (!b) {
            const rows = frameQuery.all(id) as { t: number; vec: Buffer }[];
            b = { frames: rows.map((r) => fromHalf(r.vec)), times: rows.map((r) => r.t) };
            cache.set(id, b);
        }
        return b;
    };
    return { db, ok, bagOf };
}

function learnAll(msg: LearnMsg): void {
    let ix: ReturnType<typeof openIndex>;
    try {
        ix = openIndex(msg.indexPath, msg.model);
    } catch {
        port.postMessage({ type: "end" });
        return;
    }
    for (const t of msg.tags) {
        const yes = t.yes.filter((id) => ix.ok.has(id)).map((id) => ({ ...ix.bagOf(id), moment: t.moments?.[id] }));
        const no = t.no.filter((id) => ix.ok.has(id)).map((id) => spread(ix.bagOf(id).frames, NO_FRAMES));
        port.postMessage({ type: "tag", result: judge(t.id, yes, no) });
    }
    ix.db.close();
    port.postMessage({ type: "end" });
}

async function rank(msg: RankMsg): Promise<void> {
    let ix: ReturnType<typeof openIndex>;
    try {
        ix = openIndex(msg.indexPath, msg.model);
    } catch (err) {
        port.postMessage({ type: "ranked", order: msg.candidates, moments: {}, error: String(err) });
        return;
    }
    const yes = msg.yes.filter((id) => ix.ok.has(id)).map((id) => ({ ...ix.bagOf(id), moment: msg.moments[id] }));
    const no = msg.no.filter((id) => ix.ok.has(id)).map((id) => spread(ix.bagOf(id).frames, NO_FRAMES));
    // Few answers and a description: by the words, best matches first.
    if ((yes.length < FEW || no.length < FEW) && msg.description) {
        try {
            const text = msg.textVec ? Float32Array.from(msg.textVec) : await embedText(msg);
            const scored: { id: number; s: number }[] = [];
            const unread: number[] = [];
            const moments: Record<number, number> = {};
            for (const id of msg.candidates) {
                if (!ix.ok.has(id)) {
                    unread.push(id);
                    continue;
                }
                const bag = ix.bagOf(id);
                let top = -Infinity;
                bag.frames.forEach((f, k) => {
                    const s = dot(text, f);
                    if (s > top) {
                        top = s;
                        moments[id] = bag.times[k];
                    }
                });
                scored.push({ id, s: top });
            }
            ix.db.close();
            scored.sort((a, b) => b.s - a.s);
            port.postMessage({
                type: "ranked",
                order: [...scored.map((x) => x.id), ...unread],
                moments,
                textVec: Array.from(text),
            });
        } catch (err) {
            ix.db.close();
            port.postMessage({ type: "ranked", order: msg.candidates, moments: {}, error: `Description: ${String(err)}` });
        }
        return;
    }
    if (yes.length === 0 || no.length === 0) {
        ix.db.close();
        port.postMessage({
            type: "ranked",
            order: msg.candidates,
            moments: {},
            error: "Needs at least one yes and one no, or a description",
        });
        return;
    }
    const m = learn(yes, no);
    const scored: { id: number; unsure: number }[] = [];
    const unread: number[] = [];
    const moments: Record<number, number> = {};
    for (const id of msg.candidates) {
        if (!ix.ok.has(id)) {
            unread.push(id);
            continue;
        }
        const bag = ix.bagOf(id);
        let top = -Infinity;
        let at = 0;
        bag.frames.forEach((f, k) => {
            const s = dot(m.w, f) + m.b;
            if (s > top) {
                top = s;
                at = bag.times[k];
            }
        });
        moments[id] = at;
        // Closest to even odds first: those answers teach it the most. (By
        // the raw score's distance from 0: the odds themselves round off
        // to 0 or 1 for files it's sure about.)
        scored.push({ id, unsure: Math.abs(top) });
    }
    ix.db.close();
    scored.sort((a, b) => a.unsure - b.unsure);
    port.postMessage({ type: "ranked", order: [...scored.map((x) => x.id), ...unread], moments });
}

/** Learns the tag on most answers, guesses the rest, five times over. */
function judge(id: number, yes: Bag[], no: Float32Array[][]): TagSkill {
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
        yi.forEach((i, j) => j % folds === k && yesScores.push(best(m, yes[i].frames)));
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

/** Yes files lend their most tag-like frame (near their moment, if they
 *  have one); no files all of theirs. */
function learn(yes: Bag[], no: Float32Array[][]): Learned {
    const negs = no.flat();
    // A first guess at the direction: yes frames on average (a moment's
    // frames, where there is one), minus no frames.
    const w = new Float32Array(DIM);
    for (const bag of yes) {
        const fs = near(bag) ?? bag.frames;
        for (const f of fs) for (let i = 0; i < DIM; i++) w[i] += f[i] / fs.length / yes.length;
    }
    for (const f of negs) for (let i = 0; i < DIM; i++) w[i] -= f[i] / negs.length;
    let m: Learned = { w, b: 0 };
    const top = (fs: Float32Array[]) => fs.reduce((a, f) => (dot(m.w, f) > dot(m.w, a) ? f : a), fs[0]);
    for (let round = 0; round < 3; round++) {
        const first = round === 0;
        const picks = yes.map((bag) => {
            const best = top(bag.frames);
            const at = near(bag);
            if (!at) return best;
            const here = top(at);
            // The frames at the moment look like a no while another moment
            // looks like a yes: the moment was likely wrong.
            if (!first && dot(m.w, here) + m.b < 0 && dot(m.w, best) + m.b > 0) return best;
            return here;
        });
        m = logistic(picks, negs);
    }
    return m;
}

/** A yes's frames at its moment, or null (no moment, or none near it). */
function near(bag: Bag): Float32Array[] | null {
    if (bag.moment == null) return null;
    const at = bag.frames.filter((_, k) => Math.abs(bag.times[k] - bag.moment!) <= MOMENT_S);
    return at.length > 0 ? at : null;
}

/** Plain logistic regression, the two sides weighted equally. */
function logistic(pos: Float32Array[], neg: Float32Array[]): Learned {
    // Embeddings are length 1, so each number is small: scaled up to learn.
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

/** A description's embedding from the text encoder, as SigLIP 2 was
 *  trained to read it (lower case, in a sentence). */
async function embedText(msg: RankMsg): Promise<Float32Array> {
    if (!msg.textModel || !msg.tokenizer || !msg.description) throw new Error("No text encoder");
    const ids = loadTokenizer(msg.tokenizer).encode(`this is a photo of ${msg.description.toLowerCase()}.`);
    const session = await ort.InferenceSession.create(msg.textModel, { executionProviders: ["cpu"] });
    const r = await session.run({ input_ids: new ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]) });
    const v = r.pooler_output.data as Float32Array;
    let s = 0;
    for (let i = 0; i < DIM; i++) s += v[i] * v[i];
    s = Math.sqrt(s) || 1;
    return Float32Array.from(v.slice(0, DIM), (x) => x / s);
}
