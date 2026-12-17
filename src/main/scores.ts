// main/scores.ts
// Scores from every pick together (a Bradley–Terry fit), instead of nudging
// two scores per pick: the scores under which the picks made are the
// likeliest. Beating a file that later turns out great counts for more, and
// the order picks were made in doesn't matter, except that taste changes: a
// pick counts half once its files have had HALF_LIFE newer ones (never by
// the calendar).
//
// `files.elo_score` holds the result (1000 = average, 400 points = 10 to 1),
// `files.score_sd` how unsure it is. A pick updates its own two files at
// once; everything is refitted shortly after, in slices, so nothing waits.
// The refit is outside the undo history: undoing a pick takes the pick away
// and refits.

import type Database from "better-sqlite3";
import { getDb, isOutsidePick, type DbFile } from "./db";

const HALF_LIFE = 20;
const C = Math.log(10) / 400;
/** Spread of scores expected before any pick. */
const PRIOR_SD = 300;
const PRIOR = 1 / (PRIOR_SD * PRIOR_SD);
/** What one close pick tells (as 1 / points²). */
const CLOSE_PICK = (C * C) / 4;
/** Less sure than this (points): unsettled. About 8 close picks settle it. */
const UNSETTLED_SD = 120;
/** And it takes about 5 picks against other collections (a file's nth
 *  newest pick counts ½^(n / HALF_LIFE)): a set that has only faced itself
 *  says nothing about where it belongs in the library. */
const OUTSIDE_PICKS = 4.5;

const sdSettled = (f: DbFile): boolean => f.score_sd != null && f.score_sd <= UNSETTLED_SD;
/** Among `others`: with none from other collections, it can't face any, so
 *  only how sure the score is counts. */
export function isUnsettled(f: DbFile, others?: DbFile[] | Outside): boolean {
    if (f.settled) return false;
    if (!others) return true;
    const outside = Array.isArray(others) ? outsideOf(others) : others;
    return outside(f) ? true : !sdSettled(f);
}
/** Whether these include a file from another collection than the one asked
 *  about (for a file in none, any). */
export type Outside = (f: DbFile) => boolean;
export function outsideOf(files: DbFile[]): Outside {
    const folders = new Set(files.map((f) => f.folder_id ?? null));
    return (f) => f.folder_id == null || folders.size > 1 || (folders.size === 1 && !folders.has(f.folder_id));
}
export const unsureOf = (f: DbFile): number => f.score_sd ?? PRIOR_SD;

// ── The picks ───────────────────────────────────────────────────────────────

interface History {
    db: Database.Database;
    winners: number[];
    losers: number[];
    /** Between files of different collections, when it was made (1 / 0). */
    outside: number[];
    /** What it counts for (1; less when it's part of an ordered three). */
    counts: number[];
    /** When each file was last in a pick (a counter, not a date). */
    last: Map<number, number>;
}
let history: History | null = null;
/** Bumped when the picks change other than by adding one. */
let epoch = 0;

function picks(): History {
    const db = getDb();
    if (history?.db === db) return history;
    // Picks with files since removed from the library stay as evidence.
    const rows = db
        .prepare(
            `SELECT id, winner_id AS w, loser_id AS l, outside AS o, weight AS c FROM comparisons
             UNION SELECT id, winner_id, loser_id, outside, weight FROM kept_comparisons
             ORDER BY 1`,
        )
        .all() as { w: number; l: number; o: number; c: number }[];
    const h: History = { db, winners: [], losers: [], outside: [], counts: [], last: new Map() };
    for (const r of rows) add(h, r.w, r.l, r.o, r.c);
    history = h;
    return h;
}

function add(h: History, w: number, l: number, outside: number, count: number): void {
    h.counts.push(count);
    h.outside.push(outside);
    h.winners.push(w);
    h.losers.push(l);
    h.last.set(w, h.winners.length);
    h.last.set(l, h.winners.length);
}

/** When the file was last compared (higher: more recently; 0: never). */
export const lastCompared = (fileId: number): number => picks().last.get(fileId) ?? 0;

/** The picks changed otherwise (an undo, files removed, another library):
 *  read again and refitted. */
export function picksChanged(): void {
    history = null;
    epoch++;
    scheduleRefit(0);
}

// ── The fit ─────────────────────────────────────────────────────────────────

interface FileRow {
    id: number;
    elo_score: number;
    score_sd: number | null;
    settled: number;
    folder_id: number | null;
    status: string;
    comparison_count: number;
    old_elo: number | null;
    old_count: number | null;
    base_missing: number;
}

interface Model {
    ids: number[];
    index: Map<number, number>;
    x: Float64Array;
    /** Per pick: the two files, and how much it counts. */
    w: Int32Array;
    l: Int32Array;
    weight: Float64Array;
    outside: number[];
    counts: number[];
    /** Per file: the score picks missing from the history left it at, and
     *  what that's worth (fading with newer picks, like a pick). */
    base: Float64Array;
    baseInfo: Float64Array;
}

const FILE_COLS = "id, elo_score, score_sd, settled, folder_id, status, comparison_count, old_elo, old_count, base_missing";

function buildModel(h: History, files: FileRow[]): Model {
    const ids = files.map((f) => f.id);
    const index = new Map(ids.map((id, i) => [id, i]));
    const n = h.winners.length;
    const at = (id: number): number => {
        let i = index.get(id);
        if (i === undefined) {
            i = ids.length;
            ids.push(id);
            index.set(id, i);
        }
        return i;
    };
    const w = new Int32Array(n);
    const l = new Int32Array(n);
    for (let k = 0; k < n; k++) {
        w[k] = at(h.winners[k]);
        l[k] = at(h.losers[k]);
    }
    const size = ids.length;
    const newer = new Float64Array(size);
    const weight = new Float64Array(n);
    for (let k = n - 1; k >= 0; k--) {
        weight[k] = h.counts[k] * Math.pow(0.5, (newer[w[k]] + newer[l[k]]) / 2 / HALF_LIFE);
        newer[w[k]] += h.counts[k];
        newer[l[k]] += h.counts[k];
    }
    const x = new Float64Array(size);
    const base = new Float64Array(size);
    const baseInfo = new Float64Array(size);
    files.forEach((f, i) => {
        x[i] = f.elo_score - 1000;
        if (f.base_missing > 0 && f.old_elo != null) {
            const since = Math.max(0, f.comparison_count - (f.old_count ?? 0));
            base[i] = f.old_elo - 1000;
            baseInfo[i] = CLOSE_PICK * Math.min(f.base_missing, 29) * Math.pow(0.5, since / HALF_LIFE);
        }
    });
    return { ids, index, x, w, l, weight, outside: h.outside.slice(), counts: h.counts.slice(), base, baseInfo };
}

const clampStep = (d: number): number => Math.max(-150, Math.min(150, d));

/** Fits the model, pausing now and then. `keepGoing` false: given up. */
async function fit(m: Model, keepGoing: () => boolean): Promise<boolean> {
    const size = m.ids.length;
    const g = new Float64Array(size);
    const h = new Float64Array(size);
    let since = performance.now();
    for (let round = 0; round < 400; round++) {
        for (let i = 0; i < size; i++) {
            g[i] = -m.x[i] * PRIOR - (m.x[i] - m.base[i]) * m.baseInfo[i];
            h[i] = PRIOR + m.baseInfo[i];
        }
        for (let k = 0; k < m.w.length; k++) {
            const a = m.w[k];
            const b = m.l[k];
            const p = 1 / (1 + Math.exp(-C * (m.x[a] - m.x[b])));
            const d = m.weight[k] * C * (1 - p);
            const q = m.weight[k] * C * C * p * (1 - p);
            g[a] += d;
            g[b] -= d;
            h[a] += q;
            h[b] += q;
        }
        let biggest = 0;
        for (let i = 0; i < size; i++) {
            const d = clampStep((0.7 * g[i]) / h[i]);
            m.x[i] += d;
            biggest = Math.max(biggest, Math.abs(d));
        }
        if (biggest < 0.05) break;
        if (performance.now() - since > 8) {
            await new Promise((r) => setImmediate(r));
            if (!keepGoing()) return false;
            since = performance.now();
        }
    }
    return true;
}

/** How unsure each score is: from how much its picks tell, and doubled when
 *  its latest ones say otherwise than the score does (taste may have
 *  changed). Settled: sure enough, and picked enough against other
 *  collections (unless there are none). */
function assess(
    m: Model,
    files: FileRow[],
    perFolder: Map<number | null, number>,
): { sd: Float64Array; settled: Uint8Array } {
    let total = 0;
    for (const n of perFolder.values()) total += n;
    const size = m.ids.length;
    const info = new Float64Array(size);
    for (let i = 0; i < size; i++) info[i] = PRIOR + m.baseInfo[i];
    const own = new Float64Array(size);
    const outside = new Float64Array(size);
    const recent = new Int32Array(size);
    const off = new Float64Array(size);
    const spread = new Float64Array(size);
    for (let k = m.w.length - 1; k >= 0; k--) {
        const a = m.w[k];
        const b = m.l[k];
        const p = 1 / (1 + Math.exp(-C * (m.x[a] - m.x[b])));
        const v = p * (1 - p);
        info[a] += m.weight[k] * C * C * v;
        info[b] += m.weight[k] * C * C * v;
        if (m.outside[k]) {
            outside[a] += m.counts[k] * Math.pow(0.5, own[a] / HALF_LIFE);
            outside[b] += m.counts[k] * Math.pow(0.5, own[b] / HALF_LIFE);
        }
        own[a] += m.counts[k];
        own[b] += m.counts[k];
        if (recent[a] < 10) {
            recent[a]++;
            off[a] += 1 - p;
            spread[a] += v;
        }
        if (recent[b] < 10) {
            recent[b]++;
            off[b] -= 1 - p;
            spread[b] += v;
        }
    }
    const sd = new Float64Array(size);
    const settled = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
        const surprised = recent[i] >= 5 && Math.abs(off[i]) > 2 * Math.sqrt(spread[i]);
        sd[i] = Math.sqrt(1 / info[i]) * (surprised ? 2 : 1);
        const f = files[i];
        if (!f || sd[i] > UNSETTLED_SD) continue;
        const canFace = f.folder_id === null || total > (perFolder.get(f.folder_id) ?? 0);
        if (!canFace || outside[i] >= OUTSIDE_PICKS) settled[i] = 1;
    }
    return { sd, settled };
}

/** How many files each collection has (null: none). */
function countFolders(db: Database.Database): Map<number | null, number> {
    const rows = db
        .prepare(`SELECT folder_id, COUNT(*) AS n FROM files WHERE status = 'active' AND held = 0 GROUP BY folder_id`)
        .all() as { folder_id: number | null; n: number }[];
    return new Map(rows.map((r) => [r.folder_id, r.n]));
}

// ── Refitting ───────────────────────────────────────────────────────────────

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let again = false;
/** Files picked since the running refit began (their scores are newer). */
let touched = new Set<number>();
let onRefit: () => void = () => {};

/** Called when a refit changed scores. */
export function onScoresRefitted(fn: () => void): void {
    onRefit = fn;
}

export function scheduleRefit(delayMs = 150): void {
    if (running) {
        again = true;
        return;
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        timer = null;
        void refitScores().catch((err) => console.error("Couldn't work out the scores:", err));
    }, delayMs);
}

export async function refitScores(): Promise<void> {
    if (running) {
        again = true;
        return;
    }
    running = true;
    touched = new Set();
    try {
        const h = picks();
        const started = epoch;
        const files = h.db.prepare(`SELECT ${FILE_COLS} FROM files`).all() as FileRow[];
        const m = buildModel(h, files);
        const ok = await fit(m, () => h.db.open && epoch === started && getDb() === h.db);
        if (!ok || !h.db.open) return;
        const { sd, settled } = assess(m, files, countFolders(h.db));
        const set = h.db.prepare(`UPDATE files SET elo_score = ?, score_sd = ?, settled = ? WHERE id = ?`);
        let changed = false;
        h.db.transaction(() => {
            files.forEach((f, i) => {
                if (touched.has(f.id)) return;
                const score = 1000 + m.x[i];
                const known = h.last.has(f.id) || m.baseInfo[i] > 0;
                const nextSd = known ? sd[i] : null;
                const nextSettled = known ? settled[i] : 0;
                if (
                    nextSettled === f.settled &&
                    Math.abs(score - f.elo_score) < 0.05 &&
                    (nextSd === null) === (f.score_sd === null) &&
                    Math.abs((nextSd ?? 0) - (f.score_sd ?? 0)) < 0.05
                )
                    return;
                set.run(known ? score : 1000, nextSd, nextSettled, f.id);
                changed = true;
            });
        })();
        if (changed) onRefit();
    } finally {
        running = false;
        if (again) {
            again = false;
            scheduleRefit(0);
        }
    }
}

/** A pick just written down: its two files' scores at once, from all their
 *  picks with everything else as it is (the refit follows). */
export interface PickScore {
    score: number;
    sd: number;
    settled: number;
}
export function scorePick(winnerId: number, loserId: number, count = 1): { winner: PickScore; loser: PickScore; outside: boolean } {
    const h = picks();
    const outsidePick = isOutsidePick(winnerId, loserId);
    add(h, winnerId, loserId, outsidePick ? 1 : 0, count);
    const ids = new Set([winnerId, loserId]);
    for (let k = 0; k < h.winners.length; k++) {
        if (h.winners[k] === winnerId || h.winners[k] === loserId) ids.add(h.losers[k]);
        if (h.losers[k] === winnerId || h.losers[k] === loserId) ids.add(h.winners[k]);
    }
    const files = h.db
        .prepare(`SELECT ${FILE_COLS} FROM files WHERE id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify([...ids])) as FileRow[];
    // Only these files' picks, weighed as in the full fit.
    const total = new Map<number, number>();
    const part: History = { db: h.db, winners: [], losers: [], outside: [], counts: [], last: new Map() };
    const weights: number[] = [];
    for (let k = h.winners.length - 1; k >= 0; k--) {
        const w = h.winners[k];
        const l = h.losers[k];
        const nw = total.get(w) ?? 0;
        const nl = total.get(l) ?? 0;
        total.set(w, nw + h.counts[k]);
        total.set(l, nl + h.counts[k]);
        if (w === winnerId || w === loserId || l === winnerId || l === loserId) {
            part.winners.push(w);
            part.losers.push(l);
            part.outside.push(h.outside[k]);
            part.counts.push(h.counts[k]);
            weights.push(h.counts[k] * Math.pow(0.5, (nw + nl) / 2 / HALF_LIFE));
        }
    }
    // (Collected newest first; in order, as everywhere.)
    part.winners.reverse();
    part.losers.reverse();
    part.outside.reverse();
    part.counts.reverse();
    weights.reverse();
    const m = buildModel(part, files);
    m.weight.set(weights);
    const two = [m.index.get(winnerId)!, m.index.get(loserId)!];
    for (let round = 0; round < 60; round++) {
        let biggest = 0;
        for (const i of two) {
            let g = -m.x[i] * PRIOR - (m.x[i] - m.base[i]) * m.baseInfo[i];
            let hess = PRIOR + m.baseInfo[i];
            for (let k = 0; k < m.w.length; k++) {
                if (m.w[k] !== i && m.l[k] !== i) continue;
                const p = 1 / (1 + Math.exp(-C * (m.x[m.w[k]] - m.x[m.l[k]])));
                g += (m.w[k] === i ? 1 : -1) * m.weight[k] * C * (1 - p);
                hess += m.weight[k] * C * C * p * (1 - p);
            }
            const d = clampStep(g / hess);
            m.x[i] += d;
            biggest = Math.max(biggest, Math.abs(d));
        }
        if (biggest < 0.1) break;
    }
    for (const id of [winnerId, loserId]) touched.add(id);
    scheduleRefit();
    const { sd, settled } = assess(m, files, countFolders(h.db));
    const of = (i: number): PickScore => ({ score: 1000 + m.x[i], sd: sd[i], settled: settled[i] });
    return { winner: of(two[0]), loser: of(two[1]), outside: outsidePick };
}

// ── How far the ranking has to go (the Stats view) ──────────────────────────

/** A file this many close picks from settled, or fewer, is "close". */
const CLOSE_LEFT = 3;
/** A gap between picks longer than this is a break, not picking time. */
const BREAK_MS = 2 * 60_000;
/** The pace is from the latest this many picks. */
const PACE_PICKS = 600;
/** And by size (2 or 3) from further back, as one size may be rare lately. */
const SIZE_PICKS = 4000;
/** When the app opened: the session pace counts picks since then, in the
 *  comparisons table's own format (UTC, "YYYY-MM-DD HH:MM:SS"). */
const SESSION_START = new Date().toISOString().slice(0, 19).replace("T", " ");

export interface SettleRow {
    files: number;
    /** Close picks still needed, all its files together. */
    picksLeft: number;
}
export interface SettleStats {
    unseen: SettleRow;
    rough: SettleRow;
    close: SettleRow;
    settled: SettleRow;
    total: number;
    /** Recent pace in Compare (null: too few picks to tell). `filePicks`:
     *  close picks' worth going to files not settled yet, per minute;
     *  `presses`: picks made per minute (a three is one). */
    pace: Pace | null;
    /** The same, from picks of 2 files only, and of 3. */
    bySize: { 2: Pace | null; 3: Pace | null };
    /** The same two, from picks since the app opened only. */
    session: Pace | null;
    sessionBySize: { 2: Pace | null; 3: Pace | null };
}
export interface Pace {
    filePicks: number;
    presses: number;
    minutes: number;
}

/** Where a file is on the way to settled. */
export type SettleClass = "unseen" | "rough" | "close" | "settled";

/** Each library file's place on the way to settled: how many close picks
 *  it still needs (0 when settled), by how unsure its score is or by the
 *  picks against other collections it still needs, whichever is more. */
export function settleClasses(): {
    files: Pick<DbFile, "id" | "score_sd" | "settled" | "folder_id" | "comparison_count">[];
    classes: Map<number, { cls: SettleClass; left: number }>;
} {
    const db = getDb();
    const h = picks();
    const files = db
        .prepare(`SELECT id, score_sd, settled, folder_id, comparison_count FROM files WHERE status = 'active' AND held = 0`)
        .all() as Pick<DbFile, "id" | "score_sd" | "settled" | "folder_id" | "comparison_count">[];
    const perFolder = countFolders(db);
    // Picks against other collections, each fading by the file's newer picks.
    const own = new Map<number, number>();
    const outside = new Map<number, number>();
    for (let k = h.winners.length - 1; k >= 0; k--) {
        for (const id of [h.winners[k], h.losers[k]]) {
            const n = own.get(id) ?? 0;
            if (h.outside[k]) outside.set(id, (outside.get(id) ?? 0) + h.counts[k] * Math.pow(0.5, n / HALF_LIFE));
            own.set(id, n + h.counts[k]);
        }
    }
    const classes = new Map<number, { cls: SettleClass; left: number }>();
    const target = 1 / (UNSETTLED_SD * UNSETTLED_SD);
    for (const f of files) {
        if (f.settled) {
            classes.set(f.id, { cls: "settled", left: 0 });
            continue;
        }
        const sd = f.score_sd ?? PRIOR_SD;
        const bySd = Math.max(0, (target - 1 / (sd * sd)) / CLOSE_PICK);
        const canFace = f.folder_id == null || files.length > (perFolder.get(f.folder_id) ?? 0);
        const byOutside = canFace ? Math.max(0, OUTSIDE_PICKS - (outside.get(f.id) ?? 0)) : 0;
        // Not settled yet, so at least one more.
        const left = Math.max(1, bySd, byOutside);
        const cls = f.comparison_count === 0 && !own.has(f.id) ? "unseen" : left <= CLOSE_LEFT ? "close" : "rough";
        classes.set(f.id, { cls, left });
    }
    return { files, classes };
}

/** How far the library has to go to settled, and the pace (Stats). */
export function getSettleStats(): SettleStats {
    const db = getDb();
    const { files, classes } = settleClasses();
    const row = (): SettleRow => ({ files: 0, picksLeft: 0 });
    const out = { unseen: row(), rough: row(), close: row(), settled: row() };
    for (const { cls, left } of classes.values()) {
        out[cls].files++;
        out[cls].picksLeft += left;
    }
    const unsettled = new Set(files.filter((f) => !f.settled).map((f) => f.id));
    return {
        ...out,
        total: files.length,
        pace: pace(db, unsettled, { limit: PACE_PICKS }),
        bySize: { 2: pace(db, unsettled, { limit: SIZE_PICKS }, 2), 3: pace(db, unsettled, { limit: SIZE_PICKS }, 3) },
        session: pace(db, unsettled, { since: SESSION_START }),
        sessionBySize: {
            2: pace(db, unsettled, { since: SESSION_START }, 2),
            3: pace(db, unsettled, { since: SESSION_START }, 3),
        },
    };
}

/** How many files a pick was among, from what each of its rows counts
 *  for (a pair 1, a three log2(3) / 2). */
const sizeOf = (count: number): 2 | 3 => (count > 0.99 ? 2 : 3);

/** From picks' times: breaks left out. `limit`: the latest this many;
 *  `since`: those made since then. `size`: only picks of that many files
 *  (the time before each pick goes to that pick). */
function pace(
    db: Database.Database,
    unsettled: Set<number>,
    from: { limit: number } | { since: string },
    size?: 2 | 3,
): SettleStats["pace"] {
    const cols = `SELECT winner_id AS w, loser_id AS l, weight AS c, timestamp AS t FROM comparisons`;
    const rows = (
        "limit" in from
            ? db.prepare(`${cols} ORDER BY id DESC LIMIT ?`).all(from.limit).reverse()
            : db.prepare(`${cols} WHERE timestamp >= ? ORDER BY id`).all(from.since)
    ) as { w: number; l: number; c: number; t: string }[];
    let ms = 0;
    let filePicks = 0;
    let presses = 0;
    let n = 0;
    let prev: { w: number; t: number } | null = null;
    for (const r of rows) {
        const t = Date.parse(r.t.replace(" ", "T") + "Z");
        if (Number.isNaN(t)) continue;
        const counted = !size || sizeOf(r.c) === size;
        if (counted) {
            n++;
            // Only what goes to files not settled yet moves the ranking along.
            filePicks += r.c * ((unsettled.has(r.w) ? 1 : 0) + (unsettled.has(r.l) ? 1 : 0));
            // A three is written as two picks by the same winner at once.
            if (!prev || prev.w !== r.w || t - prev.t > 1000) presses++;
            if (prev) {
                const gap = t - prev.t;
                // The time of a break isn't counted.
                ms += gap > BREAK_MS ? 0 : Math.max(0, gap);
            }
        }
        prev = { w: r.w, t };
    }
    const minutes = ms / 60_000;
    if (n < 20 || minutes < 1) return null;
    return { filePicks: filePicks / minutes, presses: presses / minutes, minutes };
}

// ── Collections by rank (the Stats view) ────────────────────────────────────

export interface CollectionRank {
    /** Null: files in no collection. */
    id: number | null;
    name: string;
    /** Its folder path (for its pill); null for Unsorted. */
    path: string | null;
    files: number;
    /** Compared at least once (the rest have no place yet). */
    ranked: number;
    settled: number;
    /** Of its ranked files, the share in the library's top 10%. */
    topShare: number | null;
    averageScore: number | null;
    /** Of its ranked files (best = 1, among the library's ranked files). */
    medianRank: number | null;
}

export function getCollectionRanks(): { ranked: number; collections: CollectionRank[] } {
    const db = getDb();
    const files = db
        .prepare(`SELECT folder_id, elo_score, settled, comparison_count FROM files WHERE status = 'active' AND held = 0`)
        .all() as { folder_id: number | null; elo_score: number; settled: number; comparison_count: number }[];
    const folders = db.prepare(`SELECT id, name, path FROM folders`).all() as { id: number; name: string; path: string }[];
    const names = new Map(folders.map((f) => [f.id, f.name]));
    const paths = new Map(folders.map((f) => [f.id, f.path]));
    // Places among the ranked files, best first (ties share the better place).
    const scores = files.filter((f) => f.comparison_count > 0).map((f) => f.elo_score).sort((a, b) => b - a);
    const rankOf = (score: number): number => {
        let lo = 0;
        let hi = scores.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (scores[mid] > score) lo = mid + 1;
            else hi = mid;
        }
        return lo + 1;
    };
    const topCount = Math.max(1, Math.ceil(scores.length * 0.1));
    const groups = new Map<number | null, typeof files>();
    for (const f of files) {
        const key = f.folder_id ?? null;
        const g = groups.get(key);
        if (g) g.push(f);
        else groups.set(key, [f]);
    }
    const collections = [...groups].map(([id, g]): CollectionRank => {
        const ranks = g.filter((f) => f.comparison_count > 0).map((f) => rankOf(f.elo_score)).sort((a, b) => a - b);
        const scored = g.filter((f) => f.comparison_count > 0);
        const mid = ranks.length / 2;
        return {
            id,
            name: id === null ? "Unsorted" : names.get(id) ?? "Collection",
            path: id === null ? null : paths.get(id) ?? null,
            files: g.length,
            ranked: ranks.length,
            settled: g.filter((f) => f.settled).length,
            topShare: ranks.length ? ranks.filter((r) => r <= topCount).length / ranks.length : null,
            averageScore: scored.length ? scored.reduce((a, f) => a + f.elo_score, 0) / scored.length : null,
            medianRank: ranks.length
                ? ranks.length % 2
                    ? ranks[Math.floor(mid)]
                    : (ranks[mid - 1] + ranks[mid]) / 2
                : null,
        };
    });
    return { ranked: scores.length, collections };
}
