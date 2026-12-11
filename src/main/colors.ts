// main/colors.ts
// Color search: Find similar by Palette (the main colors and how much of
// the picture each covers) or Layout (where the colors are: an 8 × 8 grid),
// beside the Model's Looks. Works without the Model.
//
// Each file is read once, in the background, one at a time: a picture (or
// GIF) from its thumbnail, a video from a few frames (the first and five
// spread over it) taken small with the app's ffmpeg. Kept by content hash
// in the library's _sift/colors.db (remakeable, so out of library.db and its
// backups): a moved file keeps its colors, an edited one is read again.
// Grids are kept as the file is on disk and turned by its rotation setting
// when compared; crops aren't taken into account.
//
// A video's palette is all its frames together; for its layout each frame
// counts on its own, and the video matches as well as its best frame does
// (that frame's time is its moment: Browse starts it there).

import { app, ipcMain } from "electron";
import { type ChildProcess, execFile } from "child_process";
import { existsSync } from "fs";
import { extname, join } from "path";
import Database from "better-sqlite3";
import sharp from "sharp";
import { peekDb } from "./db/connection";
import { library } from "./ipc/context";
import { colorsDbPath, thumbDir } from "./libraryDir";
import { ffmpegBin, needsSips } from "./imageConvert";
import {
    GRID_BYTES,
    SIDE,
    bytesToGrid,
    bytesToPalette,
    gridToBytes,
    layoutDistance,
    layoutGrid,
    palette,
    paletteDistance,
    paletteToBytes,
    pixelsToLab,
    turnGrid,
    type Palette,
} from "./colorMath";

export type ColorMode = "palette" | "layout";

/** A file's colors, as compared. */
export interface FileColors {
    palette: Palette;
    /** One grid a frame (one for a picture), unturned. */
    grids: Float32Array[];
    /** Each grid's time in the video (seconds); [0] for a picture. */
    times: number[];
}

/** Where a video's frames are taken: the start, then spread over it. */
const FRAME_AT = [0, 0.1, 0.3, 0.5, 0.7, 0.9];

// ── Ranking ──

/**
 * The candidates by how alike their colors are to the file's, most alike
 * first (the file itself at the top); ones not read yet at the end. A
 * video's moment: its frame most like the file's layout.
 */
export function rankByColor(
    target: { colors: FileColors; rotation: number },
    candidates: { id: number; colors: FileColors | null; rotation: number }[],
    mode: ColorMode,
): { order: number[]; moments: Record<number, number> } {
    const scored: { id: number; d: number }[] = [];
    const unread: number[] = [];
    const moments: Record<number, number> = {};
    const mine = target.colors.grids.map((g) => turnGrid(g, target.rotation));
    for (const c of candidates) {
        if (!c.colors) {
            unread.push(c.id);
            continue;
        }
        if (mode === "palette") {
            scored.push({ id: c.id, d: paletteDistance(target.colors.palette, c.colors.palette) });
            continue;
        }
        let best = Infinity;
        let at = 0;
        c.colors.grids.forEach((g, i) => {
            const theirs = turnGrid(g, c.rotation);
            for (const m of mine) {
                const d = layoutDistance(m, theirs);
                if (d < best) {
                    best = d;
                    at = c.colors!.times[i] ?? 0;
                }
            }
        });
        scored.push({ id: c.id, d: best });
        if (c.colors.grids.length > 1) moments[c.id] = at;
    }
    scored.sort((a, b) => a.d - b.d);
    return { order: [...scored.map((s) => s.id), ...unread], moments };
}

// ── Reading a file ──

let child: ChildProcess | null = null;

/** A video's length (seconds) from ffmpeg's report; null if it doesn't say. */
export function parseDuration(stderr: string): number | null {
    const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
    if (!m) return null;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function ffmpeg(args: string[], binary: boolean): Promise<{ out: Buffer; err: string; ok: boolean }> {
    return new Promise((resolve) => {
        child = execFile(
            ffmpegBin(),
            args,
            { encoding: "buffer", maxBuffer: 16 * 1024 * 1024, timeout: 60_000 },
            (error, stdout, stderr) => {
                child = null;
                resolve({ out: binary ? (stdout as Buffer) : Buffer.alloc(0), err: String(stderr), ok: !error });
            },
        );
    });
}

/** A video's frames, SIDE × SIDE RGB, and their times. */
async function videoFrames(abs: string): Promise<{ px: Uint8Array; t: number }[]> {
    const probe = await ffmpeg(["-hide_banner", "-i", abs], false);
    const duration = parseDuration(probe.err) ?? 0;
    const times = duration > 0 ? FRAME_AT.map((x) => x * duration) : [0];
    const frames: { px: Uint8Array; t: number }[] = [];
    for (const t of times) {
        const r = await ffmpeg(
            ["-v", "error", "-ss", t.toFixed(2), "-i", abs, "-frames:v", "1", "-vf", `scale=${SIDE}:${SIDE}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
            true,
        );
        if (r.out.length >= SIDE * SIDE * 3) frames.push({ px: new Uint8Array(r.out.subarray(0, SIDE * SIDE * 3)), t });
    }
    return frames;
}

/** A picture SIDE × SIDE RGB: its thumbnail, else the file itself. */
async function picturePixels(root: string, hash: string, abs: string): Promise<Uint8Array | null> {
    const thumb = join(thumbDir(root), `${hash}.jpg`);
    const src = existsSync(thumb) ? thumb : needsSips(extname(abs)) ? null : abs;
    if (!src) return null;
    try {
        const buf = await sharp(src, { pages: 1 })
            .rotate()
            .resize(SIDE, SIDE, { fit: "fill" })
            .removeAlpha()
            .raw()
            .toBuffer();
        return new Uint8Array(buf);
    } catch {
        return null;
    }
}

/** Reads a file's colors; null: it couldn't be read. */
export async function readColors(root: string, file: { hash: string; path: string; type: string }): Promise<FileColors | null> {
    const abs = join(root, file.path);
    let frames: { px: Uint8Array; t: number }[] = [];
    if (file.type === "video") frames = await videoFrames(abs);
    // A picture, or a video ffmpeg couldn't take frames from: the thumbnail.
    if (frames.length === 0) {
        const px = await picturePixels(root, file.hash, abs);
        if (px) frames = [{ px, t: 0 }];
    }
    if (frames.length === 0) return null;
    const labs = frames.map((f) => pixelsToLab(f.px));
    const all = new Float32Array(labs.reduce((n, l) => n + l.length, 0));
    let at = 0;
    for (const l of labs) {
        all.set(l, at);
        at += l.length;
    }
    return { palette: palette(all), grids: labs.map((l) => layoutGrid(l)), times: frames.map((f) => f.t) };
}

// ── Kept ──

let db: Database.Database | null = null;
let dbRoot: string | null = null;
/** Every file read (by content hash): null, unreadable. */
let cache = new Map<string, FileColors | null>();

function openColors(root: string): Database.Database | null {
    if (db && dbRoot === root) return db;
    db?.close();
    db = null;
    dbRoot = root;
    cache = new Map();
    try {
        const next = new Database(colorsDbPath(root));
        next.pragma("journal_mode = WAL");
        next.exec(`
            CREATE TABLE IF NOT EXISTS colors (
                content_hash TEXT PRIMARY KEY,
                palette      BLOB,
                grids        BLOB,
                times        TEXT
            );
        `);
        for (const r of next.prepare(`SELECT * FROM colors`).all() as {
            content_hash: string;
            palette: Buffer | null;
            grids: Buffer | null;
            times: string | null;
        }[]) {
            cache.set(r.content_hash, decode(r));
        }
        db = next;
    } catch (err) {
        console.error("Colors:", err);
    }
    return db;
}

function decode(r: { palette: Buffer | null; grids: Buffer | null; times: string | null }): FileColors | null {
    if (!r.palette || !r.grids) return null;
    const bytes = new Uint8Array(r.grids);
    const grids: Float32Array[] = [];
    for (let at = 0; at + GRID_BYTES <= bytes.length; at += GRID_BYTES) grids.push(bytesToGrid(bytes, at));
    let times: number[] = [];
    try {
        times = JSON.parse(r.times ?? "[]");
    } catch {
        // (no times: frame 0)
    }
    return { palette: bytesToPalette(new Uint8Array(r.palette)), grids, times };
}

function save(hash: string, c: FileColors | null): void {
    cache.set(hash, c);
    if (!db) return;
    const grids = c ? Buffer.concat(c.grids.map((g) => Buffer.from(gridToBytes(g)))) : null;
    db.prepare(`INSERT OR REPLACE INTO colors (content_hash, palette, grids, times) VALUES (?, ?, ?, ?)`).run(
        hash,
        c ? Buffer.from(paletteToBytes(c.palette)) : null,
        grids,
        c ? JSON.stringify(c.times.map((t) => Math.round(t * 100) / 100)) : null,
    );
}

// ── The queue ──

let running = false;

interface Job {
    hash: string;
    path: string;
    type: string;
}

function filesToRead(): Job[] {
    const main = peekDb();
    if (!main) return [];
    const rows = main
        .prepare(`SELECT content_hash AS hash, path, media_type AS type FROM files WHERE status = 'active' AND held = 0 ORDER BY id`)
        .all() as Job[];
    const seen = new Set<string>();
    return rows.filter((r) => {
        if (cache.has(r.hash) || seen.has(r.hash)) return false;
        seen.add(r.hash);
        return true;
    });
}

async function readOne(root: string, job: Job): Promise<FileColors | null> {
    let c: FileColors | null = null;
    try {
        c = await readColors(root, job);
    } catch (err) {
        console.error(`Colors: ${job.path}:`, err);
    }
    // Another library meanwhile: not this one's.
    if (library.rootPath !== root || dbRoot !== root) return c;
    save(job.hash, c);
    return c;
}

async function pump(): Promise<void> {
    if (running) return;
    running = true;
    try {
        for (;;) {
            const root = library.rootPath;
            if (!root || !openColors(root)) break;
            const jobs = filesToRead();
            if (jobs.length === 0) break;
            for (const job of jobs) {
                if (library.rootPath !== root) break;
                if (cache.has(job.hash)) continue;
                await readOne(root, job);
            }
        }
    } catch (err) {
        console.error("Colors:", err);
    } finally {
        running = false;
    }
}

/** A library opened or files changed: read what's new. */
export function colorsLibraryChanged(): void {
    if (library.rootPath && library.rootPath !== dbRoot) {
        child?.kill();
        openColors(library.rootPath);
    }
    void pump();
}

// ── Find similar ──

export interface ColorRanking {
    order: number[];
    moments: Record<number, number>;
    /** Of the candidates, how many aren't read yet (at the end). */
    unread: number;
    error?: string;
}

async function similarByColor(fileId: number, mode: ColorMode, candidates: number[] | null): Promise<ColorRanking> {
    const root = library.rootPath;
    const main = peekDb();
    if (!root || !main || !openColors(root)) return { order: candidates ?? [], moments: {}, unread: 0, error: "No library open" };
    type Row = { id: number; hash: string; path: string; type: string; rotation: number };
    const target = main
        .prepare(`SELECT id, content_hash AS hash, path, media_type AS type, rotation FROM files WHERE id = ?`)
        .get(fileId) as Row | undefined;
    if (!target) return { order: candidates ?? [], moments: {}, unread: 0, error: "The file is gone" };
    // Not read yet: read now, ahead of the queue.
    let mine = cache.get(target.hash);
    if (mine === undefined) mine = await readOne(root, target);
    if (!mine) return { order: candidates ?? [], moments: {}, unread: 0, error: "Its colors couldn't be read" };
    let rows = main
        .prepare(`SELECT id, content_hash AS hash, rotation FROM files WHERE status = 'active' AND held = 0`)
        .all() as { id: number; hash: string; rotation: number }[];
    if (candidates) {
        const want = new Set(candidates);
        rows = rows.filter((r) => want.has(r.id));
    }
    const list = rows.map((r) => ({ id: r.id, rotation: r.rotation, colors: cache.get(r.hash) ?? null }));
    const ranked = rankByColor({ colors: mine, rotation: target.rotation }, list, mode);
    // The file itself at the top, whatever its turn.
    const order = [fileId, ...ranked.order.filter((id) => id !== fileId)];
    const unread = rows.filter((r) => !cache.has(r.hash)).length;
    return { order, moments: ranked.moments, unread };
}

export function initColors(): void {
    setInterval(() => {
        if (!running) colorsLibraryChanged();
    }, 20_000).unref();
    ipcMain.handle("colors:similar", (_e, fileId: number, mode: string, candidates: number[] | null) =>
        similarByColor(Number(fileId), mode === "layout" ? "layout" : "palette", Array.isArray(candidates) ? candidates : null),
    );
    // Quitting: no ffmpeg left running.
    app.on("before-quit", () => child?.kill());
}
