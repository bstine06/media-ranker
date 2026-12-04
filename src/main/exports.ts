// Exports: edited copies of library files (edit.ts), written into the
// Exports folder inside the library (EXPORTS_DIR, skipped by the scanner
// and the watcher). The source file and its edits are left as they are.
//
// An export is a snapshot: it never changes, moves or gets renamed once
// made (other apps may point at it); only the user deletes it. Exporting
// a file whose content and edits match an existing export makes nothing
// new (the caller shows that one).
//
// Exports run in the background, one at a time, in the order asked for.
// The queue goes to the renderer on every change ("exports:jobs"); a
// finished one adds its row and sends "exports:done".

import { BrowserWindow } from "electron";
import { existsSync } from "fs";
import { rename, stat, unlink } from "fs/promises";
import { basename, extname, join } from "path";
import { findExport, getFileById, insertExport, type DbExport } from "./db";
import { editsKey, editPlan, hasEdits, outputExt, writeEdited } from "./edit";
import { ensureDir, generateSizedImage, getThumbnailPath, hashFile } from "./scanner";
import { EXPORTS_REL } from "./libraryDir";

export const EXPORTS_DIR = EXPORTS_REL;

export interface ExportJob {
    id: number;
    fileId: number;
    name: string;
    progress: number | null;
    state: "queued" | "running" | "failed";
    error?: string;
    mediaType: "photo" | "gif" | "video";
    sourceHash: string;
    editsKey: string;
}

let jobs: ExportJob[] = [];
let nextId = 1;
let running: { id: number; abort: AbortController } | null = null;
let root: () => string | null = () => null;
let lastSent = 0;
let sendTimer: ReturnType<typeof setTimeout> | null = null;

export function initExports(rootPath: () => string | null): void {
    root = rootPath;
}

function send(channel: string, data?: unknown): void {
    BrowserWindow.getAllWindows()[0]?.webContents.send(channel, data);
}

/** The queue to the renderer; progress at most ~8 times a second. */
function broadcast(now = false): void {
    const go = () => {
        sendTimer = null;
        lastSent = Date.now();
        send("exports:jobs", jobs);
    };
    if (now) {
        if (sendTimer) clearTimeout(sendTimer);
        go();
        return;
    }
    if (sendTimer) return;
    sendTimer = setTimeout(go, Math.max(0, 125 - (Date.now() - lastSent)));
}

export function listJobs(): ExportJob[] {
    return jobs;
}

/** A free name in the Exports folder (none of the queue's either). */
function freeName(dir: string, stem: string, ext: string): string {
    const taken = (n: string) => existsSync(join(dir, n)) || jobs.some((j) => j.name === n);
    let name = stem + ext;
    for (let n = 2; taken(name); n++) name = `${stem} ${n}${ext}`;
    return name;
}

export type StartResult =
    | { kind: "existing"; export: DbExport }
    | { kind: "queued"; job: ExportJob }
    | { kind: "error"; reason: string };

/** Exports a file with its current edits, or finds the export already made
 *  from them (or already on its way). */
export async function startExport(fileId: number): Promise<StartResult> {
    const rootPath = root();
    if (!rootPath) return { kind: "error", reason: "No library open." };
    const file = getFileById(fileId);
    if (!file) return { kind: "error", reason: "The file is no longer in the library." };
    if (!hasEdits(file)) return { kind: "error", reason: "This file has no edits to export." };
    const key = editsKey(file);
    const existing = findExport(file.id, key);
    if (existing && existsSync(join(rootPath, existing.path))) return { kind: "existing", export: existing };
    const pending = jobs.find((j) => j.fileId === file.id && j.editsKey === key && j.state !== "failed");
    if (pending) return { kind: "queued", job: pending };
    const plan = await editPlan(file, join(rootPath, file.path));
    if (!plan.ok) return { kind: "error", reason: plan.reason };
    // An earlier failure of the same export gives way to this one.
    jobs = jobs.filter((j) => !(j.fileId === file.id && j.editsKey === key));
    const dir = join(rootPath, EXPORTS_DIR);
    ensureDir(dir);
    const job: ExportJob = {
        id: nextId++,
        fileId: file.id,
        name: freeName(dir, basename(file.path, extname(file.path)), outputExt(file)),
        progress: file.media_type === "photo" ? null : 0,
        state: "queued",
        mediaType: file.media_type,
        sourceHash: file.content_hash,
        editsKey: key,
    };
    jobs.push(job);
    broadcast(true);
    void pump();
    return { kind: "queued", job };
}

/** Stops a job (queued or running) or clears a failed one. */
export function cancelJob(id: number): void {
    if (running?.id === id) running.abort.abort();
    jobs = jobs.filter((j) => j.id !== id);
    broadcast(true);
}

/** The library closed or changed: drop the queue. */
export function clearJobs(): void {
    running?.abort.abort();
    jobs = [];
    broadcast(true);
}

async function pump(): Promise<void> {
    if (running) return;
    const job = jobs.find((j) => j.state === "queued");
    if (!job) return;
    const rootPath = root();
    if (!rootPath) return;
    const abort = new AbortController();
    running = { id: job.id, abort };
    job.state = "running";
    broadcast(true);
    const dir = join(rootPath, EXPORTS_DIR);
    const partial = join(dir, `.partial-${job.id}${extname(job.name)}`);
    try {
        const file = getFileById(job.fileId);
        if (!file) throw new Error("The file is no longer in the library.");
        // The edits may have changed since it was queued: it's made from
        // what they were then only if they're still the same.
        if (editsKey(file) !== job.editsKey) throw new Error("The file's edits changed before it started.");
        await writeEdited(file, join(rootPath, file.path), partial, {
            signal: abort.signal,
            onProgress: (p) => {
                job.progress = p;
                broadcast();
            },
        });
        if (abort.signal.aborted) throw new Error("Cancelled");
        const out = join(dir, job.name);
        // The name was free when queued; something may have taken it since.
        let finalName = job.name;
        if (existsSync(out)) {
            const ext = extname(job.name);
            const stem = basename(job.name, ext);
            const taken = (n: string) => existsSync(join(dir, n)) || jobs.some((j) => j.id !== job.id && j.name === n);
            for (let n = 2; taken(finalName); n++) finalName = `${stem} ${n}${ext}`;
        }
        const finalPath = join(dir, finalName);
        await rename(partial, finalPath);
        const [hash, st] = await Promise.all([hashFile(finalPath), stat(finalPath)]);
        await generateSizedImage(finalPath, getThumbnailPath(rootPath, hash), 400, file.media_type).catch(() => {});
        const row = insertExport({
            source_id: file.id,
            source_name: file.filename,
            path: `${EXPORTS_DIR}/${finalName}`,
            filename: finalName,
            media_type: file.media_type,
            content_hash: hash,
            size: st.size,
            edits_key: job.editsKey,
        });
        jobs = jobs.filter((j) => j.id !== job.id);
        send("exports:done", { export: row });
    } catch (err) {
        await unlink(partial).catch(() => {});
        if (!abort.signal.aborted && jobs.some((j) => j.id === job.id)) {
            job.state = "failed";
            job.error = String((err as Error)?.message ?? err);
            console.error(`Export of ${job.name} failed:`, err);
        } else {
            jobs = jobs.filter((j) => j.id !== job.id);
        }
    } finally {
        running = null;
        broadcast(true);
        void pump();
    }
}
