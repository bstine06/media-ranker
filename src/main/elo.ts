import { getDb, folderScopeSql, updateEloScores } from "./db";
import type { DbFile } from "./db";
import { filterSql, type FilterNode } from "./tagFilter";
import { isUnsettled, lastCompared, outsideOf, picksChanged, scorePick, unsureOf } from "./scores";
import { heartQueue, markPlaced } from "./hearts";
import { KNOWN, NO_TIERS, chanceAbove, tierLines, wrongSide, type Tiers } from "./tiers";
import { guessScore, noteCompareScope, scopeKey, tasteAfterPick } from "./taste";

/** What each win of a pick counts for: together, what picking one of `n`
 *  tells (1 bit for one of two, 1.58 for one of three). */
const weightOf = (n: number): number => Math.log2(n) / (n - 1);

/** A pick written down: its files as they are now, in the pick's order,
 *  and the stamped ones it placed (their place in the library, 1 = best). */
export interface PickResult {
    files: DbFile[];
    placed: { id: number; rank: number }[];
}

/**
 * Records a pick: the first file is the best of these (nothing is said
 * between the others). Updates their
 * scores (the others follow with the refit, see scores.ts), and marks the
 * stamped files it placed (and any the refit placed since the last pick).
 */
export function recordPick(order: number[]): PickResult | null {
    const db = getDb();
    const byId = db.prepare("SELECT * FROM files WHERE id = ?");
    const now = (): DbFile[] => order.map((id) => byId.get(id) as DbFile);
    if (order.length < 2 || new Set(order).size !== order.length || !now().every(Boolean)) return null;
    const weight = weightOf(order.length);
    let placed: number[] = [];
    try {
        db.transaction(() => {
            markPlaced();
            for (const loser of order.slice(1)) {
                const s = scorePick(order[0], loser, weight);
                updateEloScores(order[0], loser, s.winner, s.loser, s.outside, weight);
            }
            placed = markPlaced().filter((id) => order.includes(id));
        })();
    } catch (err) {
        picksChanged(); // it wasn't written down after all
        throw err;
    }
    tasteAfterPick();
    const rankOf = db.prepare(
        `SELECT 1 + COUNT(*) AS n FROM files WHERE status = 'active' AND held = 0 AND comparison_count > 0
         AND elo_score > (SELECT elo_score FROM files WHERE id = ?)`,
    );
    return {
        files: now(),
        placed: order.filter((id) => placed.includes(id)).map((id) => ({ id, rank: (rankOf.get(id) as { n: number }).n })),
    };
}

export function getFilteredFiles(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
): DbFile[] {
    const db = getDb();

    const conditions: string[] = [`f.status = 'active' AND f.held = 0`];
    const params: unknown[] = [];

    const inFolders = folderScopeSql(folderPrefixes);
    if (inFolders) {
        conditions.push(inFolders.sql);
        params.push(...inFolders.params);
    }

    const tagFilter = filterSql(filter);
    if (tagFilter) {
        conditions.push(tagFilter.sql);
        params.push(...tagFilter.params);
    }

    const whereClause = `WHERE ${conditions.join(" AND ")}`;

    // Alias the table so tag subqueries can reference it unambiguously
    return db
        .prepare(`SELECT f.* FROM files f ${whereClause}`)
        .all(...params) as DbFile[];
}

// What Compare draws from: its folders and the tag filter.
export interface PoolFilter {
    folderPrefixes: string[] | null;
    filter: FilterNode | null;
}

/** How Compare picks. */
export interface PickOptions {
    /** The Top / Bottom toggles (null: off) and their sizes. */
    tiers: Tiers;
    /** On screen now: not straight back, unless there's nothing else. */
    avoid: number[];
    /** false: the stamp queue is paused (Compare picks as if it were empty). */
    queue?: boolean;
}

/** With a toggle on, this share of sets still starts from the file not
 *  compared for the longest, anywhere: a middle file that deserves the top
 *  has to show up now and then to climb. */
export const WANDER = 0.2;

/** How often a waiting stamped file faces another waiting one. */
const STAMP_MIX = 0.4;
/** How many waiting stamped files take turns at once. */
const STAMP_WINDOW = 6;

/** Top files are worked until this sure (points), past settled (120): order
 *  matters there, and top scores sit close together. (It was 70, about 3
 *  times the picks of settled: the top few were worked for ages.) */
export const TOP_SD = 85;

/** What a set's first file is there for: its own place (plain), which side
 *  of the bottom line it's on, or its order in the top group. */
type Role = { kind: "plain" } | { kind: "bottom"; line: number } | { kind: "top" };

/** Where the lines are and who's still open, for one set. */
interface Focus {
    lines: { top: number | null; bottom: number | null };
    /** Among the pool: whether a file could face one from another collection. */
    among: ReturnType<typeof outsideOf>;
}

function focusOf(pool: DbFile[], tiers: Tiers): Focus | null {
    if (!tiers.top && !tiers.bottom) return null;
    const lines = tierLines(getFilteredFiles(null, null), tiers);
    if (lines.top === null && lines.bottom === null) return null;
    return { lines, among: outsideOf(pool) };
}

/** How much a file needs work, and for which end (0: none). Only unsettled
 *  files (at the top: less sure than TOP_SD): a settled one right on the
 *  bottom line is a borderline file, and either side is fine for it (else
 *  the files at the line would be worked forever).
 *  Bottom: its chance of being on the wrong side of the line (0.5 at most),
 *  once that's KNOWN or more: far from the line, it's known however unsure.
 *  Top: a KNOWN or better chance of being in the top group, half that chance
 *  (so a sure top file still unsettled weighs as much as one right on the
 *  bottom line). */
function doubtOf(f: DbFile, focus: Focus): { doubt: number; role: Role } {
    let best: { doubt: number; role: Role } = { doubt: 0, role: { kind: "plain" } };
    const sd = unsureOf(f);
    const open = isUnsettled(f, focus.among);
    const { top, bottom } = focus.lines;
    if (bottom !== null && open) {
        const d = wrongSide(f.elo_score, sd, bottom);
        if (d >= KNOWN && d > best.doubt) best = { doubt: d, role: { kind: "bottom", line: bottom } };
    }
    if (top !== null && (open || sd > TOP_SD)) {
        const p = chanceAbove(f.elo_score, sd, top);
        if (p >= KNOWN && p / 2 > best.doubt) best = { doubt: p / 2, role: { kind: "top" } };
    }
    return best;
}

/** The role a file plays as a set's first, given the toggles. */
function roleOf(f: DbFile, focus: Focus | null): Role {
    return focus ? doubtOf(f, focus).role : { kind: "plain" };
}

const randomOf = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];

/** The files not compared for the longest first (ties in random order). */
function longestUnseen(files: DbFile[]): DbFile[] {
    return files
        .map((f) => ({ f, last: lastCompared(f.id), tie: Math.random() }))
        .sort((a, b) => a.last - b.last || a.tie - b.tie)
        .map((x) => x.f);
}

const without = (files: DbFile[], ids: Set<number>): DbFile[] => {
    const left = files.filter((f) => !ids.has(f.id));
    return left.length > 0 ? left : files;
};

/** Enough settled files to face the unsettled ones without wearing a few
 *  out; else the surest there are. */
function settledOf(files: DbFile[]): DbFile[] {
    const settled = files.filter((f) => !isUnsettled(f));
    const enough = Math.min(files.length, Math.max(10, Math.ceil(files.length * 0.25)));
    if (settled.length >= enough) return settled;
    return files
        .map((f) => ({ f, sd: unsureOf(f), tie: Math.random() }))
        .sort((a, b) => a.sd - b.sd || a.tie - b.tie)
        .slice(0, enough)
        .map((x) => x.f);
}

const isNew = (f: DbFile): boolean => f.comparison_count === 0;

/** Where a never-compared file is guessed to belong in the pool being
 *  ranked (taste.ts), to pick its first opponents near there; null: no
 *  guess. Set per set asked for. Never shown, never kept as a score. */
let guessOf: (f: DbFile) => number | null = () => null;
function usePool(pool: PoolFilter): void {
    const scope = scopeKey(pool.folderPrefixes, pool.filter);
    noteCompareScope(scope, () => getFilteredFiles(pool.folderPrefixes, pool.filter));
    guessOf = (f) => (isNew(f) ? guessScore(scope, f.id) : null);
}
/** A file that's never been compared faces one that has: two new ones always
 *  give the same result, and say nothing about the rest. The first few picks
 *  (nothing to face yet) are new against new. */
const STARTERS = 20;
function comparedOf(files: DbFile[]): DbFile[] {
    const compared = files.filter((f) => !isNew(f));
    return compared.length >= Math.min(STARTERS, Math.max(2, Math.ceil(files.length / 4))) ? compared : files;
}

// Picks an opponent for `file` from `others` (which must not contain it):
// not seen lately, and usually with a similar score. `beside`: the files
// it'd be shown with.
function pickOpponent(
    file: DbFile,
    others: DbFile[],
    avoid: number[],
    beside: DbFile[] = [file],
    settle = false,
): DbFile {
    let from = without(others, new Set(avoid));
    if (beside.some(isNew)) from = comparedOf(from);
    if (settle) {
        if (isUnsettled(file, from)) {
            // Files from other collections say where it belongs.
            const outside = from.filter((f) => file.folder_id == null || f.folder_id !== file.folder_id);
            from = settledOf(outside.length > 0 ? outside : from);
        } else {
            const among = outsideOf([file]);
            const open = from.filter((f) => isUnsettled(f, among));
            if (open.length > 0) from = open;
        }
    }
    const unseen = longestUnseen(from);
    const pool = unseen.slice(0, Math.max(2, Math.ceil(unseen.length * 0.67)));
    if (Math.random() < 0.1) return randomOf(pool);
    // (A new file's score says nothing yet: a wide range, so the few files
    // it can face early on take turns. With the Model's guess of where it
    // belongs, around there, a little narrower: the guess is a guess.)
    const guess = guessOf(file);
    const at = guess ?? file.elo_score;
    const reach = isNew(file) ? (guess != null ? 0.3 : 0.5) : 0.2;
    const near = new Set(
        [...pool]
            .sort((a, b) => Math.abs(a.elo_score - at) - Math.abs(b.elo_score - at))
            .slice(0, Math.max(2, Math.floor(pool.length * reach))),
    );
    const list = pool.filter((f) => near.has(f)); // still longest unseen first
    return randomOf(list.slice(0, Math.max(1, Math.ceil(list.length / 4))));
}

// An opponent for a file whose side of the bottom line is open: a settled
// file (from another collection, if it can) whose score sits near the line.
// Beating or losing to it says most about which side the file is on.
function lineOpponent(file: DbFile, others: DbFile[], avoid: number[], beside: DbFile[], line: number): DbFile {
    let from = without(others, new Set(avoid));
    if (beside.some(isNew)) from = comparedOf(from);
    const outside = from.filter((f) => file.folder_id == null || f.folder_id !== file.folder_id);
    from = settledOf(outside.length > 0 ? outside : from);
    const near = [...from]
        .map((f) => ({ f, d: Math.abs(f.elo_score - line), tie: Math.random() }))
        .sort((a, b) => a.d - b.d || a.tie - b.tie)
        .slice(0, Math.max(2, Math.ceil(from.length * 0.2)))
        .map((x) => x.f);
    const unseen = longestUnseen(near);
    return randomOf(unseen.slice(0, Math.max(1, Math.ceil(unseen.length / 4))));
}

/** An opponent for the set's first file, by what it's there for. */
function opponentFor(role: Role, file: DbFile, others: DbFile[], avoid: number[], beside: DbFile[]): DbFile {
    if (role.kind === "bottom") return lineOpponent(file, others, avoid, beside, role.line);
    return pickOpponent(file, others, avoid, beside, role.kind === "top");
}

/** The first file of a new set with a toggle on: the ones needing the most
 *  work, taking turns (longest unseen first among them). null: nothing
 *  left open at either end. */
function focusAnchor(anchors: DbFile[], focus: Focus): { file: DbFile; role: Role } | null {
    const open = anchors
        .map((f) => ({ f, ...doubtOf(f, focus) }))
        .filter((x) => x.doubt > 0)
        .sort((a, b) => b.doubt - a.doubt);
    if (open.length === 0) return null;
    const most = open.slice(0, Math.max(1, Math.ceil(open.length / 4)));
    const unseen = longestUnseen(most.map((x) => x.f));
    const file = randomOf(unseen.slice(0, Math.max(1, Math.ceil(unseen.length / 4))));
    return { file, role: most.find((x) => x.f.id === file.id)!.role };
}

/**
 * The next files to compare (`size` of them, or as many as there are): the
 * one not compared for the longest, give or take, and opponents for it, in
 * any order. `pin`: this file instead, whatever the filters say. `include`:
 * these too, if they're among them (they were taken off the screen before
 * they were picked).
 */
export function getSet(
    pool: PoolFilter,
    size: number,
    options: PickOptions,
    include: number[] = [],
    pin: number | null = null,
): DbFile[] | null {
    const files = getFilteredFiles(pool.folderPrefixes, pool.filter);
    usePool(pool);
    const pinned =
        pin === null
            ? undefined
            : (getDb().prepare(`SELECT * FROM files WHERE id = ? AND status = 'active' AND held = 0`).get(pin) as DbFile | undefined);
    const held = include.filter((id) => id !== pinned?.id).map((id) => files.find((f) => f.id === id));
    const set = [pinned, ...held].filter((f): f is DbFile => !!f).slice(0, size);
    const focus = focusOf(files, options.tiers ?? NO_TIERS);
    let role: Role = set.length > 0 ? roleOf(set[0], focus) : { kind: "plain" };
    // Stamped files waiting to be placed go first, whatever the toggles say
    // (unless the queue is paused). Each mostly faces a settled file near
    // its score, from another collection if it can: that's what places it.
    // Now and then it faces another waiting one (both unsure: says less).
    if (set.length === 0 && files.length >= 2 && options.queue !== false) {
        const inPool = new Set(files.map((f) => f.id));
        const queued = heartQueue(pool.folderPrefixes, pool.filter).filter((q) => inPool.has(q.file.id));
        const avoid = new Set(options.avoid);
        const free = queued.filter((q) => !avoid.has(q.file.id));
        if (free.length > 0) {
            // A few at a time, first in the queue first, taking turns: they
            // settle one after another (steady progress), not all at the end.
            const top = free.slice(0, STAMP_WINDOW).map((q) => q.file);
            set.push(longestUnseen(top)[0]);
            const ids = new Set(queued.map((q) => q.file.id));
            while (set.length < size) {
                const others = files.filter((f) => !set.some((s) => s.id === f.id));
                if (others.length === 0) break;
                // Only from a few: one or two would make the same pair
                // over and over, which says little.
                const waiting = others.filter((f) => ids.has(f.id));
                const placed = others.filter((f) => !ids.has(f.id));
                const each = waiting.length >= 3 && (placed.length === 0 || Math.random() < STAMP_MIX);
                set.push(pickOpponent(set[0], each ? waiting : placed, options.avoid, set, !each));
            }
        }
    }
    if (set.length === 0) {
        if (files.length < 2) return null;
        const anchors = without(files, new Set(options.avoid));
        const chosen = focus && Math.random() >= WANDER ? focusAnchor(anchors, focus) : null;
        if (chosen) {
            set.push(chosen.file);
            role = chosen.role;
        } else {
            const unseen = longestUnseen(anchors);
            set.push(randomOf(unseen.slice(0, Math.max(1, Math.floor(unseen.length * 0.05)))));
            role = { kind: "plain" };
        }
    }
    fill(set, files, size, role, options.avoid);
    if (set.length < 2) return null;
    return set
        .map((f) => ({ f, order: Math.random() }))
        .sort((a, b) => a.order - b.order)
        .map((x) => x.f);
}

/** Adds opponents for the set's first file until it has `size`. */
function fill(set: DbFile[], files: DbFile[], size: number, role: Role, avoid: number[]): void {
    while (set.length < size) {
        const others = files.filter((f) => !set.some((s) => s.id === f.id));
        if (others.length === 0) return;
        set.push(opponentFor(role, set[0], others, avoid, set));
    }
}

/**
 * The files on screen after the filters change, or with a place to fill
 * (null): each that still fits stays where it is, and the others' places get
 * new ones. `fixed` ones stay whatever the filters say (the first of them, a
 * pinned one, is who the new ones are matched to).
 */
export function refitSet(
    ids: (number | null)[],
    pool: PoolFilter,
    fixed: number[],
    tiers: Tiers = NO_TIERS,
): DbFile[] | null {
    const byId = getDb().prepare(`SELECT * FROM files WHERE id = ? AND status = 'active' AND held = 0`);
    const files = getFilteredFiles(pool.folderPrefixes, pool.filter);
    usePool(pool);
    const places = ids.map((id) => {
        const f = id === null ? undefined : (byId.get(id) as DbFile | undefined);
        return f && (fixed.includes(f.id) || files.some((p) => p.id === f.id)) ? f : null;
    });
    const kept = places.filter((f): f is DbFile => f !== null);
    if (kept.length === ids.length) return kept;
    const given = ids.filter((id): id is number => id !== null);
    if (kept.length === 0) return getSet(pool, ids.length, { tiers, avoid: given });
    const set = [...kept].sort((a, b) => Number(b.id === fixed[0]) - Number(a.id === fixed[0]));
    const n = set.length;
    const role = roleOf(set[0], focusOf(files, tiers));
    // Not ones that were just taken away, if it can.
    fill(set, files.filter((f) => !given.includes(f.id)), ids.length, role, []);
    fill(set, files, ids.length, role, []);
    if (set.length < 2) return null;
    const added = set.slice(n);
    return places.map((f) => f ?? added.shift() ?? null).filter((f): f is DbFile => f !== null);
}
