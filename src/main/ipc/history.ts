import { BrowserWindow, ipcMain } from "electron";
import { getFileById } from "../db";
import {
    type FilterState,
    historyList,
    recordSelection,
    recordState,
    redo as redoHistory,
    undo as undoHistory,
} from "../undo";
import { picksChanged } from "../scores";

// The undo history: list, undo, redo, and view-state steps.

export function registerHistoryHandlers(): void {
    // ── Undo history ──
    ipcMain.handle("history:list", () => historyList());
    // The result goes to every view (toast, refetching, Compare's pair).
    const applied = (res: Awaited<ReturnType<typeof undoHistory>>) => {
        if (!res) return null;
        const win = BrowserWindow.getAllWindows()[0];
        win?.webContents.send("history:applied", res);
        win?.webContents.send("ranks:changed");
        if (res.meta?.kind !== "filter" && res.meta?.kind !== "selection") picksChanged();
        // A rotation setting changed back: views swap in the fresh record.
        if (res.meta?.kind === "turn") {
            const file = getFileById(res.meta.fileId);
            if (file) win?.webContents.send("media:updated", { relativePath: file.path, file });
        }
        return res;
    };
    ipcMain.handle("history:undo", async () => applied(await undoHistory()));
    ipcMain.handle("history:redo", async () => applied(await redoHistory()));
    // View-state steps: the tag filter, the collection selection.
    ipcMain.handle(
        "history:record-filter",
        (_event, label: string, before: FilterState, after: FilterState) =>
            recordState(String(label), { kind: "filter", before, after }),
    );
    ipcMain.handle("history:record-selection", (_event, before: string[], after: string[]) =>
        recordSelection(before, after),
    );
}
