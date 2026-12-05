import { BrowserWindow, ipcMain } from "electron";
import { type PoolFilter } from "../elo";
import { validateFilter } from "../tagFilter";
import { addSweepSkips, getSweepFile, heartFile, heartQueue } from "../hearts";
import { record } from "../undo";
import { fileLabel, pool } from "./context";

// Sweep's feed and skips, and hearts.

export function registerSweepHandlers(): void {
    ipcMain.handle(
        "get-sweep-file",
        (_event, folderPrefixes: string[] | null, filter: unknown, excludeIds: number[] = [], plain = false) =>
            getSweepFile(folderPrefixes, validateFilter(filter), excludeIds, !!plain),
    );
    ipcMain.handle("add-sweep-skips", (_event, entries: { fileId: number; weight: number }[]) =>
        addSweepSkips(Array.isArray(entries) ? entries : []),
    );
    // One undo step per heart that changed something.
    ipcMain.handle("heart-file", (_event, fileId: number) => {
        const changed = record(
            (did: boolean) => (did ? `Sent ${fileLabel(fileId)} to Compare` : null),
            () => heartFile(Number(fileId)),
            { kind: "heart", fileId: Number(fileId) },
        );
        if (changed) BrowserWindow.getAllWindows()[0]?.webContents.send("hearts:changed");
        return changed;
    });
    // The hearted files in a Compare pool still waiting to be placed.
    ipcMain.handle("get-heart-queue", (_event, from: PoolFilter) => {
        const p = pool(from);
        return heartQueue(p.folderPrefixes, p.filter).map((q) => q.file.id);
    });

    // -- Comparisons
}
