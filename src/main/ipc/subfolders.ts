import { BrowserWindow, ipcMain } from "electron";
import { ignoredPaths } from "../watcher";
import { flattenCollection, keepSubfolders, subfolderReports } from "../flatten";
import { library } from "./context";

// Subfolders inside collections: what's there, keeping them, flattening
// (see flatten.ts).

export function registerSubfoldersHandlers(): void {
    ipcMain.handle("subfolders:reports", () => (library.rootPath ? subfolderReports(library.rootPath) : []));
    ipcMain.handle("subfolders:keep", (_event, folder: string, keep: boolean) => keepSubfolders(folder, keep));
    ipcMain.handle("subfolders:flatten", async (_event, folder: string, tags: Record<string, string | null>) => {
        if (!library.rootPath) return { moved: 0, renamed: 0, tagged: 0, errors: ["No library open."] };
        const win = BrowserWindow.getAllWindows()[0];
        return flattenCollection(library.rootPath, folder, tags ?? {}, {
            ignore: (paths) => {
                for (const p of paths) ignoredPaths.add(p);
                // chokidar reports events after the rename returns.
                setTimeout(() => paths.forEach((p) => ignoredPaths.delete(p)), 1500);
            },
            renamed: (file, oldRel, newRel) =>
                win?.webContents.send("media:renamed", {
                    oldRelativePath: oldRel,
                    relativePath: newRel,
                    hash: file.content_hash,
                    mediaType: file.media_type,
                }),
        });
    });
}
