import { BrowserWindow, ipcMain } from "electron";
import path from "path";
import { deleteExportRow, getExportById, getExports } from "../db";
import { cancelJob, listJobs, startExport } from "../exports";
import { existsSync } from "fs";
import fs from "fs/promises";
import { beginStep, holdingPath } from "../undo";
import { library } from "./context";

// Exports: listing, running and deleting edited copies.

export function registerExportsHandlers(): void {
    // ── Exports ──
    ipcMain.handle("exports:list", () => getExports());
    ipcMain.handle("exports:jobs", () => listJobs());
    ipcMain.handle("exports:start", (_event, fileId: number) => startExport(fileId));
    ipcMain.handle("exports:cancel", (_event, jobId: number) => cancelJob(jobId));
    // Deleting an export: into the holding folder (⌘Z puts it back), to the
    // Trash once it leaves the history.
    ipcMain.handle("exports:delete", async (_event, ids: number[]) => {
        if (!library.rootPath) throw new Error("No library open");
        const root = library.rootPath;
        const rows = ids.map((id) => getExportById(id)).filter((r): r is NonNullable<typeof r> => !!r);
        if (rows.length === 0) return;
        const step = beginStep(rows.length === 1 ? `Deleted export ${rows[0].filename}` : `Deleted ${rows.length} exports`);
        for (const row of rows) {
            const abs = path.join(root, row.path);
            if (existsSync(abs)) {
                const held = await holdingPath(row.filename);
                await fs.rename(abs, held);
                step.disk({ kind: "move", from: abs, to: held });
            }
            step.db(() => deleteExportRow(row.id));
        }
        step.commit();
        BrowserWindow.getAllWindows()[0]?.webContents.send("exports:changed");
    });
}
