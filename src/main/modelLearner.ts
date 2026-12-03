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
// A tag's description is a head start: its embedding from the text encoder
// is where the learning starts, and the learning is pulled back toward it,
// strongly with few answers and less as answers come in. With no yes or no
// no at all, the description alone orders the files.
//
// In:  { type: "learn", indexPath, model, tags: [{ id, yes, no, moments,
//        description?, textVec? }], textModel, tokenizer }
// Out: { type: "text", text, vec } per description it had to read (for main
//      to keep), { type: "checking", id } and { type: "tag", result } per
//      tag, then { type: "end" }
// In:  { type: "rank", indexPath, model, yes, no, moments, candidates,
//        description?, textVec?, textModel?, tokenizer? }
// Out: { type: "ranked", order, moments, textVec?, error? }: candidates least
//      sure first (read ones; the rest after, as given), each read video's
//      best moment in seconds. With a description and no answers on one
//      side: best matches for the words first (textVec: its embedding, for
//      main to keep).

import Database from "better-sqlite3";
import * as ort from "onnxruntime-node";
import { loadTokenizer } from "./siglipTokenizer";
import { spawn } from "child_process";
import { ffmpegBin } from "./imageConvert";
import { filters, photoPixels, type Shown } from "./modelFrames";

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
    /** An older result, being checked again (main/model.ts). */
    updating?: boolean;
    /** Answers changed since this result (not enough to check again yet). */
    newSince?: number;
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
    tags: {
        id: number;
        yes: number[];
        no: number[];
        moments?: Record<number, number>;
        description?: string;
        textVec?: number[];
    }[];
    textModel?: string;
    tokenizer?: string;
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
/** How hard a description pulls: divided by the answers on the scarcer
 *  side, so about even with the answers at 6 yes and 6 no, and fading. */
const PRIOR = 1.5;

const port = process.parentPort;
port.on("message", (e: { data: LearnMsg | RankMsg | SimilarMsg | DupMsg | SearchMsg }) => {
    if (e.data.type === "search") void search(e.data);
    else if (e.data.type === "learn") void learnAll(e.data);
    else if (e.data.type === "rank") rank(e.data);
    else if (e.data.type === "similar") similar(e.data);
    else if (e.data.type === "duplicates") void duplicates(e.data);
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

async function learnAll(msg: LearnMsg): Promise<void> {
    let ix: ReturnType<typeof openIndex>;
    try {
        ix = openIndex(msg.indexPath, msg.model);
    } catch {
        port.postMessage({ type: "end" });
        return;
    }
    // Descriptions main hasn't kept yet: read with one load of the encoder.
    const texts = new Map<string, Float32Array>();
    const missing = [...new Set(msg.tags.filter((t) => t.description && !t.textVec).map((t) => t.description!))];
    if (missing.length > 0 && msg.textModel && msg.tokenizer) {
        try {
            const vecs = await embedTexts(missing, msg.textModel, msg.tokenizer);
            missing.forEach((text, i) => {
                texts.set(text, vecs[i]);
                port.postMessage({ type: "text", text, vec: Array.from(vecs[i]) });
            });
        } catch {
            /* learns those tags without their descriptions */
        }
    }
    for (const t of msg.tags) {
        port.postMessage({ type: "checking", id: t.id });
        const yes = t.yes.filter((id) => ix.ok.has(id)).map((id) => ({ ...ix.bagOf(id), moment: t.moments?.[id] }));
        const no = t.no.filter((id) => ix.ok.has(id)).map((id) => spread(ix.bagOf(id).frames, NO_FRAMES));
        const prior = t.textVec ? Float32Array.from(t.textVec) : t.description ? texts.get(t.description) : undefined;
        port.postMessage({ type: "tag", result: judge(t.id, yes, no, prior) });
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
    let text: Float32Array | undefined;
    if (msg.description) {
        try {
            text = msg.textVec
                ? Float32Array.from(msg.textVec)
                : (await embedTexts([msg.description], msg.textModel, msg.tokenizer))[0];
        } catch (err) {
            ix.db.close();
            port.postMessage({ type: "ranked", order: msg.candidates, moments: {}, error: `Description: ${String(err)}` });
            return;
        }
    }
    // No answers on one side yet: by the words alone, best matches first.
    if (text && (yes.length === 0 || no.length === 0)) {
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
                const s = dot(text!, f);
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
    const m = learn(yes, no, text);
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
    port.postMessage({
        type: "ranked",
        order: [...scored.map((x) => x.id), ...unread],
        moments,
        textVec: text && !msg.textVec ? Array.from(text) : undefined,
    });
}

/** Learns the tag on most answers, guesses the rest, five times over. */
function judge(id: number, yes: Bag[], no: Float32Array[][], prior?: Float32Array): TagSkill {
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
        const m = learn(trainYes, trainNo, prior);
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
 *  have one); no files theirs too. With a description (`prior`, its
 *  text embedding), learning is pulled toward it, less as answers grow. */
function learn(yes: Bag[], no: Float32Array[][], prior?: Float32Array): Learned {
    const negs = no.flat();
    // A first guess at the direction: yes frames on average (a moment's
    // frames, where there is one), minus no frames; plus the description.
    const w = new Float32Array(DIM);
    for (const bag of yes) {
        const fs = near(bag) ?? bag.frames;
        for (const f of fs) for (let i = 0; i < DIM; i++) w[i] += f[i] / fs.length / yes.length;
    }
    for (const f of negs) for (let i = 0; i < DIM; i++) w[i] -= f[i] / negs.length;
    if (prior) {
        const n = Math.sqrt(dot(w, w)) || 1;
        for (let i = 0; i < DIM; i++) w[i] = w[i] / n + prior[i];
    }
    const pull = prior ? priorPull(prior, yes, negs, Math.min(yes.length, no.length)) : undefined;
    let m: Learned = { w, b: 0 };
    const top = (fs: Float32Array[]) => {
        let best = fs[0];
        let s = -Infinity;
        for (const f of fs) {
            const d = dot(m.w, f);
            if (d > s) {
                s = d;
                best = f;
            }
        }
        return best;
    };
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
        // Each no file lends its most tag-like frame (the close call that
        // teaches something), as yes files do: a file counts as a yes by its
        // best frame, so a no file must keep even its best frame below the
        // line. (All 30 frames each made checking ~30x slower for little.)
        m = logistic(picks, no.map(top), pull);
    }
    return m;
}

interface Pull {
    /** Where the weights are pulled to, in logistic()'s inner scale. */
    to: Float32Array;
    strength: number;
}

/** The description as a starting point for logistic(): its direction,
 *  sized so its scores on these frames spread about as much as a learned
 *  tag's do (text and image embeddings match only faintly in raw terms). */
function priorPull(prior: Float32Array, yes: Bag[], negs: Float32Array[], scarce: number): Pull {
    const scores = [...yes.flatMap((b) => b.frames), ...negs].map((f) => dot(prior, f));
    const mean = scores.reduce((a, x) => a + x, 0) / scores.length;
    const sd = Math.sqrt(scores.reduce((a, x) => a + (x - mean) ** 2, 0) / scores.length) || 1;
    const S = Math.sqrt(DIM);
    const size = 2 / sd / S;
    return { to: Float32Array.from(prior, (x) => x * size), strength: PRIOR / Math.max(1, scarce) };
}

/** A yes's frames at its moment, or null (no moment, or none near it). */
function near(bag: Bag): Float32Array[] | null {
    if (bag.moment == null) return null;
    const at = bag.frames.filter((_, k) => Math.abs(bag.times[k] - bag.moment!) <= MOMENT_S);
    return at.length > 0 ? at : null;
}

/** Logistic regression, the two sides weighted equally; with a pull, held
 *  toward a starting point (a description) instead of toward zero. */
function logistic(pos: Float32Array[], neg: Float32Array[], pull?: Pull): Learned {
    // Embeddings are length 1, so each number is small: scaled up to learn.
    const S = Math.sqrt(DIM);
    const w = pull ? Float32Array.from(pull.to) : new Float32Array(DIM);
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
        if (pull) for (let i = 0; i < DIM; i++) w[i] -= lr * (g[i] + l2 * w[i] + pull.strength * (w[i] - pull.to[i]));
        else for (let i = 0; i < DIM; i++) w[i] -= lr * (g[i] + l2 * w[i]);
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

/** The text encoder, kept by a search process between searches. */
let encoder: { key: string; tok: ReturnType<typeof loadTokenizer>; session: ort.InferenceSession } | null = null;

/** Descriptions' embeddings from the text encoder (loaded once for all),
 *  as SigLIP 2 was trained to read them (lower case, in a sentence).
 *  `keep`: hold the encoder for the next call (a search process). */
async function embedTexts(
    texts: string[],
    textModel?: string,
    tokenizer?: string,
    keep = false,
): Promise<Float32Array[]> {
    if (!textModel || !tokenizer) throw new Error("No text encoder");
    const key = `${textModel}|${tokenizer}`;
    let tok: ReturnType<typeof loadTokenizer>;
    let session: ort.InferenceSession;
    if (encoder?.key === key) ({ tok, session } = encoder);
    else {
        tok = loadTokenizer(tokenizer);
        session = await ort.InferenceSession.create(textModel, { executionProviders: ["cpu"] });
        if (keep) encoder = { key, tok, session };
    }
    const out: Float32Array[] = [];
    for (const text of texts) {
        const ids = tok.encode(`this is a photo of ${text.toLowerCase()}.`);
        const r = await session.run({
            input_ids: new ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
        });
        const v = r.pooler_output.data as Float32Array;
        let s = 0;
        for (let i = 0; i < DIM; i++) s += v[i] * v[i];
        s = Math.sqrt(s) || 1;
        out.push(Float32Array.from(v.slice(0, DIM), (x) => x / s));
    }
    return out;
}

// ── Find similar ──
// In:  { type: "similar", indexPath, model, fileId, candidates (null: every
//        file it has read) }
// Out: { type: "ranked", order, moments, error? }: the file itself first,
//      then most alike first (files not read yet after, as given); for a
//      video, the moment most like the file.

interface SimilarMsg {
    type: "similar";
    indexPath: string;
    model: string;
    fileId: number;
    candidates: number[] | null;
}
/** Frames compared per file (spread through it). */
const LIKE_FRAMES = 16;

function similar(msg: SimilarMsg): void {
    let ix: ReturnType<typeof openIndex>;
    try {
        ix = openIndex(msg.indexPath, msg.model);
    } catch (err) {
        port.postMessage({ type: "ranked", order: msg.candidates ?? [], moments: {}, error: String(err) });
        return;
    }
    const all = msg.candidates ?? [...ix.ok];
    if (!ix.ok.has(msg.fileId)) {
        ix.db.close();
        port.postMessage({ type: "ranked", order: all, moments: {}, error: "The Model hasn't read this file yet" });
        return;
    }
    const q = spread(ix.bagOf(msg.fileId).frames, LIKE_FRAMES);
    const scored: { id: number; s: number }[] = [];
    const unread: number[] = [];
    const moments: Record<number, number> = {};
    for (const id of all) {
        if (id === msg.fileId) continue;
        if (!ix.ok.has(id)) {
            unread.push(id);
            continue;
        }
        const bag = ix.bagOf(id);
        const picks = spreadIndex(bag.frames.length, LIKE_FRAMES);
        // How much of each is in the other, both ways.
        const toQ = new Float32Array(q.length).fill(-1);
        let fromC = 0;
        let bestFrame = -1;
        let bestS = -Infinity;
        for (const k of picks) {
            let m = -1;
            q.forEach((v, j) => {
                const d = dot(v, bag.frames[k]);
                if (d > m) m = d;
                if (d > toQ[j]) toQ[j] = d;
            });
            fromC += m;
            if (m > bestS) {
                bestS = m;
                bestFrame = k;
            }
        }
        let toSum = 0;
        for (const d of toQ) toSum += d;
        scored.push({ id, s: (fromC / picks.length + toSum / q.length) / 2 });
        if (bestFrame >= 0) moments[id] = bag.times[bestFrame];
    }
    ix.db.close();
    scored.sort((a, b) => b.s - a.s);
    const self = all.includes(msg.fileId) ? [msg.fileId] : [];
    port.postMessage({ type: "ranked", order: [...self, ...scored.map((x) => x.id), ...unread], moments });
}

function spreadIndex(n: number, k: number): number[] {
    if (n <= k) return Array.from({ length: n }, (_, i) => i);
    return Array.from({ length: k }, (_, i) => Math.floor(((i + 0.5) * n) / k));
}

// ── Duplicates ──
// Near-copies: the same photo resized, re-saved or a little cropped; the
// same video re-encoded, resized or trimmed. The embeddings find the pairs
// worth a look; videos are then checked frame by frame on the pixels
// (a clip filmed at the same spot looks alike to the Model, but isn't a copy).
// In:  { type: "duplicates", indexPath, model, files: [{ id, kind, abs,
//        rotation, crop }] }
// Out: { type: "dup-progress", done, total }…
//      { type: "dup-done", groups: number[][], lengths: { id: seconds } }

interface DupFile extends Shown {
    id: number;
    kind: "photo" | "gif" | "video";
}
interface DupMsg {
    type: "duplicates";
    indexPath: string;
    model: string;
    files: DupFile[];
    /** Pairs set aside ("a:b", a < b): never joined. */
    ignored: string[];
}
/** Embeddings this alike (averaged over the file) are worth a closer look. */
const DUP_LOOK = 0.9;
/** Photos this alike are near-copies without more checks. */
const DUP_PHOTO = 0.94;
/** Pixel fingerprints this close (of 64 bits) are the same picture. */
const DUP_BITS = 10;
/** A video is a copy when this share of the shorter one's frames are in
 *  the longer one. */
const DUP_SHARE = 0.6;

async function duplicates(msg: DupMsg): Promise<void> {
    let ix: ReturnType<typeof openIndex>;
    try {
        ix = openIndex(msg.indexPath, msg.model);
    } catch (err) {
        port.postMessage({ type: "dup-done", groups: [], lengths: {}, error: String(err) });
        return;
    }
    const files = msg.files.filter((f) => ix.ok.has(f.id));
    const byId = new Map(files.map((f) => [f.id, f]));
    // Each file's average embedding.
    const means = new Map<number, Float32Array>();
    for (const f of files) {
        const m = new Float32Array(DIM);
        const frames = ix.bagOf(f.id).frames;
        for (const v of frames) for (let i = 0; i < DIM; i++) m[i] += v[i];
        let s = 0;
        for (let i = 0; i < DIM; i++) s += m[i] * m[i];
        s = Math.sqrt(s) || 1;
        for (let i = 0; i < DIM; i++) m[i] /= s;
        means.set(f.id, m);
    }
    ix.db.close();

    // Pairs worth a look: random-hyperplane buckets (alike files share one
    // in at least one table), then the real comparison.
    const TABLES = 24;
    const BITS = 10;
    let seed = 12345;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
    const planes = Array.from({ length: TABLES * BITS }, () => Float32Array.from({ length: DIM }, rand));
    const motion = (f: DupFile) => f.kind !== "photo";
    const seen = new Set<string>();
    const pairs: [number, number, number][] = [];
    for (let t = 0; t < TABLES; t++) {
        const buckets = new Map<string, number[]>();
        for (const f of files) {
            const m = means.get(f.id)!;
            let key = motion(f) ? "m" : "p";
            for (let b = 0; b < BITS; b++) key += dot(m, planes[t * BITS + b]) > 0 ? "1" : "0";
            const list = buckets.get(key);
            if (list) list.push(f.id);
            else buckets.set(key, [f.id]);
        }
        for (const list of buckets.values()) {
            if (list.length < 2 || list.length > 400) continue;
            for (let i = 0; i < list.length; i++)
                for (let j = i + 1; j < list.length; j++) {
                    const a = Math.min(list[i], list[j]);
                    const b = Math.max(list[i], list[j]);
                    const k = `${a}:${b}`;
                    if (seen.has(k)) continue;
                    seen.add(k);
                    const s = dot(means.get(a)!, means.get(b)!);
                    if (s >= DUP_LOOK) pairs.push([a, b, s]);
                }
        }
    }

    // The closer look.
    const hashes = new Map<number, bigint[]>();
    const hashOf = async (f: DupFile): Promise<bigint[]> => {
        let h = hashes.get(f.id);
        if (!h) {
            h = await fingerprints(f).catch(() => []);
            hashes.set(f.id, h);
        }
        return h;
    };
    const parent = new Map<number, number>();
    const find = (x: number): number => {
        while (parent.has(x) && parent.get(x) !== x) x = parent.get(x)!;
        return x;
    };
    const members = new Set<number>();
    const join = (a: number, b: number) => {
        members.add(a);
        members.add(b);
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent.set(ra, rb);
    };
    let done = 0;
    const ignored = new Set(msg.ignored);
    const toCheck = pairs.filter(([a, b]) => !ignored.has(`${a}:${b}`));
    for (const [a, b, s] of toCheck) {
        port.postMessage({ type: "dup-progress", done: done++, total: toCheck.length });
        const fa = byId.get(a)!;
        const fb = byId.get(b)!;
        let same = false;
        if (!motion(fa)) {
            same = s >= DUP_PHOTO || closeBits((await hashOf(fa))[0], (await hashOf(fb))[0]);
        } else {
            const ha = await hashOf(fa);
            const hb = await hashOf(fb);
            const [short, long] = ha.length <= hb.length ? [ha, hb] : [hb, ha];
            if (short.length > 0) {
                const hits = short.filter((h) => long.some((g) => closeBits(h, g))).length;
                same = hits / short.length >= DUP_SHARE;
            }
        }
        if (same) join(a, b);
    }
    const groups = new Map<number, number[]>();
    for (const id of members) {
        const r = find(id);
        const g = groups.get(r);
        if (g) g.push(id);
        else groups.set(r, [id]);
    }
    const lengths: Record<number, number> = {};
    for (const [id, h] of hashes) if (motion(byId.get(id)!) && h.length) lengths[id] = h.length / FP_FPS;
    port.postMessage({
        type: "dup-done",
        groups: [...groups.values()].filter((g) => g.length > 1).sort((x, y) => y.length - x.length),
        lengths,
    });
}

const closeBits = (a: bigint | undefined, b: bigint | undefined): boolean => {
    if (a === undefined || b === undefined) return false;
    let x = a ^ b;
    let n = 0;
    while (x) {
        x &= x - 1n;
        if (++n > DUP_BITS) return false;
    }
    return true;
};

/** Frames per second fingerprinted from a video. */
const FP_FPS = 4;

/** 64-bit difference hashes of a photo, or of a video's frames (FP_FPS a
 *  second), each from a 9 × 8 grey picture of it as shown. */
async function fingerprints(f: DupFile): Promise<bigint[]> {
    const grey = (rgb: Buffer, o: number, x: number, y: number) =>
        rgb[o + (y * 9 + x) * 3] * 0.299 + rgb[o + (y * 9 + x) * 3 + 1] * 0.587 + rgb[o + (y * 9 + x) * 3 + 2] * 0.114;
    const hash = (rgb: Buffer, o: number): bigint => {
        let h = 0n;
        for (let y = 0; y < 8; y++)
            for (let x = 0; x < 8; x++) h = (h << 1n) | (grey(rgb, o, x, y) > grey(rgb, o, x + 1, y) ? 1n : 0n);
        return h;
    };
    if (f.kind === "photo") return [hash(await photoPixels(f, 9, 8, `dup-${f.id}`), 0)];
    const raw = await new Promise<Buffer>((resolve, reject) => {
        const child = spawn(ffmpegBin(), [
            "-v", "error", "-nostdin", "-i", f.abs,
            "-vf", [...filters(f), `fps=${FP_FPS}`, "scale=9:8:flags=area"].join(","),
            "-an", "-sn", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
        ]);
        const chunks: Buffer[] = [];
        child.stdout.on("data", (d: Buffer) => chunks.push(d));
        child.on("error", reject);
        child.on("close", () => resolve(Buffer.concat(chunks)));
    });
    const out: bigint[] = [];
    for (let o = 0; o + 216 <= raw.length; o += 216) out.push(hash(raw, o));
    return out;
}

// ── Search (a process kept open: embeddings and the text encoder stay
// loaded between searches and marks) ──
// In:  { type: "search", id, indexPath, model, text, textVec?, textModel,
//        tokenizer, yes, no, candidates }
// Out: { type: "searched", id, order, moments, sure, textVec?, error? }:
//      read candidates best first (files marked "not this" left out), each
//      video's best-matching moment; `sure`: how many at the top stand
//      clearly apart from the rest (likely matches; the rest are guesses).
//
// The score: how well the words match (best frame), plus how much a file
// looks like the "more like this" files, minus how much it looks like the
// "not this" ones (each closest one, by its frame that best matched the
// words). Each part is put on the same scale (z-scores over the files
// searched) before they're added, as text and pictures match on very
// different scales.

interface SearchMsg {
    type: "search";
    id: number;
    indexPath: string;
    model: string;
    text: string;
    textVec?: number[];
    textModel?: string;
    tokenizer?: string;
    yes: number[];
    no: number[];
    candidates: number[];
}

/** How much a mark counts, against the words (1). */
const MARK_WEIGHT = 0.75;
/** Likely matches: this far above the bulk of the files searched (in
 *  robust standard deviations: median and MAD). */
const SURE_Z = 3;

let searchIx: { key: string; ix: ReturnType<typeof openIndex> } | null = null;

async function search(msg: SearchMsg): Promise<void> {
    const fail = (error: string) =>
        port.postMessage({ type: "searched", id: msg.id, order: msg.candidates, moments: {}, sure: 0, error });
    try {
        const key = `${msg.indexPath}|${msg.model}`;
        if (searchIx?.key !== key) {
            searchIx?.ix.db.close();
            searchIx = { key, ix: openIndex(msg.indexPath, msg.model) };
        }
        const ix = searchIx.ix;
        // Files read since it opened count too.
        const ok = new Set(
            (ix.db.prepare(`SELECT file_id FROM items WHERE model = ? AND error IS NULL AND frames > 0`).all(msg.model) as {
                file_id: number;
            }[]).map((r) => r.file_id),
        );
        const text = msg.textVec
            ? Float32Array.from(msg.textVec)
            : (await embedTexts([msg.text], msg.textModel, msg.tokenizer, true))[0];
        const bestFrame = (id: number) => {
            const bag = ix.bagOf(id);
            let top = -Infinity;
            let at = bag.frames[0];
            for (const f of bag.frames) {
                const d = dot(text, f);
                if (d > top) {
                    top = d;
                    at = f;
                }
            }
            return at;
        };
        const yesReps = msg.yes.filter((id) => ok.has(id)).map(bestFrame);
        const noReps = msg.no.filter((id) => ok.has(id)).map(bestFrame);
        const hidden = new Set(msg.no);
        const rows: { id: number; t: number; y: number; n: number; at: number }[] = [];
        for (const id of msg.candidates) {
            if (!ok.has(id) || hidden.has(id)) continue;
            const bag = ix.bagOf(id);
            let t = -Infinity;
            let at = 0;
            let y = -Infinity;
            let n = -Infinity;
            bag.frames.forEach((f, k) => {
                const d = dot(text, f);
                if (d > t) {
                    t = d;
                    at = bag.times[k];
                }
                for (const r of yesReps) y = Math.max(y, dot(r, f));
                for (const r of noReps) n = Math.max(n, dot(r, f));
            });
            rows.push({ id, t, y, n, at });
        }
        const z = (vals: number[]) => {
            const mean = vals.reduce((a, x) => a + x, 0) / (vals.length || 1);
            const sd = Math.sqrt(vals.reduce((a, x) => a + (x - mean) ** 2, 0) / (vals.length || 1)) || 1;
            return vals.map((x) => (x - mean) / sd);
        };
        const zt = z(rows.map((r) => r.t));
        const zy = yesReps.length ? z(rows.map((r) => r.y)) : null;
        const zn = noReps.length ? z(rows.map((r) => r.n)) : null;
        const scored = rows.map((r, i) => ({
            id: r.id,
            at: r.at,
            s: zt[i] + (zy ? MARK_WEIGHT * zy[i] : 0) - (zn ? MARK_WEIGHT * zn[i] : 0),
        }));
        scored.sort((a, b) => b.s - a.s);
        // Likely matches: well clear of the bulk (median, MAD).
        let sure = 0;
        if (scored.length >= 8) {
            const sorted = scored.map((x) => x.s).sort((a, b) => a - b);
            const med = sorted[Math.floor(sorted.length / 2)];
            const dev = sorted.map((x) => Math.abs(x - med)).sort((a, b) => a - b);
            const mad = 1.4826 * dev[Math.floor(dev.length / 2)] || 1;
            while (sure < scored.length && (scored[sure].s - med) / mad >= SURE_Z) sure++;
        }
        const unread = msg.candidates.filter((id) => !ok.has(id) && !hidden.has(id));
        const moments: Record<number, number> = {};
        for (const x of scored) moments[x.id] = x.at;
        port.postMessage({
            type: "searched",
            id: msg.id,
            order: [...scored.map((x) => x.id), ...unread],
            moments,
            sure,
            textVec: msg.textVec ? undefined : Array.from(text),
        });
    } catch (err) {
        fail(String(err));
    }
}
