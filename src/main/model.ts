// main/model.ts
// The Model view's work: downloading SigLIP 2 (an opt-in, one download of
// both halves) and indexing the open library in the background, a
// embedding per image and per sampled video frame (the reading itself is
// in main/modelWorker.ts, its own process).
//
// Embeddings live in the library folder, in their own file
// (_model_index.db), not the main index: they're large and rebuildable, and
// the main index's backups shouldn't carry them. Only embeddings and frame
// times are kept, never the frames.
//
// Polite by default: one file at a time, at low priority, and it pauses
// while Sweep is open. On battery it carries on, but the view and the sidebar
// say it drains the battery. "Go faster" reads several files at once at
// normal priority.

import { app, BrowserWindow, ipcMain, powerMonitor, utilityProcess, type UtilityProcess } from "electron";
import Database from "better-sqlite3";
import { createHash } from "crypto";
import { createWriteStream, existsSync, readFileSync, statSync, writeFileSync } from "fs";
import { mkdir, rename, rm, unlink } from "fs/promises";
import { setPriority } from "os";
import path from "path";
import { Readable } from "stream";
import {
    clearSearchHistory,
    getSearchHistory,
    recordSearch,
    removeSearchHistory,
    getDb,
    getDuplicateIgnores,
    getSearchNoes,
    getTagAnswers,
    getTagMoments,
    setSearchNo,
    tagDescription,
} from "./db";
import type { TagSkill } from "./modelLearner";
import type { Doubt, Suggestion } from "./doubtMath";
import { dupDbPath, modelDbPath } from "./libraryDir";
export type { TagSkill } from "./modelLearner";

// ── The model files (pinned: a fixed revision, checked after download) ──

const MODEL_ID = "siglip2-base-patch16-224";
const REVISION = "ba1f3b0843f24bc5417d38e19c37b287d719b2f4";
const BASE = `https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX/resolve/${REVISION}`;
const FILES = [
    {
        name: "vision_model.onnx",
        url: `${BASE}/onnx/vision_model.onnx`,
        size: 371807752,
        sha256: "c0573e3f4140c3a7c4e9cc5912bd6b26a033b46a6a8e8af26cbea262b163bcad",
    },
    {
        name: "text_model.onnx",
        url: `${BASE}/onnx/text_model.onnx`,
        size: 1129469657,
        sha256: "baf12d941beabafafb14f7b4adb38dc15be18681b964a84410ec53d9d65e6293",
    },
    {
        name: "tokenizer.json",
        url: `${BASE}/tokenizer.json`,
        size: 34363039,
        sha256: "cb9140fae3ac5122c972d37adf83e1248471a38147ad76f8215c8872c6fd8322",
    },
];
const TOTAL_BYTES = FILES.reduce((s, f) => s + f.size, 0);



const modelsDir = () => path.join(app.getPath("userData"), "models");
const modelDir = () => path.join(modelsDir(), MODEL_ID);
const installedMark = () => path.join(modelDir(), "installed.json");
const textStorePath = () => path.join(modelDir(), "description_embeddings.json");
const settingsPath = () => path.join(modelsDir(), "settings.json");

export interface ModelStatus {
    installed: boolean;
    sizeBytes: number;
    /** While downloading: bytes so far, of all three files. */
    download: { received: number; total: number } | null;
    downloadError: string | null;
    /** A library is open (counts are for it). */
    library: boolean;
    total: number;
    done: number;
    failed: number;
    pending: number;
    /** Up to 50 files that couldn't be read. */
    failedFiles: { name: string; error: string }[];
    running: boolean;
    /** Why it isn't running while there's work (null: it is, or none left). */
    pausedBy: "user" | "sweep" | "error" | null;
    /** The Mac is on battery (reading carries on; the UI warns). */
    onBattery: boolean;
    paused: boolean;
    fast: boolean;
    secondsLeft: number | null;
    error: string | null;
    /** This library's embeddings couldn't be opened or read (Start over
     *  rebuilds them). */
    indexError: string | null;
}

// ── Settings (app-wide, not per library) ──

let settings = { paused: false, fast: false };
function loadModelSettings(): void {
    try {
        settings = { ...settings, ...JSON.parse(readFileSync(settingsPath(), "utf-8")) };
    } catch {
        /* defaults */
    }
}
async function saveModelSettings(): Promise<void> {
    await mkdir(modelsDir(), { recursive: true });
    writeFileSync(settingsPath(), JSON.stringify(settings));
}

const isInstalled = (): boolean => {
    try {
        const m = JSON.parse(readFileSync(installedMark(), "utf-8"));
        return m.revision === REVISION && FILES.every((f) => existsSync(path.join(modelDir(), f.name)));
    } catch {
        return false;
    }
};

// ── State ──

let root: string | null = null;
let index: Database.Database | null = null;
let installed = false;
let download: { received: number; abort: AbortController } | null = null;
let downloadError: string | null = null;
let sweepOpen = false;
let onBattery = false;
let workerError: string | null = null;
/** This library's embeddings file couldn't be opened or read. */
let indexError: string | null = null;

let worker: UtilityProcess | null = null;
let workerReady = false;
let workerFast = false;
/** Files sent to the worker: id → the edits key it was sent with. */
const inFlight = new Map<number, { key: string; name: string }>();
let queue: Job[] = [];
let queueStale = true;
/** Wall-clock seconds between finished files, smoothed (for time left). */
let perFile: number | null = null;
let lastDoneAt = 0;

interface Job {
    id: number;
    rel: string;
    name: string;
    kind: "photo" | "gif" | "video";
    rotation: number;
    crop: string | null;
    key: string;
}

const keyOf = (f: { content_hash: string; rotation: number; crop: string | null }) =>
    `${f.content_hash}|${f.rotation}|${f.crop ?? ""}`;

// ── The library's embeddings file ──

function openIndex(r: string): void {
    closeIndex();
    try {
        const db = new Database(modelDbPath(r));
        db.pragma("journal_mode = WAL");
        db.exec(`
            CREATE TABLE IF NOT EXISTS items (
                file_id INTEGER PRIMARY KEY,
                key     TEXT    NOT NULL,
                model   TEXT    NOT NULL,
                frames  INTEGER NOT NULL,
                error   TEXT
            );
            CREATE TABLE IF NOT EXISTS frames (
                file_id INTEGER NOT NULL,
                t       REAL    NOT NULL,
                vec     BLOB    NOT NULL
            );
            CREATE INDEX IF NOT EXISTS frames_file ON frames(file_id);
            CREATE TABLE IF NOT EXISTS skills (
                tag_id      INTEGER PRIMARY KEY,
                model       TEXT    NOT NULL,
                key         TEXT    NOT NULL,
                description TEXT,
                yes         INTEGER NOT NULL,
                no          INTEGER NOT NULL,
                result      TEXT    NOT NULL
            );
            -- Taste (taste.ts): what it learned from the picks in a
            -- selection (scope), and the words' embeddings.
            CREATE TABLE IF NOT EXISTS taste (
                scope  TEXT    NOT NULL,
                model  TEXT    NOT NULL,
                picks  INTEGER NOT NULL,
                result TEXT    NOT NULL,
                PRIMARY KEY (scope, model)
            );
            CREATE TABLE IF NOT EXISTS taste_text (
                key   TEXT NOT NULL,
                model TEXT NOT NULL,
                vec   BLOB NOT NULL,
                PRIMARY KEY (key, model)
            );
        `);
        index = db;
    } catch (err) {
        console.error("Model index:", err);
        indexError = String((err as Error)?.message ?? err);
        index = null;
    }
}

function closeIndex(): void {
    try {
        index?.close();
    } catch {
        /* already closed */
    }
    index = null;
}

/** Embeddings of files no longer in the library. Only at a library's
 *  opening: before that, undo could still bring a deleted file back. */
function dropOrphans(): void {
    if (!index) return;
    const ids = new Set((getDb().prepare(`SELECT id FROM files`).all() as { id: number }[]).map((r) => r.id));
    const gone = (index.prepare(`SELECT file_id FROM items`).all() as { file_id: number }[])
        .map((r) => r.file_id)
        .filter((id) => !ids.has(id));
    if (gone.length === 0) return;
    const del = index.transaction((list: number[]) => {
        for (const id of list) {
            index!.prepare(`DELETE FROM frames WHERE file_id = ?`).run(id);
            index!.prepare(`DELETE FROM items WHERE file_id = ?`).run(id);
        }
    });
    del(gone);
}

/** The library's counts, and the files still to read (oldest first). */
function scan(): { total: number; done: number; failed: number; jobs: Job[] } {
    const files = getDb()
        .prepare(
            `SELECT id, path, filename, media_type, content_hash, rotation, crop FROM files WHERE status = 'active' AND held = 0 ORDER BY id`,
        )
        .all() as {
        id: number;
        path: string;
        filename: string;
        media_type: "photo" | "gif" | "video";
        content_hash: string;
        rotation: number;
        crop: string | null;
    }[];
    const have = new Map<number, { key: string; error: string | null }>();
    if (index) {
        for (const r of index.prepare(`SELECT file_id, key, error FROM items WHERE model = ?`).all(MODEL_ID) as {
            file_id: number;
            key: string;
            error: string | null;
        }[]) {
            have.set(r.file_id, { key: r.key, error: r.error });
        }
    }
    let done = 0;
    let failed = 0;
    const jobs: Job[] = [];
    for (const f of files) {
        const key = keyOf(f);
        const h = have.get(f.id);
        if (h && h.key === key) {
            if (h.error) failed++;
            else done++;
        } else {
            jobs.push({
                id: f.id,
                rel: f.path,
                name: f.filename,
                kind: f.media_type,
                rotation: f.rotation ?? 0,
                crop: f.crop,
                key,
            });
        }
    }
    return { total: files.length, done, failed, jobs };
}

// ── Status ──

let counts = { total: 0, done: 0, failed: 0 };

function pausedBy(): ModelStatus["pausedBy"] {
    if (settings.paused) return "user";
    if (workerError) return "error";
    if (sweepOpen) return "sweep";
    return null;
}
const canRun = () => installed && !!root && !!index && pausedBy() === null;

export function getModelStatus(): ModelStatus {
    const pending = queue.length + inFlight.size;
    const failedFiles = index
        ? ((index
              .prepare(`SELECT file_id, error FROM items WHERE model = ? AND error IS NOT NULL LIMIT 50`)
              .all(MODEL_ID) as { file_id: number; error: string }[]).map((r) => {
              const f = getDb().prepare(`SELECT filename FROM files WHERE id = ?`).get(r.file_id) as
                  | { filename: string }
                  | undefined;
              return { name: f?.filename ?? `File ${r.file_id}`, error: r.error };
          }))
        : [];
    const running = canRun() && pending > 0;
    return {
        installed,
        sizeBytes: TOTAL_BYTES,
        download: download ? { received: download.received, total: TOTAL_BYTES } : null,
        downloadError,
        library: !!root,
        ...counts,
        pending,
        failedFiles,
        running,
        pausedBy: pending > 0 ? pausedBy() : null,
        paused: settings.paused,
        onBattery,
        fast: settings.fast,
        secondsLeft: running && perFile ? Math.round(perFile * pending) : null,
        error: workerError,
        indexError,
    };
}

let sendTimer: NodeJS.Timeout | null = null;
function sendStatus(now = false): void {
    const go = () => {
        sendTimer = null;
        BrowserWindow.getAllWindows()[0]?.webContents.send("model:status", getModelStatus());
    };
    if (now) {
        if (sendTimer) clearTimeout(sendTimer);
        go();
    } else if (!sendTimer) {
        sendTimer = setTimeout(go, 400);
    }
}

// ── The worker ──

function startWorker(): void {
    stopWorker();
    workerReady = false;
    workerFast = settings.fast;
    const w = utilityProcess.fork(path.join(__dirname, "modelWorker.js"), [], {
        serviceName: "Model indexer",
        stdio: "inherit",
    });
    worker = w;
    w.on("spawn", () => {
        // Low priority unless going faster (can't be raised again later, so
        // a switch starts a fresh worker).
        if (!workerFast && w.pid) {
            try {
                setPriority(w.pid, 15);
            } catch {
                /* not allowed: runs at normal priority */
            }
        }
        w.postMessage({
            type: "init",
            modelPath: path.join(modelDir(), "vision_model.onnx"),
            threads: workerFast ? 0 : 2,
        });
    });
    w.on("message", (msg: { type: string; id?: number; error?: string; times?: number[]; vecs?: Uint16Array }) => {
        if (worker !== w) return;
        if (msg.type === "ready") {
            workerReady = true;
            pump();
        } else if (msg.type === "init-failed") {
            workerError = `The model couldn't be loaded: ${msg.error}`;
            console.error(workerError);
            stopWorker();
            sendStatus(true);
        } else if (msg.type === "done" || msg.type === "failed") {
            finished(msg.id!, msg.type === "done" ? { times: msg.times!, vecs: msg.vecs! } : null, msg.error);
        }
    });
    w.on("exit", (code) => {
        if (worker !== w) return;
        worker = null;
        workerReady = false;
        // It stopped mid-file: those files are marked, so one bad file can't
        // stop the whole library. Then it starts again.
        if (code !== 0) console.error(`Model indexer stopped (code ${code})`);
        for (const [id] of inFlight) finished(id, null, "The indexer stopped while reading this file");
        setTimeout(pump, 2000);
    });
}

function stopWorker(): void {
    const w = worker;
    worker = null;
    workerReady = false;
    if (w) {
        try {
            w.kill();
        } catch {
            /* gone */
        }
    }
    // Whatever was being read goes back to the queue.
    inFlight.clear();
    queueStale = true;
}

function finished(id: number, result: { times: number[]; vecs: Uint16Array } | null, error?: string): void {
    const sent = inFlight.get(id);
    inFlight.delete(id);
    if (!sent || !index) return pump();
    // Changed while it was being read (a bake, a turn): read it again later.
    const f = getDb().prepare(`SELECT content_hash, rotation, crop, status FROM files WHERE id = ?`).get(id) as
        | { content_hash: string; rotation: number; crop: string | null; status: string }
        | undefined;
    if (f && f.status === "active" && keyOf(f) === sent.key) {
        const write = index.transaction(() => {
            index!.prepare(`DELETE FROM frames WHERE file_id = ?`).run(id);
            if (result) {
                const ins = index!.prepare(`INSERT INTO frames (file_id, t, vec) VALUES (?, ?, ?)`);
                const vecs = Buffer.from(result.vecs.buffer, result.vecs.byteOffset, result.vecs.byteLength);
                const each = 768 * 2;
                result.times.forEach((t, k) => ins.run(id, t, vecs.subarray(k * each, (k + 1) * each)));
            }
            index!
                .prepare(`INSERT OR REPLACE INTO items (file_id, key, model, frames, error) VALUES (?, ?, ?, ?, ?)`)
                .run(id, sent.key, MODEL_ID, result ? result.times.length : 0, result ? null : (error ?? "Couldn't read"));
        });
        try {
            write();
            if (result) counts.done++;
            else counts.failed++;
        } catch (err) {
            console.error("Model index write:", err);
        }
    }
    const now = Date.now();
    if (lastDoneAt) {
        const s = (now - lastDoneAt) / 1000;
        perFile = perFile == null ? s : perFile * 0.9 + s * 0.1;
    }
    lastDoneAt = now;
    pump();
}

/** Keeps the worker fed while it may run; stops it when it may not. */
function pump(): void {
    // Counted even while paused, so the view and sidebar stay right.
    if (queueStale && root && index) {
        try {
            const s = scan();
            counts = { total: s.total, done: s.done, failed: s.failed };
            queue = s.jobs.filter((j) => !inFlight.has(j.id));
        } catch (err) {
            // A damaged embeddings file: say so, and stop until Start over.
            console.error("Model index:", err);
            indexError = String((err as Error)?.message ?? err);
            closeIndex();
            queue = [];
        }
        queueStale = false;
    }
    if (!canRun()) {
        if (worker) stopWorker();
        lastDoneAt = 0;
        sendStatus();
        return;
    }
    if (queue.length === 0 && inFlight.size === 0) {
        if (worker) stopWorker();
        queueStale = false;
        sendStatus();
        return;
    }
    if (!worker || workerFast !== settings.fast) {
        startWorker();
        sendStatus();
        return;
    }
    if (!workerReady) return;
    const width = settings.fast ? 3 : 1;
    while (inFlight.size < width && queue.length > 0 && root) {
        const j = queue.shift()!;
        let crop = null;
        try {
            crop = j.crop ? JSON.parse(j.crop) : null;
        } catch {
            /* drawn uncropped */
        }
        inFlight.set(j.id, { key: j.key, name: j.name });
        worker.postMessage({
            type: "file",
            id: j.id,
            abs: path.join(root, j.rel),
            kind: j.kind,
            rotation: j.rotation,
            crop,
        });
    }
    sendStatus();
}

/** Something in the library may have changed: count again and carry on. */
export function modelLibraryChanged(): void {
    queueStale = true;
    if (inFlight.size === 0) pump();
}

// ── Library open / close ──

/** A library was opened (not a rescan of the same one). */
export function modelOpenLibrary(r: string): void {
    stopWorker();
    stopSearch();
    learner?.kill();
    skillCache = new Map();
    skillRoot = null;
    skills = { list: [], done: true, checking: null };
    // Another library's duplicates aren't this one's.
    const d = dupProcess;
    dupProcess = null;
    d?.kill();
    dup = { running: false, done: 0, total: 0, groups: null, lengths: {} };
    root = r;
    indexError = null;
    openIndex(r);
    try {
        dropOrphans();
    } catch (err) {
        console.error("Model index:", err);
        indexError = String((err as Error)?.message ?? err);
        closeIndex();
    }
    workerError = null;
    queueStale = true;
    counts = { total: 0, done: 0, failed: 0 };
    queue = [];
    perFile = null;
    pump();
    sendStatus(true);
}

// ── Download ──

async function downloadModel(): Promise<void> {
    if (download || installed) return;
    const abort = new AbortController();
    download = { received: 0, abort };
    downloadError = null;
    sendStatus(true);
    try {
        await mkdir(modelDir(), { recursive: true });
        let before = 0;
        for (const f of FILES) {
            const dest = path.join(modelDir(), f.name);
            const part = `${dest}.part`;
            // Finished on an earlier try: it only got its name after passing
            // the check, so keep it rather than fetch it again.
            if (existsSync(dest) && statSync(dest).size === f.size) {
                before += f.size;
                if (download) download.received = before;
                sendStatus();
                continue;
            }
            const res = await fetch(f.url, { signal: abort.signal });
            if (!res.ok || !res.body) throw new Error(`Download failed (${res.status})`);
            const hash = createHash("sha256");
            const out = createWriteStream(part);
            let got = 0;
            await new Promise<void>((resolve, reject) => {
                const body = Readable.fromWeb(res.body as never);
                body.on("data", (chunk: Buffer) => {
                    hash.update(chunk);
                    got += chunk.length;
                    if (download) download.received = before + got;
                    sendStatus();
                });
                body.on("error", reject);
                out.on("error", reject);
                out.on("finish", () => resolve());
                body.pipe(out);
            });
            if (hash.digest("hex") !== f.sha256) {
                await unlink(part).catch(() => {});
                throw new Error("The download was damaged. Try again.");
            }
            await rename(part, dest);
            before += f.size;
        }
        writeFileSync(installedMark(), JSON.stringify({ model: MODEL_ID, revision: REVISION }));
        installed = true;
        download = null;
        queueStale = true;
        pump();
    } catch (err) {
        const cancelled = abort.signal.aborted;
        download = null;
        downloadError = cancelled ? null : String((err as Error)?.message ?? err);
        // Half-written files go; finished ones stay checked and are kept.
        for (const f of FILES) await unlink(path.join(modelDir(), `${f.name}.part`)).catch(() => {});
    }
    sendStatus(true);
}

async function removeModel(): Promise<void> {
    download?.abort.abort();
    stopSearch();
    learner?.kill();
    skillCache = new Map();
    skillRoot = null;
    skills = { list: [], done: true, checking: null };
    stopWorker();
    installed = false;
    await rm(modelDir(), { recursive: true, force: true }).catch(() => {});
    textStore = null;
    textCache.clear();
    stopDuplicates();
    // This library's embeddings too, and what the duplicate check kept
    // (others' go when they're next opened and indexed by a new download, or
    // stay unused).
    if (root) {
        closeIndex();
        for (const file of [modelDbPath(root), dupDbPath(root)])
            for (const ext of ["", "-wal", "-shm"]) await unlink(file + ext).catch(() => {});
        openIndex(root);
    }
    queue = [];
    queueStale = true;
    counts = root && index ? { ...counts, done: 0, failed: 0 } : counts;
    sendStatus(true);
}

// ── Learning: what each tag looks like, and whether the model can see it ──
//
// Only an assessment (the Model's features never wait for it). Kept per tag
// in the library's embeddings file (a restart costs nothing). A tag is
// checked again only after a real change: its description, or enough new
// answers (RECHECK_MIN, or RECHECK_SHARE more); until then its row says how
// many are new. "Check again" re-checks every tag with any change. A row
// being re-checked stays, marked updating. Tags with full coverage off (on
// the tag or its category) are left out.

const RECHECK_MIN = 10;
const RECHECK_SHARE = 0.2;

type SkillEntry = { key: string; description: string | null; yes: number; no: number; result: TagSkill };

export interface SkillsState {
    list: TagSkill[];
    done: boolean;
    /** While checking: how far, and the tag being checked. */
    checking: { done: number; total: number; tagId: number | null } | null;
}

let skillCache = new Map<number, SkillEntry>();
let skillRoot: string | null = null;
let skills: SkillsState = { list: [], done: true, checking: null };
let learner: UtilityProcess | null = null;
/** What the running learner is checking (tag id → key). */
let learning: Map<number, string> | null = null;

const sendSkills = () => BrowserWindow.getAllWindows()[0]?.webContents.send("model:skills", skills);

/** The saved results of this library, read once per library. */
function loadSkills(): void {
    if (!root || !index || skillRoot === root) return;
    learner?.kill();
    skillCache = new Map();
    skillRoot = root;
    try {
        for (const r of index.prepare(`SELECT * FROM skills WHERE model = ?`).all(MODEL_ID) as {
            tag_id: number;
            key: string;
            description: string | null;
            yes: number;
            no: number;
            result: string;
        }[]) {
            skillCache.set(r.tag_id, {
                key: r.key,
                description: r.description,
                yes: r.yes,
                no: r.no,
                result: JSON.parse(r.result),
            });
        }
    } catch (err) {
        console.error("Model: saved results:", err);
    }
}

/** A tag's answers the Model doubts (from its last check; [] if it can't
 *  see the tag or hasn't checked it). Pass's Doubts round (db/doubts.ts)
 *  keeps the ones still standing. */
export function tagDoubts(tagId: number): Doubt[] {
    if (!installed) return [];
    loadSkills();
    const r = skillCache.get(tagId)?.result;
    return r?.verdict === "sees" ? (r.doubts ?? []) : [];
}

/** Starts checking any tag that needs it, in the background (doubts come
 *  from the checks; "model:skills" says when each is done). A check under
 *  way carries on: asked often (each answer in a pass), it would otherwise
 *  start over each time. */
export function checkTags(): void {
    if (learner) return;
    learnTags(false);
}

/** Tags with doubts (Pass's lobby lists them). */
export function tagsWithDoubts(): number[] {
    if (!installed) return [];
    loadSkills();
    return [...skillCache].filter(([, c]) => c.result.verdict === "sees" && c.result.doubts?.length).map(([id]) => id);
}

/** A tag's files without an answer the Model thinks should have it (from
 *  its last check; [] if it can't see the tag). Pass's Suggestions
 *  (suggestions.ts) keeps the ones still unanswered. */
export function tagSuggestions(tagId: number): Suggestion[] {
    if (!installed) return [];
    loadSkills();
    const r = skillCache.get(tagId)?.result;
    return r?.verdict === "sees" ? (r.suggestions ?? []) : [];
}

/** Where each video of a tag's doubted noes (or its suggestions) looks
 *  most like the tag, in seconds by file: Pass starts them there. */
export function tagMoments(tagId: number, which: "doubts" | "suggested"): Record<number, number> {
    const out: Record<number, number> = {};
    const list = which === "doubts" ? tagDoubts(tagId).filter((x) => x.side === "no") : tagSuggestions(tagId);
    for (const x of list) if (x.at != null) out[x.fileId] = x.at;
    return out;
}

/** What taste.ts needs from here; null without the Model or a library (or
 *  while its embeddings can't be opened). */
export function modelForTaste(): {
    root: string;
    index: Database.Database;
    indexPath: string;
    model: string;
    textModel: string;
    tokenizer: string;
} | null {
    if (!installed || !root || !index) return null;
    return {
        root,
        index,
        indexPath: modelDbPath(root),
        model: MODEL_ID,
        textModel: path.join(modelDir(), "text_model.onnx"),
        tokenizer: path.join(modelDir(), "tokenizer.json"),
    };
}

/** Tags with suggestions (Pass's lobby lists them). */
export function tagsWithSuggestions(): number[] {
    if (!installed) return [];
    loadSkills();
    return [...skillCache]
        .filter(([, c]) => c.result.verdict === "sees" && c.result.suggestions?.length)
        .map(([id]) => id);
}

/** The results the renderer gets: doubts and suggestions stay here. */
const shown = (r: TagSkill): TagSkill => {
    const { doubts: _, suggestions: _s, momentsKept: _m, ...rest } = r;
    return rest;
};

/** `force`: tags with any new answers are checked again (only `onlyTag`,
 *  if given). */
function learnTags(force = false, onlyTag?: number): SkillsState {
    if (!installed || !root || !index) return { list: [], done: true, checking: null };
    loadSkills();
    const read = new Set(
        (index.prepare(`SELECT file_id FROM items WHERE model = ? AND error IS NULL AND frames > 0`).all(MODEL_ID) as {
            file_id: number;
        }[]).map((r) => r.file_id),
    );
    const rows = getDb()
        .prepare(
            `SELECT t.id, t.name, t.description, t.description_off, t.sweep AS on_tag, COALESCE(c.sweep, 1) AS on_cat
             FROM tags t LEFT JOIN tag_categories c ON c.id = t.category_id`,
        )
        .all() as {
        id: number;
        name: string;
        description: string | null;
        description_off: number;
        on_tag: number;
        on_cat: number;
    }[];
    const tagInfo = new Map(rows.map((r) => [r.id, r]));
    const tags = getTagAnswers()
        .filter((t) => {
            const info = tagInfo.get(t.tagId);
            return info && info.on_tag && info.on_cat && t.yes.length + t.no.length > 0;
        })
        .map((t) => {
            const yes = t.yes.filter((id) => read.has(id));
            const no = t.no.filter((id) => read.has(id));
            const moments = getTagMoments(t.tagId);
            const info = tagInfo.get(t.tagId);
            // Its description, else its name; none if switched off.
            const description = (info && tagDescription(info)) ?? undefined;
            const descKey = description ? textKey(description) : null;
            const key = createHash("sha1").update(JSON.stringify([yes, no, moments, descKey])).digest("hex");
            return { id: t.tagId, yes, no, moments, description, descKey, key };
        });
    // How many answers changed since a tag's last check (by count).
    const changed = (t: (typeof tags)[number], c: SkillEntry) =>
        Math.abs(t.yes.length - c.yes) + Math.abs(t.no.length - c.no);
    const needsCheck = (t: (typeof tags)[number]) => {
        const c = skillCache.get(t.id);
        if (!c) return true;
        // Checked before doubts were kept: once more, for them.
        if (c.result.doubts === undefined) return true;
        // And before suggestions were.
        if (c.result.suggestions === undefined) return true;
        // And before their moments were (tags it sees).
        if (c.result.verdict === "sees" && !c.result.momentsKept) return true;
        if (c.key === t.key) return false;
        if ((force && (onlyTag == null || onlyTag === t.id)) || c.description !== t.descKey) return true;
        const n = changed(t, c);
        // Too few answers last time: any change might settle it.
        if (c.result.auc == null) return n > 0;
        return n >= Math.max(RECHECK_MIN, RECHECK_SHARE * (c.yes + c.no));
    };
    const stale = tags.filter(needsCheck);
    const staleIds = new Set(stale.map((t) => t.id));
    // Rows: results (with new answers since, if any), old ones being checked
    // marked updating, nothing for new tags yet.
    const list = (): TagSkill[] =>
        tags.flatMap((t) => {
            const c = skillCache.get(t.id);
            if (!c) return [];
            if (c.key === t.key) return [shown(c.result)];
            if (staleIds.has(t.id) && learning?.has(t.id)) return [{ ...shown(c.result), updating: true }];
            return [{ ...shown(c.result), newSince: changed(t, c) || undefined }];
        });
    // Already checking exactly these: carry on.
    if (
        learner &&
        learning &&
        learning.size === stale.length &&
        stale.every((t) => learning!.get(t.id) === t.key)
    ) {
        skills = { ...skills, list: list() };
        return skills;
    }
    learner?.kill();
    learner = null;
    learning = null;
    if (stale.length === 0) {
        skills = { list: list(), done: true, checking: null };
        return skills;
    }
    const mine = new Map(stale.map((t) => [t.id, t.key]));
    const byId = new Map(stale.map((t) => [t.id, t]));
    learning = mine;
    skills = { list: list(), done: false, checking: { done: 0, total: stale.length, tagId: stale[0].id } };
    const p = utilityProcess.fork(path.join(__dirname, "modelLearner.js"), [], {
        serviceName: "Model learner",
        stdio: "inherit",
    });
    learner = p;
    let checked = 0;
    p.on("spawn", () => {
        if (p.pid) {
            try {
                setPriority(p.pid, 10);
            } catch {
                /* normal priority */
            }
        }
        p.postMessage({
            type: "learn",
            indexPath: modelDbPath(root!),
            model: MODEL_ID,
            tags: stale.map((t) => ({
                id: t.id,
                yes: t.yes,
                no: t.no,
                moments: t.moments,
                description: t.description,
                textVec: t.description ? textVecFor(t.description) : undefined,
            })),
            textModel: path.join(modelDir(), "text_model.onnx"),
            tokenizer: path.join(modelDir(), "tokenizer.json"),
        });
    });
    p.on("message", (msg: { type: string; result?: TagSkill; text?: string; vec?: number[]; id?: number }) => {
        if (msg.type === "text" && msg.text && msg.vec) keepTextVec(msg.text, msg.vec, true);
        if (learning !== mine) return;
        if (msg.type === "checking" && msg.id != null) {
            skills = { ...skills, checking: { done: checked, total: stale.length, tagId: msg.id } };
            sendSkills();
        } else if (msg.type === "tag" && msg.result) {
            const key = mine.get(msg.result.id);
            const t = byId.get(msg.result.id);
            if (key && t) {
                const entry = { key, description: t.descKey, yes: t.yes.length, no: t.no.length, result: msg.result };
                skillCache.set(msg.result.id, entry);
                try {
                    index
                        ?.prepare(
                            `INSERT OR REPLACE INTO skills (tag_id, model, key, description, yes, no, result)
                             VALUES (?, ?, ?, ?, ?, ?, ?)`,
                        )
                        .run(t.id, MODEL_ID, key, t.descKey, entry.yes, entry.no, JSON.stringify(msg.result));
                } catch {
                    /* kept for the session */
                }
            }
            checked++;
            skills = { ...skills, list: list(), checking: { done: checked, total: stale.length, tagId: null } };
            sendSkills();
        } else if (msg.type === "end") {
            learning = null;
            skills = { list: list(), done: true, checking: null };
            sendSkills();
            p.kill();
        }
    });
    p.on("exit", () => {
        if (learner === p) learner = null;
        if (learning === mine) {
            // Stopped early: what finished is kept; the rest next time.
            learning = null;
            skills = { list: list(), done: true, checking: null };
            sendSkills();
        }
    });
    return skills;
}

// ── Ranking: search (by words) ──

export interface ModelRanking {
    /** The candidates, least sure first (files not read yet last). */
    order: number[];
    /** Each read video's best moment, in seconds. */
    moments: Record<number, number>;
    error?: string;
}

/** Text embeddings by the words as the encoder reads them (lower case,
 *  spaces evened), so "Beach" and "beach" are one. The text encoder is slow
 *  to load: searches are kept for the session; tag descriptions are also
 *  kept on disk with the model (one file per Mac user, removed with it). */
const textKey = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
const textCache = new Map<string, number[]>();
let textStore: Map<string, string> | null = null;

function loadTextStore(): Map<string, string> {
    if (!textStore) {
        try {
            const data = JSON.parse(readFileSync(textStorePath(), "utf8")) as { model: string; texts: Record<string, string> };
            textStore = new Map(data.model === `${MODEL_ID}@${REVISION}` ? Object.entries(data.texts) : []);
        } catch {
            textStore = new Map();
        }
    }
    return textStore;
}

function textVecFor(text: string): number[] | undefined {
    const key = textKey(text);
    const hit = textCache.get(key);
    if (hit) return hit;
    const kept = loadTextStore().get(key);
    if (!kept) return undefined;
    const vec = Array.from(new Float32Array(new Uint8Array(Buffer.from(kept, "base64")).buffer));
    textCache.set(key, vec);
    return vec;
}

function keepTextVec(text: string, vec: number[], onDisk: boolean): void {
    const key = textKey(text);
    textCache.set(key, vec);
    if (textCache.size > 200) textCache.delete(textCache.keys().next().value!);
    if (!onDisk || !installed) return;
    const store = loadTextStore();
    store.delete(key);
    store.set(key, Buffer.from(Float32Array.from(vec).buffer).toString("base64"));
    while (store.size > 500) store.delete(store.keys().next().value!);
    try {
        writeFileSync(
            textStorePath(),
            JSON.stringify({ model: `${MODEL_ID}@${REVISION}`, texts: Object.fromEntries(store) }),
        );
    } catch {
        /* kept for the session only */
    }
}

/** Search: these files (null: the whole library), best match for the
 *  words first, each video's best-matching moment. */
function searchFiles(text: string, given: number[] | null): Promise<SearchRanking> {
    const words = text.trim().replace(/\s+/g, " ").slice(0, 300);
    const candidates =
        given ??
        (getDb().prepare(`SELECT id FROM files WHERE status = 'active' AND held = 0`).all() as { id: number }[]).map((r) => r.id);
    const none = { order: candidates, moments: {}, sure: 0, hidden: [] as number[], unread: 0 };
    if (!installed || !root || !index) return Promise.resolve({ ...none, error: "The model isn't ready" });
    if (!words) return Promise.resolve(none);
    const no = getSearchNoes(words);
    const id = ++searchSeq;
    const p = searchProcess();
    return new Promise((resolve) => {
        searchWaiting.set(id, (r) => {
            if (r.textVec) keepTextVec(words, r.textVec, false);
            resolve({ order: r.order, moments: r.moments, sure: r.sure, hidden: no, unread: r.unread ?? 0, error: r.error });
        });
        p.postMessage({
            type: "search",
            id,
            indexPath: modelDbPath(root!),
            model: MODEL_ID,
            text: words,
            textVec: textVecFor(words),
            textModel: path.join(modelDir(), "text_model.onnx"),
            tokenizer: path.join(modelDir(), "tokenizer.json"),
            no,
            candidates,
        });
    });
}

/** A search's ranking: `sure` = how many at the top are likely matches;
 *  `hidden` = files marked "not this" (left out); `unread` = files the
 *  Model hasn't read yet (at the end of `order`). */
export interface SearchRanking extends ModelRanking {
    sure: number;
    hidden: number[];
    unread: number;
}

// One search process, kept open while searching (embeddings and the text
// encoder stay loaded, so a new mark re-sorts at once); closed after a few
// idle minutes, or when the library or the model changes.
const SEARCH_IDLE_MS = 3 * 60 * 1000;
let searchProc: UtilityProcess | null = null;
let searchSeq = 0;
let searchIdle: ReturnType<typeof setTimeout> | null = null;
type Searched = {
    id: number;
    order: number[];
    moments: Record<number, number>;
    sure: number;
    unread?: number;
    textVec?: number[];
    error?: string;
};
const searchWaiting = new Map<number, (r: Searched) => void>();

function searchProcess(): UtilityProcess {
    if (searchIdle) clearTimeout(searchIdle);
    searchIdle = setTimeout(stopSearch, SEARCH_IDLE_MS);
    if (searchProc) return searchProc;
    const p = utilityProcess.fork(path.join(__dirname, "modelLearner.js"), [], {
        serviceName: "Model search",
        stdio: "inherit",
    });
    searchProc = p;
    p.on("message", (msg: { type: string } & Searched) => {
        if (msg.type !== "searched") return;
        const done = searchWaiting.get(msg.id);
        searchWaiting.delete(msg.id);
        done?.(msg);
    });
    p.on("exit", () => {
        if (searchProc === p) searchProc = null;
        // Anything still waiting: answered with the files as given.
        for (const [id, done] of searchWaiting) done({ id, order: [], moments: {}, sure: 0, error: "The search stopped" });
        searchWaiting.clear();
    });
    return p;
}

function stopSearch(): void {
    if (searchIdle) clearTimeout(searchIdle);
    searchIdle = null;
    searchProc?.kill();
    searchProc = null;
}

/** Find similar: these files (null: every file read), most like the file
 *  first, the file itself at the top. */
function similarFiles(fileId: number, candidates: number[] | null): Promise<ModelRanking> {
    const none = { order: candidates ?? [], moments: {} };
    if (!installed || !root || !index) return Promise.resolve({ ...none, error: "The model isn't ready" });
    const indexPath = modelDbPath(root);
    let all = candidates;
    if (!all) {
        all = (getDb().prepare(`SELECT id FROM files WHERE status = 'active' AND held = 0`).all() as { id: number }[]).map((r) => r.id);
    }
    return new Promise((resolve) => {
        const p = utilityProcess.fork(path.join(__dirname, "modelLearner.js"), [], {
            serviceName: "Model learner",
            stdio: "inherit",
        });
        let settled = false;
        const done = (r: ModelRanking) => {
            if (settled) return;
            settled = true;
            p.kill();
            resolve(r);
        };
        p.on("spawn", () =>
            p.postMessage({ type: "similar", indexPath, model: MODEL_ID, fileId, candidates: all }),
        );
        p.on("message", (msg: { type: string } & ModelRanking) => {
            if (msg.type === "ranked") done({ order: msg.order, moments: msg.moments, error: msg.error });
        });
        p.on("exit", () => done({ order: all!, moments: {}, error: "The learner stopped" }));
    });
}

// ── Duplicates ──

export interface DuplicateState {
    running: boolean;
    /** Pairs checked so far, of total. */
    done: number;
    total: number;
    /** Groups of near-copies (file ids), from the last look. */
    groups: number[][] | null;
    /** Videos' lengths in seconds. */
    lengths: Record<number, number>;
    error?: string;
}
let dup: DuplicateState = { running: false, done: 0, total: 0, groups: null, lengths: {} };
let dupProcess: UtilityProcess | null = null;
const sendDup = () => BrowserWindow.getAllWindows()[0]?.webContents.send("model:duplicates", dup);

function findDuplicates(): DuplicateState {
    if (dup.running || !installed || !root || !index) return dup;
    const lib = root;
    const files = (
        getDb()
            .prepare(`SELECT id, path, media_type, content_hash, rotation, crop FROM files WHERE status = 'active' AND held = 0`)
            .all() as {
            id: number;
            path: string;
            media_type: string;
            content_hash: string;
            rotation: number;
            crop: string | null;
        }[]
    ).map((f) => {
        let crop = null;
        try {
            crop = f.crop ? JSON.parse(f.crop) : null;
        } catch {
            /* uncropped */
        }
        return { id: f.id, kind: f.media_type, key: keyOf(f), abs: path.join(lib, f.path), rotation: f.rotation, crop };
    });
    dup = { running: true, done: 0, total: 0, groups: dup.groups, lengths: dup.lengths };
    const p = utilityProcess.fork(path.join(__dirname, "modelLearner.js"), [], {
        serviceName: "Model duplicates",
        stdio: "inherit",
    });
    dupProcess = p;
    p.on("spawn", () => {
        try {
            if (p.pid) setPriority(p.pid, 10);
        } catch {
            /* fine at normal priority */
        }
        p.postMessage({
            type: "duplicates",
            indexPath: modelDbPath(lib),
            storePath: dupDbPath(lib),
            model: MODEL_ID,
            files,
            ignored: getDuplicateIgnores(),
        });
    });
    p.on("message", (msg: { type: string; done?: number; total?: number; groups?: number[][]; lengths?: Record<number, number>; error?: string }) => {
        if (msg.type === "dup-progress") {
            dup = { ...dup, done: msg.done!, total: msg.total! };
            sendDup();
        } else if (msg.type === "dup-done") {
            dup = { running: false, done: dup.total, total: dup.total, groups: msg.groups!, lengths: msg.lengths!, error: msg.error };
            dupProcess = null;
            p.kill();
            sendDup();
        }
    });
    p.on("exit", () => {
        if (dupProcess !== p) return;
        dupProcess = null;
        dup = { ...dup, running: false, error: "The check stopped before it finished" };
        sendDup();
    });
    sendDup();
    return dup;
}

function stopDuplicates(): void {
    dupProcess?.kill();
}

// ── Recovering ──

/** Deletes this library's embeddings file and reads the library again. */
async function rebuildIndex(): Promise<void> {
    if (!root) return;
    stopWorker();
    stopSearch();
    learner?.kill();
    skillCache = new Map();
    skillRoot = null;
    skills = { list: [], done: true, checking: null };
    closeIndex();
    for (const ext of ["", "-wal", "-shm"]) await unlink(modelDbPath(root) + ext).catch(() => {});
    indexError = null;
    openIndex(root);
    queueStale = true;
    pump();
    sendStatus(true);
}

/** The model wouldn't load (a damaged file): delete it and download again. */
async function redownload(): Promise<void> {
    stopWorker();
    stopSearch();
    installed = false;
    workerError = null;
    await rm(modelDir(), { recursive: true, force: true }).catch(() => {});
    sendStatus(true);
    await downloadModel();
}

// ── Setup ──

export function initModel(): void {
    loadModelSettings();
    installed = isInstalled();
    onBattery = powerMonitor.isOnBatteryPower();
    powerMonitor.on("on-battery", () => {
        onBattery = true;
        sendStatus(true);
    });
    powerMonitor.on("on-ac", () => {
        onBattery = false;
        sendStatus(true);
    });
    // Rechecks now and then for new or changed files (cheap: one query).
    setInterval(() => {
        if (root && index && inFlight.size === 0) modelLibraryChanged();
    }, 20_000);

    ipcMain.handle("model:status", () => getModelStatus());
    ipcMain.handle("model:learn", (_e, force?: boolean, tagId?: number) =>
        learnTags(!!force, typeof tagId === "number" ? tagId : undefined),
    );
    // Where the checks are, without starting any (the sidebar, Pass's lobby).
    ipcMain.handle("model:skills-state", () => skills);
    ipcMain.handle("model:search", (_e, text: string, candidates: number[] | null) => searchFiles(text, candidates));
    ipcMain.handle("model:search-noes", (_e, text: string) => getSearchNoes(text));
    ipcMain.handle("model:search-no", (_e, text: string, fileId: number, on: boolean) =>
        setSearchNo(text, fileId, on),
    );
    ipcMain.handle("model:search-record", (_e, text: string) => recordSearch(text));
    ipcMain.handle("model:search-history", () => getSearchHistory());
    ipcMain.handle("model:search-history-remove", (_e, text: string) => removeSearchHistory(text));
    ipcMain.handle("model:search-history-clear", () => clearSearchHistory());
    ipcMain.handle("model:similar", (_e, fileId: number, candidates: number[] | null) =>
        similarFiles(fileId, candidates),
    );
    ipcMain.handle("model:duplicates", () => dup);
    ipcMain.handle("model:find-duplicates", () => findDuplicates());
    ipcMain.handle("model:stop-duplicates", () => stopDuplicates());
    ipcMain.handle("model:download", () => void downloadModel());
    ipcMain.handle("model:cancel-download", () => download?.abort.abort());
    ipcMain.handle("model:remove", () => removeModel());
    ipcMain.handle("model:rebuild-index", () => rebuildIndex());
    ipcMain.handle("model:redownload", () => redownload());
    ipcMain.handle("model:set-paused", async (_e, paused: boolean) => {
        settings.paused = paused;
        workerError = null;
        await saveModelSettings();
        pump();
        sendStatus(true);
    });
    ipcMain.handle("model:set-fast", async (_e, fast: boolean) => {
        settings.fast = fast;
        await saveModelSettings();
        pump();
        sendStatus(true);
    });
    ipcMain.handle("model:sweep-open", (_e, open: boolean) => {
        if (sweepOpen === open) return;
        sweepOpen = open;
        pump();
    });
    app.on("will-quit", () => {
        learner?.kill();
        stopSearch();
        stopWorker();
        closeIndex();
    });
}
