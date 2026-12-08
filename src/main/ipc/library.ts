import { BrowserWindow, app, dialog, ipcMain, shell } from "electron";
import { getMissingFiles } from "../db";
import { unwatchAll, watchFolder } from "../watcher";
import { clearHistory, flushHolding, hasHeldFiles } from "../undo";
import { loadSavedRootPath, loadSettings, saveRootPath, saveSettings } from "../config";
import { modelLibraryChanged } from "../model";
import { loudnessLibraryChanged } from "../loudness";
import { measurersLibraryChanged } from "../measurers";
import { forgetUndoRoot, library, openLibraryDb, scanLibrary } from "./context";

// Choosing and opening a library, app-level bits (settings, links,
// Finder, full screen), and flushing held files on quit.

export function registerLibraryHandlers(): void {
    ipcMain.handle("select-root-folder", async () => {
        const result = await dialog.showOpenDialog({
            properties: ["openDirectory"],
            title: "Choose your media library folder",
        });
        if (result.canceled || result.filePaths.length === 0) return null;
        return result.filePaths[0];
    });

    ipcMain.handle("open-library", async (_event, folderPath: string) => {
        const win = BrowserWindow.getAllWindows()[0];

        // Switching libraries: stop watching the old one first, or its events
        // would be written into the new library's database.
        if (library.rootPath && library.rootPath !== folderPath) await unwatchAll();

        if (library.rootPath && library.rootPath !== folderPath) {
            clearHistory();
            void flushHolding(library.rootPath);
            forgetUndoRoot();
        }
        library.rootPath = folderPath;
        saveRootPath(folderPath);
        openLibraryDb(folderPath);
        const result = await scanLibrary(folderPath, win);

        // Tell renderer about any missing files (trashed, moved externally, etc.)
        const missing = getMissingFiles();
        for (const file of missing) {
            win?.webContents.send("media:removed", { relativePath: file.path });
        }

        if (win) watchFolder(folderPath, win);
        // New or changed files since last time: the Model reads them.
        try {
            modelLibraryChanged();
        } catch (err) {
            console.error("Model:", err);
        }
        loudnessLibraryChanged();
        measurersLibraryChanged();

        return result;
    });

    // And clean up on quit. Held files (undo) go to the Trash first.
    let flushedOnQuit = false;
    app.on("before-quit", (event) => {
        unwatchAll();
        const root = library.rootPath;
        if (flushedOnQuit || !root || !hasHeldFiles(root)) return;
        event.preventDefault();
        flushedOnQuit = true;
        clearHistory();
        flushHolding(root).finally(() => app.quit());
    });

    ipcMain.handle("get-root-path", () => {
        if (!library.rootPath) {
            library.rootPath = loadSavedRootPath();
            if (library.rootPath) {
                const root = library.rootPath;
                openLibraryDb(root);
                const win = BrowserWindow.getAllWindows()[0];
                if (win) {
                    watchFolder(root, win);
                    // The watcher only sees changes from now on. Catch up on
                    // anything that changed while the app was closed, in the
                    // background so the library opens right away.
                    win.webContents.send("library:scan-started");
                    scanLibrary(root, win)
                        .then((result) => {
                            if (library.rootPath !== root || win.isDestroyed()) return;
                            win.webContents.send("library:scanned", result);
                        })
                        .catch((err) => {
                            console.error("Startup scan failed:", err);
                            if (!win.isDestroyed()) {
                                win.webContents.send("library:scanned", null);
                            }
                        });
                }
            }
        }
        return library.rootPath;
    });

    // ── Folders & files ──────────────────────────────────────────────────────

    ipcMain.handle("open-external", (_event, url: string) => {
        shell.openExternal(url);
    });

    ipcMain.handle("show-in-folder", (_event, absolutePath: string) => {
        shell.showItemInFolder(absolutePath);
    });

    // App settings (persisted in config.json). Read synchronously at preload
    // time so the UI starts with saved values instead of flashing defaults.
    ipcMain.on("settings:get-sync", (event) => {
        event.returnValue = loadSettings();
    });
    ipcMain.handle("settings:save", (_event, settings: Record<string, unknown>) => {
        saveSettings(settings);
    });

    // Sweep's full screen: the window's own, so Esc reaches the page
    // (the browser's full screen always takes Esc for itself).
    ipcMain.handle("set-fullscreen", (event, on: boolean) => {
        BrowserWindow.fromWebContents(event.sender)?.setFullScreen(on);
    });
}
