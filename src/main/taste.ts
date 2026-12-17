// main/taste.ts
// Taste: what the Model learns from Compare's picks in a selection (a
// "scope": collections and filter, as Compare and Stats send them). Stats
// shows it (the words and tags that rank high and low, and how often it
// guesses a pick); Compare quietly uses its guess of where a never-compared
// file belongs to pick that file's first opponents. A guess is never shown
// and never becomes a score: the Model never answers for the user.
//
// Learned in the Model's learner process (modelLearner.ts, tasteMath.ts),
// one scope at a time; kept in the library's embeddings file, so a guess
// outlasts a restart. Learned again once the scope's picks have changed
// by RELEARN_MIN (or RELEARN_SHARE): when Stats asks, and in the
// background after a stretch of Compare.

import { app, BrowserWindow, utilityProcess, type UtilityProcess } from "electron";
import { setPriority } from "os";
import path from "path";
import { getDb, getTasteWords, type DbFile } from "./db";
import { fromHalf } from "./halfFloat";
import { modelForTaste } from "./model";
import { along, isNoise, tagLeans, type TagLean, type WordLean } from "./tasteMath";
import { TASTE_VOCABULARY } from "./tasteVocabulary";

const DIM = 768;
const RELEARN_MIN = 10;
const RELEARN_SHARE = 0.2;
/** Newest picks used at most: older taste counts for less anyway. */
const MAX_PICKS = 4000;
/** Quiet this long after a Compare pick: learned again (if due). */
const AFTER_COMPARE_MS = 60_000;

/** What Stats shows (the learned direction stays here). */
export interface TasteResult {
    /** Picks it learned from (both files read by the Model). */
    picks: number;
    /** Ranked files it looked at. */
    files: number;
    /** Share of picks it guessed, on picks it wasn't shown; null: too few. */
    accuracy: number | null;
    high?: WordLean[];
    low?: WordLean[];
    own?: WordLean[];
    error?: string;
}

interface Kept {
    /** Picks in the scope when it learned (any, read or not). */
    picksAt: number;
    result: TasteResult;
    w: Float32Array | null;
    a: number;
    b: number;
}

export interface TasteState {
    /** Learning this scope now. */
    running: boolean;
    progress: { done: number; total: number } | null;
    result: TasteResult | null;
    /** Tags that rank high and low here (no Model needed). */
    tags: { high: TagLean[]; low: TagLean[] };
    /** Files there are proof of the words, by id: their content hash. */
    hashes: Record<number, string>;
    /** No Model, or no library. */
    noModel: boolean;
}

const kept = new Map<string, Kept>();
let keptRoot: string | null = null;
let learner: UtilityProcess | null = null;
let running: { scope: string; progress: { done: number; total: number } | null } | null = null;
/** Asked for while another was learning: next. */
let next: (() => void) | null = null;

export const scopeKey = (folderPrefixes: string[] | null, filter: unknown): string =>
    JSON.stringify([folderPrefixes && folderPrefixes.length > 0 ? [...folderPrefixes].sort() : null, filter ?? null]);

const send = (channel: string, payload: unknown) => BrowserWindow.getAllWindows()[0]?.webContents.send(channel, payload);
const sendStatus = () =>
    send("taste:status", running ? { running: true, scope: running.scope, progress: running.progress } : { running: false });

/** This library's saved results, read once per library. */
function load(): ReturnType<typeof modelForTaste> {
    const m = modelForTaste();
    if (!m) return null;
    if (keptRoot === m.root) return m;
    learner?.kill();
    kept.clear();
    keptRoot = m.root;
    try {
        for (const r of m.index.prepare(`SELECT scope, picks, result FROM taste WHERE model = ?`).all(m.model) as {
            scope: string;
            picks: number;
            result: string;
        }[]) {
            const { w, a, b, ...result } = JSON.parse(r.result) as TasteResult & { w?: number[]; a?: number; b?: number };
            kept.set(r.scope, { picksAt: r.picks, result, w: w ? Float32Array.from(w) : null, a: a ?? 0, b: b ?? 0 });
        }
    } catch (err) {
        console.error("Taste: saved results:", err);
    }
    return m;
}

/** The picks between files both in these. */
function picksAmong(files: DbFile[]): [number, number][] {
    const ids = new Set(files.map((f) => f.id));
    const rows = getDb().prepare(`SELECT winner_id AS w, loser_id AS l FROM comparisons ORDER BY id DESC`).all() as {
        w: number;
        l: number;
    }[];
    const out: [number, number][] = [];
    for (const r of rows) if (ids.has(r.w) && ids.has(r.l)) out.push([r.w, r.l]);
    return out;
}

const isDue = (k: Kept | undefined, picks: number): boolean =>
    !k || Math.abs(picks - k.picksAt) >= Math.max(RELEARN_MIN, RELEARN_SHARE * k.picksAt);

/** Learns the scope's taste if it's due (or `force`), in the background. */
export function learnTaste(scope: string, files: DbFile[], force = false): void {
    const m = load();
    if (!m) return;
    if (running) {
        if (force || running.scope !== scope) next = () => learnTaste(scope, files, force);
        return;
    }
    const picks = picksAmong(files);
    if (!force && !isDue(kept.get(scope), picks.length)) return;
    const ranked = files
        .filter((f) => f.comparison_count > 0)
        .map((f) => ({ id: f.id, score: f.elo_score }));
    // The words: built in, tags' names and descriptions, searches, own.
    const pool = getTasteWords();
    const own = pool.filter((w) => w.own).map((w) => w.text);
    const tagWords = (getDb().prepare(`SELECT name, description FROM tags`).all() as {
        name: string;
        description: string | null;
    }[]).flatMap((t) => (t.description ? [t.name, t.description] : [t.name]));
    const byKey = new Map<string, string>();
    for (const text of [...TASTE_VOCABULARY, ...tagWords, ...pool.map((w) => w.text)]) {
        const key = textKey(text);
        if (key && !byKey.has(key)) byKey.set(key, text);
    }
    const vecOf = m.index.prepare(`SELECT vec FROM taste_text WHERE key = ? AND model = ?`);
    const words = [...byKey].map(([key, text]) => {
        const row = vecOf.get(key, m.model) as { vec: Buffer } | undefined;
        return row ? { text, vec: Array.from(new Float32Array(new Uint8Array(row.vec).buffer)) } : { text };
    });
    const ownTexts = own.map((t) => byKey.get(textKey(t)) ?? t);

    running = { scope, progress: null };
    sendStatus();
    const p = utilityProcess.fork(path.join(__dirname, "modelLearner.js"), [], {
        serviceName: "Model taste",
        stdio: "inherit",
    });
    learner = p;
    const root = m.root;
    p.on("spawn", () => {
        if (p.pid) {
            try {
                setPriority(p.pid, 10);
            } catch {
                /* normal priority */
            }
        }
        p.postMessage({
            type: "taste",
            indexPath: m.indexPath,
            model: m.model,
            picks: picks.slice(0, MAX_PICKS),
            ranked,
            words,
            own: ownTexts,
            textModel: m.textModel,
            tokenizer: m.tokenizer,
        });
    });
    const keep = m.index.prepare(`INSERT OR REPLACE INTO taste_text (key, model, vec) VALUES (?, ?, ?)`);
    let answered = false;
    p.on("message", (msg: { type: string; text?: string; vec?: number[]; done?: number; total?: number; result?: unknown }) => {
        if (keptRoot !== root) return;
        if (msg.type === "taste-text" && msg.text && msg.vec) {
            try {
                keep.run(textKey(msg.text), m.model, Buffer.from(Float32Array.from(msg.vec).buffer));
            } catch {
                /* read again next time */
            }
        } else if (msg.type === "taste-progress" && running?.scope === scope) {
            running.progress = { done: msg.done ?? 0, total: msg.total ?? 1 };
            sendStatus();
        } else if (msg.type === "taste-result" && msg.result) {
            answered = true;
            const { w, a, b, ...result } = msg.result as TasteResult & { w?: number[]; a?: number; b?: number };
            kept.set(scope, { picksAt: picks.length, result, w: w ? Float32Array.from(w) : null, a: a ?? 0, b: b ?? 0 });
            try {
                m.index
                    .prepare(`INSERT OR REPLACE INTO taste (scope, model, picks, result) VALUES (?, ?, ?, ?)`)
                    .run(scope, m.model, picks.length, JSON.stringify(msg.result));
            } catch {
                /* kept for the session */
            }
        } else if (msg.type === "end") p.kill();
    });
    p.on("exit", () => {
        if (learner === p) learner = null;
        if (running?.scope === scope) running = null;
        // Stopped without a result (not by a library switch): kept as a
        // failure until the picks change, so it isn't started over and over.
        if (!answered && keptRoot === root) {
            const old = kept.get(scope);
            const result = { picks: 0, files: 0, accuracy: null, error: "The learning stopped early." };
            kept.set(scope, old ? { ...old, picksAt: picks.length } : { picksAt: picks.length, result, w: null, a: 0, b: 0 });
        }
        sendStatus();
        send("taste:learned", scope);
        const then = next;
        next = null;
        then?.();
    });
}

/** The scope's taste for Stats (learning it first if it's due). */
export function getTaste(scope: string, files: DbFile[]): TasteState {
    const m = load();
    const ranked = files.filter((f) => f.comparison_count > 0).sort((x, y) => y.elo_score - x.elo_score);
    const tags = tagsOf(ranked);
    if (!m) return { running: false, progress: null, result: null, tags, hashes: {}, noModel: true };
    learnTaste(scope, files);
    const result = kept.get(scope)?.result ?? null;
    const byId = new Map(files.map((f) => [f.id, f.content_hash]));
    const hashes: Record<number, string> = {};
    for (const w of [...(result?.high ?? []), ...(result?.low ?? []), ...(result?.own ?? [])]) {
        for (const id of w.files) {
            const h = byId.get(id);
            if (h) hashes[id] = h;
        }
    }
    return {
        running: running?.scope === scope,
        progress: running?.scope === scope ? running.progress : null,
        result,
        tags,
        hashes,
        noModel: false,
    };
}

/** Tags of the ranked files (best first) that rank high and low. */
function tagsOf(ranked: DbFile[]): { high: TagLean[]; low: TagLean[] } {
    if (ranked.length < 10) return { high: [], low: [] };
    const ids = new Set(ranked.map((f) => f.id));
    const byTag = new Map<number, number[]>();
    for (const r of getDb().prepare(`SELECT DISTINCT tag_id AS t, file_id AS f FROM file_effective_tags`).all() as {
        t: number;
        f: number;
    }[]) {
        if (!ids.has(r.f)) continue;
        let list = byTag.get(r.t);
        if (!list) byTag.set(r.t, (list = []));
        list.push(r.f);
    }
    return tagLeans(
        ranked.map((f) => f.id),
        byTag,
    );
}

// ── Compare ──

let lastCompare: { scope: string; files: () => DbFile[] } | null = null;
let afterCompare: NodeJS.Timeout | null = null;

/** Compare is ranking this scope (each set asks). */
export function noteCompareScope(scope: string, files: () => DbFile[]): void {
    lastCompare = { scope, files };
}

/** A pick was made: once Compare has been quiet a while, its scope's taste
 *  is learned again if that's due. */
export function tasteAfterPick(): void {
    if (afterCompare) clearTimeout(afterCompare);
    afterCompare = setTimeout(() => {
        afterCompare = null;
        if (lastCompare) learnTaste(lastCompare.scope, lastCompare.files());
    }, AFTER_COMPARE_MS);
    afterCompare.unref?.();
}

/** Where the Model guesses a file would score in this scope, from what it
 *  learned there; null without a usable result. Compare only: never shown,
 *  never kept as a score. */
export function guessScore(scope: string, fileId: number): number | null {
    const m = load();
    const k = kept.get(scope);
    if (!m || !k?.w || k.result.accuracy == null || isNoise(k.result.accuracy, k.result.picks)) return null;
    const rows = m.index
        .prepare(
            `SELECT f.vec FROM frames f JOIN items i ON i.file_id = f.file_id
             WHERE f.file_id = ? AND i.model = ? AND i.error IS NULL`,
        )
        .all(fileId, m.model) as { vec: Buffer }[];
    if (rows.length === 0) return null;
    const v = new Float32Array(DIM);
    for (const r of rows) {
        const f = fromHalf(r.vec, DIM);
        for (let i = 0; i < DIM; i++) v[i] += f[i];
    }
    const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    for (let i = 0; i < DIM; i++) v[i] /= n;
    return k.a + k.b * along(k.w, v);
}

const textKey = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/** Stops learning at quit. (Its IPC is in ipc/taste.ts.) */
export function initTaste(): void {
    app.on("will-quit", () => learner?.kill());
}
