// main/errorLog.ts
// Errors written down for later: the page's (a crash, with what led up to
// it) and the app's own processes stopping. One file in the app's data
// folder, logs/errors.log, kept under a size (oldest dropped).

import { app, ipcMain } from "electron";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "fs";
import path from "path";

const MAX_BYTES = 2 * 1024 * 1024;
const KEEP_BYTES = 1024 * 1024;

export function errorLogPath(): string {
    return path.join(app.getPath("userData"), "logs", "errors.log");
}

/** Appends an entry (stamped with the time and the app's version). */
export function logError(text: string): void {
    const file = errorLogPath();
    try {
        mkdirSync(path.dirname(file), { recursive: true });
        appendFileSync(file, `\n=== ${new Date().toISOString()} · Sift ${app.getVersion()}\n${text}\n`);
        trim(file);
    } catch (err) {
        console.error("Couldn't write the error log:", err);
    }
}

/** Over the limit: keeps the newest part, from an entry's start. */
export function trim(file: string, max = MAX_BYTES, keep = KEEP_BYTES): void {
    if (statSync(file).size <= max) return;
    const text = readFileSync(file, "utf8");
    const tail = text.slice(text.length - keep);
    const at = tail.indexOf("\n=== ");
    writeFileSync(file, at >= 0 ? tail.slice(at) : tail);
}

export function registerErrorLog(): void {
    ipcMain.on("log-error", (_event, text: unknown) => {
        if (typeof text === "string") logError(text.slice(0, 200_000));
    });
}
