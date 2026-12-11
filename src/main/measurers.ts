// main/measurers.ts
// Measurers: the user's own commands that give each file a number (BPM,
// say), which Browse's filter can then search by range. Installed per user,
// never per library (opening someone's library must never run their
// commands): one folder each in Sift Media/measurers, holding a
// measurer.json and whatever the command needs:
//
//   measurers/bpm/measurer.json   { "name": "BPM", "command": "python3 bpm.py", "types": ["video"] }
//   measurers/bpm/bpm.py
//
// The command runs in its folder, through the user's login shell (so their
// PATH applies, e.g. Homebrew's python3), with the file's path added as its
// last argument. SIFT_FFMPEG in its environment is the app's own ffmpeg,
// so a measurer needs nothing installed to read audio or frames. It prints a
// number, or "none" (nothing to measure). A
// command that fails (exit code not 0) stops its measurer and shows the
// error in Settings, rather than running through the whole library failing.
//
// Batch mode ("batch": true): the command starts once and stays running
// while there's work: Sift writes one file path per line to its input and
// reads one line back per file (a number or "none"), so a model loads once
// instead of once per file. Anything else on its output is an error (logs
// belong on stderr). A path with a line break in it can't go through: none.
//
// Built-in measurers (BUILTINS: Loudness so far) ship with the app and use
// the same pipe: switched on like the rest (Loudness by its own setting),
// searchable the same way; a file they can't read is null, never a stop.
//
// Measured in the background, one file at a time, only for measurers
// switched on, kept in the library's measurements table by content hash (a
// moved file keeps its number, an edited one is measured again).

import { BrowserWindow, app, dialog, ipcMain, shell } from "electron";
import { type ChildProcess, execFile, spawn } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "fs";
import { promisify } from "util";
import path from "path";
import { peekDb } from "./db/connection";
import { library } from "./ipc/context";
import { loadSettings } from "./config";
import { setMeasurerLookup } from "./tagFilter";
import { measureLoudness, stopLoudness } from "./loudness";
import { ffmpegBin } from "./imageConvert";

/** What a measurer's command runs with: the app's ffmpeg as SIFT_FFMPEG. */
const measurerEnv = (): NodeJS.ProcessEnv => ({ ...process.env, SIFT_FFMPEG: ffmpegBin() });

const MEDIA_TYPES = ["photo", "video", "gif"] as const;

export interface Measurer {
    /** Its folder's name (a built-in's own): what filters and the on switch refer to. */
    id: string;
    name: string;
    command: string;
    types: string[];
    dir: string;
    /** Started once, fed paths line by line (see the top). */
    batch?: boolean;
    /** A built-in: measured in the app, not by a command. */
    builtin?: { run: (abs: string) => Promise<number | null>; stop: () => void };
}

/** The measurers that ship with the app, ahead of the user's. */
export const BUILTINS: Measurer[] = [
    {
        id: "loudness",
        name: "Loudness (LUFS)",
        command: "",
        types: ["video"],
        dir: "",
        builtin: { run: measureLoudness, stop: stopLoudness },
    },
];

export interface MeasurerStatus {
    id: string;
    name: string;
    types: string[];
    on: boolean;
    /** Files of its types in the library, and how many are measured. */
    total: number;
    done: number;
    /** Why it stopped (its command failed), until switched on again. */
    error: string | null;
    /** Ships with the app (switched by its own setting, not in the list). */
    builtin: boolean;
}

/** A measurer folder whose measurer.json couldn't be used. */
export interface MeasurerProblem {
    folder: string;
    problem: string;
}

export const measurersDir = (): string => path.join(app.getPath("userData"), "measurers");

let measurers: Measurer[] = [];
let problems: MeasurerProblem[] = [];
let onIds = new Set<string>();
const errors = new Map<string, string>();
let running = false;
let child: ChildProcess | null = null;
/** The measurer whose command is running now. */
let current: Measurer | null = null;
let lastRoot: string | null = null;

/** Reads a measurer folder's measurer.json; throws a plain reason. */
export function readMeasurer(dir: string): Measurer {
    const file = path.join(dir, "measurer.json");
    if (!existsSync(file)) throw new Error("no measurer.json");
    let raw: unknown;
    try {
        raw = JSON.parse(readFileSync(file, "utf-8"));
    } catch {
        throw new Error("measurer.json isn't valid JSON");
    }
    const o = (raw ?? {}) as Record<string, unknown>;
    if (typeof o.name !== "string" || !o.name.trim()) throw new Error("measurer.json needs a \"name\"");
    if (typeof o.command !== "string" || !o.command.trim()) throw new Error("measurer.json needs a \"command\"");
    const types = o.types === undefined ? [...MEDIA_TYPES] : o.types;
    if (!Array.isArray(types) || types.length === 0 || !types.every((t) => MEDIA_TYPES.includes(t))) {
        throw new Error("\"types\" must list photo, video and/or gif");
    }
    if (o.batch !== undefined && typeof o.batch !== "boolean") throw new Error("\"batch\" must be true or false");
    return {
        id: path.basename(dir),
        name: o.name.trim(),
        command: o.command.trim(),
        types: [...new Set(types as string[])],
        dir,
        ...(o.batch ? { batch: true } : {}),
    };
}

/** Looks in the measurers folder again (at startup, and when Settings opens). */
export function findMeasurers(dir = measurersDir()): { found: Measurer[]; problems: MeasurerProblem[] } {
    const found: Measurer[] = [];
    const bad: MeasurerProblem[] = [];
    let names: string[] = [];
    try {
        names = readdirSync(dir);
    } catch {
        return { found, problems: bad };
    }
    for (const name of names.sort()) {
        if (name.startsWith(".")) continue;
        const sub = path.join(dir, name);
        try {
            if (!statSync(sub).isDirectory()) continue;
            found.push(readMeasurer(sub));
        } catch (err) {
            bad.push({ folder: name, problem: (err as Error).message });
        }
    }
    return { found, problems: bad };
}

function refresh(): void {
    const r = findMeasurers();
    const taken = new Set(BUILTINS.map((b) => b.id));
    // Unchanged ones stay the same object (a running job's result still counts).
    const mine = r.found
        .filter((m) => !taken.has(m.id))
        .map((m) => {
            const old = byId(m.id);
            return old && JSON.stringify(old) === JSON.stringify(m) ? old : m;
        });
    measurers = [...BUILTINS, ...mine];
    problems = [
        ...r.found
            .filter((m) => taken.has(m.id))
            .map((m) => ({ folder: m.id, problem: "a built-in measurer has this name: rename the folder" })),
        ...r.problems,
    ];
}

const byId = (id: string): Measurer | undefined => measurers.find((m) => m.id === id);
const isOn = (m: Measurer): boolean => onIds.has(m.id) && !errors.has(m.id);

const typeList = (types: string[]) => types.map(() => "?").join(", ");

export function getMeasurerStatus(): {
    measurers: MeasurerStatus[];
    problems: MeasurerProblem[];
    dir: string;
    root: string | null;
} {
    const db = peekDb();
    const list = measurers.map((m) => {
        let total = 0;
        let done = 0;
        if (db && library.rootPath) {
            const c = db
                .prepare(
                    `SELECT COUNT(*) AS total, COUNT(m.content_hash) AS done
                     FROM files f LEFT JOIN measurements m ON m.content_hash = f.content_hash AND m.measurer = ?
                     WHERE f.status = 'active' AND f.held = 0 AND f.media_type IN (${typeList(m.types)})`,
                )
                .get(m.id, ...m.types) as { total: number; done: number };
            total = c.total;
            done = c.done;
        }
        return {
            id: m.id,
            name: m.name,
            types: m.types,
            on: onIds.has(m.id),
            total,
            done,
            error: errors.get(m.id) ?? null,
            builtin: !!m.builtin,
        };
    });
    return { measurers: list, problems, dir: measurersDir(), root: library.rootPath };
}

const send = (channel: string, payload: unknown): void => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(channel, payload);
};
const sendStatus = (): void => send("measurers:status", getMeasurerStatus());

/** A file's numbers, by measurer (built-ins first, as listed); null: none. */
export function measurementsOf(hash: string): { id: string; name: string; value: number | null }[] {
    const db = peekDb();
    if (!db) return [];
    const rows = db.prepare(`SELECT measurer, value FROM measurements WHERE content_hash = ?`).all(hash) as {
        measurer: string;
        value: number | null;
    }[];
    const byMeasurer = new Map(rows.map((r) => [r.measurer, r.value]));
    return measurers.filter((m) => byMeasurer.has(m.id)).map((m) => ({ id: m.id, name: m.name, value: byMeasurer.get(m.id)! }));
}

/** Every number a measurer has given (content hash → value; null: none). */
function valuesOf(id: string): Record<string, number | null> {
    const db = peekDb();
    if (!db) return {};
    const out: Record<string, number | null> = {};
    const rows = db.prepare(`SELECT content_hash, value FROM measurements WHERE measurer = ?`).all(id) as {
        content_hash: string;
        value: number | null;
    }[];
    for (const r of rows) out[r.content_hash] = r.value;
    return out;
}

/** A command's output as a number: its last line; "none" or empty: null. */
export function parseMeasurement(stdout: string): number | null | "bad" {
    const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const last = lines[lines.length - 1] ?? "";
    if (last === "" || last.toLowerCase() === "none") return null;
    const v = Number(last);
    return Number.isFinite(v) ? v : "bad";
}

// ── Batch mode ──

const ANSWER_TIMEOUT_MS = 10 * 60_000;

interface BatchProcess {
    m: Measurer;
    proc: ChildProcess;
    /** What's come out so far that isn't a whole line yet. */
    partial: string;
    /** Its stderr's last lines (for the error when it fails). */
    errTail: string[];
    /** The answer being waited for. */
    waiting: ((r: { line: string } | { gone: string }) => void) | null;
    exited: string | null;
    /** A line it printed without being asked: the next ask fails with it. */
    stray: string | null;
}

const batches = new Map<string, BatchProcess>();

function startBatch(m: Measurer): BatchProcess {
    const sh = process.env.SHELL || "/bin/zsh";
    const proc = spawn(sh, ["-lc", m.command], { cwd: m.dir, env: measurerEnv(), stdio: ["pipe", "pipe", "pipe"] });
    const b: BatchProcess = { m, proc, partial: "", errTail: [], waiting: null, exited: null, stray: null };
    proc.stdout!.setEncoding("utf-8");
    proc.stdout!.on("data", (chunk: string) => {
        b.partial += chunk;
        let nl: number;
        while ((nl = b.partial.indexOf("\n")) >= 0) {
            const line = b.partial.slice(0, nl).replace(/\r$/, "");
            b.partial = b.partial.slice(nl + 1);
            const w = b.waiting;
            b.waiting = null;
            if (w) w({ line });
            // A line nobody asked for (an extra one, or before the first path).
            else b.stray ??= line;
        }
    });
    proc.stderr!.setEncoding("utf-8");
    proc.stderr!.on("data", (chunk: string) => {
        b.errTail.push(...chunk.split(/\r?\n/).filter((l) => l.trim()));
        b.errTail = b.errTail.slice(-20);
    });
    const gone = (why: string) => {
        if (b.exited) return;
        b.exited = b.errTail[b.errTail.length - 1] || why;
        if (batches.get(m.id) === b) batches.delete(m.id);
        const w = b.waiting;
        b.waiting = null;
        w?.({ gone: b.exited });
    };
    proc.on("exit", (code, signal) => gone(signal ? `stopped (${signal})` : `exited with code ${code}`));
    proc.on("error", (err) => gone(err.message));
    // Writing to one that has exited: the exit handler reports it.
    proc.stdin!.on("error", () => {});
    batches.set(m.id, b);
    return b;
}

/** Ends a measurer's batch process (no work, switched off, another library). */
export function closeBatch(id: string): void {
    const b = batches.get(id);
    if (!b) return;
    batches.delete(id);
    b.proc.stdin!.end();
    // Asked nicely (its input closed); if it's still there shortly, gone.
    setTimeout(() => {
        if (!b.exited) b.proc.kill();
    }, 2000).unref();
}

const closeAllBatches = (): void => {
    for (const id of [...batches.keys()]) closeBatch(id);
};

function runBatch(m: Measurer, abs: string): Promise<{ value: number | null } | { error: string }> {
    if (/[\r\n]/.test(abs)) return Promise.resolve({ value: null });
    let b = batches.get(m.id);
    // Its settings changed (edited measurer.json): a fresh process.
    if (b && b.m !== m) {
        closeBatch(m.id);
        b = undefined;
    }
    const proc = b ?? startBatch(m);
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            proc.waiting = null;
            closeBatch(m.id);
            proc.proc.kill();
            resolve({ error: "no answer within 10 minutes" });
        }, ANSWER_TIMEOUT_MS);
        proc.waiting = (r) => {
            clearTimeout(timer);
            if ("gone" in r) {
                resolve({ error: r.gone.slice(0, 300) });
                return;
            }
            const v = parseMeasurement(r.line);
            resolve(v === "bad" ? { error: `printed "${r.line.slice(0, 60)}", not a number or "none"` } : { value: v });
        };
        if (proc.stray != null) {
            clearTimeout(timer);
            proc.waiting = null;
            resolve({ error: `printed "${proc.stray.slice(0, 60)}" unasked (logs belong on stderr)` });
            return;
        }
        if (proc.exited) {
            proc.waiting({ gone: proc.exited });
            return;
        }
        proc.proc.stdin!.write(abs + "\n");
    });
}

/** Runs a measurer on one file. */
export function runMeasurer(m: Measurer, abs: string): Promise<{ value: number | null } | { error: string }> {
    if (m.builtin) return m.builtin.run(abs).then((value) => ({ value }));
    if (m.batch) return runBatch(m, abs);
    return new Promise((resolve) => {
        const sh = process.env.SHELL || "/bin/zsh";
        // The path as $1, never pasted into the command (no quoting to get wrong).
        const args = ["-lc", `${m.command} "$1"`, "sift-measurer", abs];
        const opts = { cwd: m.dir, env: measurerEnv(), maxBuffer: 4 * 1024 * 1024, timeout: 10 * 60_000 };
        child = execFile(sh, args, opts, (err, stdout, stderr) => {
            child = null;
            if (err) {
                const why = String(stderr).trim().split(/\r?\n/).pop() || err.message;
                resolve({ error: why.slice(0, 300) });
                return;
            }
            const v = parseMeasurement(String(stdout));
            if (v === "bad") {
                resolve({ error: `printed "${String(stdout).trim().split(/\r?\n/).pop()?.slice(0, 60)}", not a number or "none"` });
                return;
            }
            resolve({ value: v });
        });
    });
}

/** The next file a measurer that's on still has to measure. */
function nextJob(): { m: Measurer; hash: string; path: string } | null {
    const db = peekDb();
    if (!db) return null;
    for (const m of measurers) {
        if (!isOn(m)) continue;
        const row = db
            .prepare(
                `SELECT f.content_hash AS hash, f.path AS path
                 FROM files f LEFT JOIN measurements m ON m.content_hash = f.content_hash AND m.measurer = ?
                 WHERE f.status = 'active' AND f.held = 0 AND f.media_type IN (${typeList(m.types)}) AND m.content_hash IS NULL
                 ORDER BY f.id LIMIT 1`,
            )
            .get(m.id, ...m.types) as { hash: string; path: string } | undefined;
        if (row) return { m, ...row };
    }
    return null;
}

async function pump(): Promise<void> {
    if (running) return;
    running = true;
    try {
        for (;;) {
            const db = peekDb();
            const root = library.rootPath;
            if (!db || !root) break;
            const job = nextJob();
            if (!job) break;
            current = job.m;
            const result = await runMeasurer(job.m, path.join(root, job.path));
            current = null;
            // Switched off, edited or another library meanwhile: not this one's.
            if (!isOn(job.m) || byId(job.m.id) !== job.m || library.rootPath !== root || peekDb() !== db) continue;
            if ("error" in result) {
                errors.set(job.m.id, `${path.basename(job.path)}: ${result.error}`);
                closeBatch(job.m.id);
                console.error(`Measurer ${job.m.name} stopped on ${job.path}: ${result.error}`);
            } else {
                db.prepare(`INSERT OR REPLACE INTO measurements (content_hash, measurer, value) VALUES (?, ?, ?)`).run(
                    job.hash,
                    job.m.id,
                    result.value,
                );
                send("measurers:measured", { measurer: job.m.id, hash: job.hash, value: result.value });
            }
            sendStatus();
        }
    } catch (err) {
        console.error("Measurers:", err);
    } finally {
        running = false;
        // Nothing left to do: batch processes don't sit waiting.
        closeAllBatches();
    }
}

/** A library opened or files changed: carry on measuring. */
export function measurersLibraryChanged(): void {
    if (library.rootPath !== lastRoot) {
        lastRoot = library.rootPath;
        closeAllBatches();
        try {
            // Files gone from the index (edited: a new hash) take theirs along.
            peekDb()?.exec(`DELETE FROM measurements WHERE content_hash NOT IN (SELECT content_hash FROM files)`);
        } catch (err) {
            console.error("Measurers:", err);
        }
        sendStatus();
    }
    void pump();
}

function setOn(ids: string[]): void {
    const next = new Set(ids);
    // Switched (back) on: its error is forgotten, it tries again.
    for (const id of next) if (!onIds.has(id)) errors.delete(id);
    onIds = next;
    if (current && !isOn(current)) {
        if (current.builtin) current.builtin.stop();
        else if (current.batch) batches.get(current.id)?.proc.kill();
        else child?.kill();
    }
    for (const id of [...batches.keys()]) if (!onIds.has(id)) closeBatch(id);
    sendStatus();
    void pump();
}

/** Throws away a measurer's numbers and measures everything again. */
function measureAgain(id: string): void {
    errors.delete(id);
    peekDb()?.prepare(`DELETE FROM measurements WHERE measurer = ?`).run(id);
    sendStatus();
    void pump();
}

// ── Installing ──
// A measurer shared as a zip (or a folder): unpacked into the measurers
// folder under its own name, with macOS's "downloaded from the internet"
// flag taken off, so a program inside it runs without a warning.

const execFileAsync = promisify(execFile);

export type InstallResult =
    | { ok: true; id: string; name: string }
    | { ok: false; exists: { id: string; name: string } }
    | { ok: false; problem: string };

/** The folder holding measurer.json in what was unpacked, and its name. */
function findUnpacked(dir: string, fallbackName: string): { root: string; id: string } | null {
    if (existsSync(path.join(dir, "measurer.json"))) return { root: dir, id: fallbackName };
    const subs = readdirSync(dir).filter((n) => !n.startsWith(".") && n !== "__MACOSX");
    if (subs.length !== 1) return null;
    const sub = path.join(dir, subs[0]);
    if (!statSync(sub).isDirectory() || !existsSync(path.join(sub, "measurer.json"))) return null;
    return { root: sub, id: subs[0] };
}

export async function installMeasurer(src: string, replace: boolean): Promise<InstallResult> {
    const dir = measurersDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    // Unpacked beside the others (a dot name: not looked at), then moved in.
    const tmp = mkdtempSync(path.join(dir, ".installing-"));
    try {
        const isZip = statSync(src).isFile();
        if (isZip) await execFileAsync("ditto", ["-x", "-k", src, tmp]);
        else await execFileAsync("ditto", [src, path.join(tmp, path.basename(src))]);
        const found = findUnpacked(tmp, path.basename(src).replace(/\.zip$/i, ""));
        if (!found) return { ok: false, problem: "no measurer.json in it (one folder holding a measurer.json)" };
        const { id } = found;
        if (!/^[^/.][^/]*$/.test(id)) return { ok: false, problem: `"${id}" can't be a folder name` };
        if (BUILTINS.some((b) => b.id === id)) return { ok: false, problem: `"${id}" is a built-in measurer's name` };
        let m: Measurer;
        try {
            m = readMeasurer(found.root);
        } catch (err) {
            return { ok: false, problem: (err as Error).message };
        }
        const dest = path.join(dir, id);
        if (existsSync(dest)) {
            if (!replace) {
                let name = id;
                try {
                    name = readMeasurer(dest).name;
                } catch {
                    // (unreadable: its folder name will do)
                }
                return { ok: false, exists: { id, name } };
            }
            closeBatch(id);
            if (current?.id === id) child?.kill();
            rmSync(dest, { recursive: true, force: true });
        }
        renameSync(found.root, dest);
        await execFileAsync("xattr", ["-dr", "com.apple.quarantine", dest]).catch(() => {});
        refresh();
        sendStatus();
        void pump();
        return { ok: true, id, name: m.name };
    } catch (err) {
        return { ok: false, problem: (err as Error).message };
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
}

export function initMeasurers(): void {
    refresh();
    // Until the screen says (SettingsContext): the saved switches, and
    // Loudness with its setting (on unless switched off).
    const settings = loadSettings();
    const saved = Array.isArray(settings.measurersOn)
        ? settings.measurersOn.filter((s): s is string => typeof s === "string")
        : [];
    onIds = new Set([...saved, ...(settings.normalizeLoudness === false ? [] : ["loudness"])]);
    setMeasurerLookup((id) => {
        const m = byId(id);
        return m ? { on: isOn(m), types: m.types } : null;
    });
    setInterval(() => {
        if (running || !measurers.some(isOn)) return;
        measurersLibraryChanged();
    }, 20_000).unref();
    ipcMain.handle("measurers:status", () => {
        refresh();
        return getMeasurerStatus();
    });
    ipcMain.handle("measurers:set-on", (_e, ids: unknown) =>
        setOn(Array.isArray(ids) ? ids.filter((s): s is string => typeof s === "string") : []),
    );
    ipcMain.handle("measurers:measure-again", (_e, id: string) => measureAgain(String(id)));
    ipcMain.handle("measurers:values", (_e, id: string) => valuesOf(String(id)));
    ipcMain.handle("measurers:for-file", (_e, hash: string) => measurementsOf(String(hash)));
    ipcMain.handle("measurers:install-pick", async () => {
        const r = await dialog.showOpenDialog({
            title: "Install a measurer",
            buttonLabel: "Install",
            properties: ["openFile", "openDirectory"],
            filters: [{ name: "Measurer (zip or folder)", extensions: ["zip"] }],
        });
        return r.canceled ? null : (r.filePaths[0] ?? null);
    });
    ipcMain.handle("measurers:install", (_e, src: string, replace: boolean) => installMeasurer(String(src), !!replace));
    ipcMain.handle("measurers:open-folder", async () => {
        const dir = measurersDir();
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        await shell.openPath(dir);
    });
}
