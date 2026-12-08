// main/loudness.ts
// Loudness normalization: each video's loudness (integrated LUFS, EBU R128,
// measured by ffmpeg), so the players can turn quiet files up and loud ones
// down to one level (the renderer's lib/loudness). Measured in the
// background, one file at a time, only while the setting is on.
//
// Kept in the library's `loudness` table by content hash: a moved or renamed
// file keeps its value, an edited one (a new hash) is measured again. A
// video with no sound, or one ffmpeg can't read, is stored as null: played
// at its own level, and not tried again.

import { BrowserWindow, ipcMain } from "electron";
import { type ChildProcess, execFile } from "child_process";
import path from "path";
import { peekDb } from "./db/connection";
import { ffmpegBin } from "./imageConvert";
import { library } from "./ipc/context";

export interface LoudnessStatus {
    /** The setting: measuring runs only while on. */
    on: boolean;
    /** Videos in the library, and how many of them are measured. */
    total: number;
    done: number;
    /** The open library (the renderer reloads its values on a change). */
    root: string | null;
}

let on = false;
let running = false;
let child: ChildProcess | null = null;
let lastRoot: string | null = null;

const COUNT_SQL = `
    SELECT COUNT(*) AS total, COUNT(l.content_hash) AS done
    FROM files f LEFT JOIN loudness l ON l.content_hash = f.content_hash
    WHERE f.status = 'active' AND f.media_type = 'video'`;
const NEXT_SQL = `
    SELECT f.content_hash AS hash, f.path AS path
    FROM files f LEFT JOIN loudness l ON l.content_hash = f.content_hash
    WHERE f.status = 'active' AND f.media_type = 'video' AND l.content_hash IS NULL
    ORDER BY f.id LIMIT 1`;

export function getLoudnessStatus(): LoudnessStatus {
    const db = peekDb();
    const root = library.rootPath;
    if (!db || !root) return { on, total: 0, done: 0, root };
    const c = db.prepare(COUNT_SQL).get() as { total: number; done: number };
    return { on, total: c.total, done: c.done, root };
}

/** Every measured value (null: measured, no level to go by). */
function allLoudness(): Record<string, number | null> {
    const db = peekDb();
    if (!db) return {};
    const out: Record<string, number | null> = {};
    for (const r of db.prepare(`SELECT content_hash, lufs FROM loudness`).all() as { content_hash: string; lufs: number | null }[]) {
        out[r.content_hash] = r.lufs;
    }
    return out;
}

const send = (channel: string, payload: unknown): void => {
    BrowserWindow.getAllWindows()[0]?.webContents.send(channel, payload);
};
const sendStatus = (): void => send("loudness:status", getLoudnessStatus());

/** The integrated loudness in ffmpeg's ebur128 summary; null: no sound. */
export function parseLoudness(stderr: string): number | null {
    const summary = stderr.lastIndexOf("Integrated loudness:");
    if (summary < 0) return null;
    const m = /I:\s+(-?[\d.]+|-inf)\s+LUFS/.exec(stderr.slice(summary));
    if (!m || m[1] === "-inf") return null;
    const v = Number(m[1]);
    return Number.isFinite(v) ? v : null;
}

function measure(abs: string): Promise<number | null> {
    return new Promise((resolve) => {
        // -map 0:a:0: the first sound track only (none: an error, so null).
        const args = ["-hide_banner", "-nostats", "-i", abs, "-map", "0:a:0", "-af", "ebur128=framelog=quiet", "-f", "null", "-"];
        child = execFile(ffmpegBin(), args, { maxBuffer: 8 * 1024 * 1024, timeout: 10 * 60_000 }, (_err, _out, stderr) => {
            child = null;
            resolve(parseLoudness(String(stderr)));
        });
    });
}

/** Measures what's missing, one file at a time, while on and a library is open. */
async function pump(): Promise<void> {
    if (running) return;
    running = true;
    try {
        while (on) {
            const db = peekDb();
            const root = library.rootPath;
            if (!db || !root) break;
            const next = db.prepare(NEXT_SQL).get() as { hash: string; path: string } | undefined;
            if (!next) break;
            const lufs = await measure(path.join(root, next.path));
            // Switched off, or another library opened, meanwhile: not this one's.
            if (!on || library.rootPath !== root || peekDb() !== db) continue;
            db.prepare(`INSERT OR REPLACE INTO loudness (content_hash, lufs) VALUES (?, ?)`).run(next.hash, lufs);
            send("loudness:measured", { hash: next.hash, lufs });
            sendStatus();
        }
    } catch (err) {
        console.error("Loudness:", err);
    } finally {
        running = false;
    }
}

/** Something may have changed (a library opened, files added): carry on. */
export function loudnessLibraryChanged(): void {
    if (library.rootPath !== lastRoot) {
        lastRoot = library.rootPath;
        // Files gone from the index (edited: a new hash) take theirs along.
        try {
            peekDb()?.exec(`DELETE FROM loudness WHERE content_hash NOT IN (SELECT content_hash FROM files)`);
        } catch (err) {
            console.error("Loudness:", err);
        }
        sendStatus();
    }
    if (on) void pump();
}

function setOn(next: boolean): void {
    on = next;
    if (!on) child?.kill();
    sendStatus();
    if (on) void pump();
}

export function initLoudness(): void {
    // Rechecks now and then for new files (cheap: one query).
    setInterval(() => {
        if (!on || running) return;
        loudnessLibraryChanged();
        const s = getLoudnessStatus();
        if (s.done < s.total) void pump();
    }, 20_000).unref();
    ipcMain.handle("loudness:status", () => getLoudnessStatus());
    ipcMain.handle("loudness:all", () => allLoudness());
    ipcMain.handle("loudness:set-on", (_e, next: boolean) => setOn(!!next));
}
