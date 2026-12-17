// Our own data folder, before anything asks for it.
import "./useDataDir";
import { BrowserWindow, Menu, app, nativeImage, protocol, shell } from "electron";
import path, { join } from "path";
import { is } from "@electron-toolkit/utils";
import { closeDb } from "./db";
import { initExports } from "./exports";
import { getMimeType, isBrowserNative } from "./formats";
import { getDisplayCopy } from "./displayCopy";
import { getSmallCopy } from "./smallCopy";
import { initMeasurers } from "./measurers";
import { createReadStream, existsSync, statSync } from "fs";
import { previousVersionPath } from "./previousVersion";
import { initModel } from "./model";
import { logError, registerErrorLog } from "./errorLog";
import { library } from "./ipc/context";
import { registerLibraryHandlers } from "./ipc/library";
import { registerHistoryHandlers } from "./ipc/history";
import { registerFoldersHandlers } from "./ipc/folders";
import { registerCollectionsHandlers } from "./ipc/collections";
import { registerFolderRulesHandlers } from "./ipc/folderRules";
import { registerFilesHandlers } from "./ipc/files";
import { registerExportsHandlers } from "./ipc/exports";
import { registerTagsHandlers } from "./ipc/tags";
import { registerNoesHandlers } from "./ipc/noes";
import { registerPassHandlers } from "./ipc/pass";
import { registerFiltersHandlers } from "./ipc/filters";
import { registerSweepHandlers } from "./ipc/sweep";
import { registerCompareHandlers } from "./ipc/compare";
import { registerSubfoldersHandlers } from "./ipc/subfolders";
import { registerTasteHandlers } from "./ipc/taste";
import { commitCurrentFilter } from "./filters";

function registerIpcHandlers(): void {
    registerErrorLog();
    initExports(() => library.rootPath);
    registerLibraryHandlers();
    registerHistoryHandlers();
    registerFoldersHandlers();
    registerCollectionsHandlers();
    registerFolderRulesHandlers();
    registerFilesHandlers();
    registerExportsHandlers();
    registerTagsHandlers();
    registerNoesHandlers();
    registerPassHandlers();
    registerFiltersHandlers();
    registerSweepHandlers();
    registerCompareHandlers();
    registerSubfoldersHandlers();
    registerTasteHandlers();
}


// The standard menus, except Edit's Undo/Redo: the page decides whether
// ⌘Z undoes typing (in a text field) or the app's history.
function setAppMenu(): void {
    const toPage = (action: "undo" | "redo") => () =>
        BrowserWindow.getAllWindows()[0]?.webContents.send("history:key", action);
    Menu.setApplicationMenu(
        Menu.buildFromTemplate([
            ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
            { role: "fileMenu" },
            {
                label: "Edit",
                submenu: [
                    { label: "Undo", accelerator: "CmdOrCtrl+Z", click: toPage("undo") },
                    { label: "Redo", accelerator: "Shift+CmdOrCtrl+Z", click: toPage("redo") },
                    { type: "separator" },
                    { role: "cut" },
                    { role: "copy" },
                    { role: "paste" },
                    { role: "pasteAndMatchStyle" },
                    { role: "delete" },
                    { role: "selectAll" },
                ],
            },
            { role: "viewMenu" },
            { role: "windowMenu" },
        ]),
    );
}

function createWindow(): void {
    const mainWindow = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 900,
        minHeight: 600,
        show: false,
        titleBarStyle: "hiddenInset",
        webPreferences: {
            preload: join(__dirname, "../preload/index.js"),
            sandbox: false,
        },
    });

    mainWindow.on("ready-to-show", () => {
        mainWindow.show();
    });

    mainWindow.on("enter-full-screen", () => {
        mainWindow.webContents.send("fullscreen-status", true);
    });

    mainWindow.on("leave-full-screen", () => {
        mainWindow.webContents.send("fullscreen-status", false);
    });

    // Dropping a file anywhere that doesn't handle drops would otherwise
    // navigate the whole window to that file. Only allow navigating to the
    // app's own page.
    mainWindow.webContents.on("will-navigate", (event, url) => {
        const strip = (u: string) => u.split("#")[0].split("?")[0];
        if (
            url.startsWith("file:") &&
            strip(url) !== strip(mainWindow.webContents.getURL())
        ) {
            event.preventDefault();
        }
    });

    mainWindow.webContents.setWindowOpenHandler((details) => {
        shell.openExternal(details.url);
        return { action: "deny" };
    });

    if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
        mainWindow.loadURL(process.env["ELECTRON_RENDERER_URL"]);
    } else {
        mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
    }
}

/**
 * A file as a web stream for protocol responses. Handing a Node stream to
 * Response lets undici close it after the page has already cancelled the
 * request (a video swapped out mid-load, e.g. after rotating), which
 * throws "ReadableStream is already closed" in the main process. Here a
 * cancel stops the read, and nothing is enqueued or closed after that.
 */
function fileStream(
    filePath: string,
    range?: { start: number; end: number },
): ReadableStream<Uint8Array> {
    let file: ReturnType<typeof createReadStream> | null = null;
    let finished = false;
    return new ReadableStream<Uint8Array>({
        start(controller) {
            file = createReadStream(filePath, range);
            file.on("data", (chunk) => {
                if (finished) return;
                controller.enqueue(chunk as Buffer);
                // Backpressure: wait for pull() before reading more.
                if ((controller.desiredSize ?? 1) <= 0) file?.pause();
            });
            file.on("end", () => {
                if (finished) return;
                finished = true;
                controller.close();
            });
            file.on("error", (err) => {
                if (finished) return;
                finished = true;
                controller.error(err);
            });
        },
        pull() {
            file?.resume();
        },
        cancel() {
            finished = true;
            file?.destroy();
        },
    });
}

// media:// serves the library's files. Registered as a privileged scheme
// (before the app is ready) so Web Audio can read videos' sound: without
// CORS support, a video routed through Web Audio plays silence. stream:
// keeps range requests (seeking) working for video.
protocol.registerSchemesAsPrivileged([
    {
        scheme: "media",
        privileges: {
            standard: true,
            secure: true,
            supportFetchAPI: true,
            stream: true,
            corsEnabled: true,
        },
    },
]);

// Any page may read media:// responses (the app's own pages only; it's a
// local scheme), so <video crossOrigin> can feed Web Audio.
const CORS_HEADERS = { "Access-Control-Allow-Origin": "*" };

// A process of the app's that stops (the graphics one going makes every
// picture go black while the app stays up): written down, so it can be told
// apart from other blackouts.
app.on("child-process-gone", (_event, details) => {
    const text = `A ${details.type} process stopped: ${details.reason} (exit code ${details.exitCode})`;
    console.error(text);
    // (Not the ones the app ends itself: the Model's helpers are killed
    // after each job.)
    if (details.reason !== "clean-exit" && details.reason !== "killed") logError(text);
});
app.on("render-process-gone", (_event, _contents, details) => {
    const text = `The window's page stopped: ${details.reason} (exit code ${details.exitCode})`;
    console.error(text);
    logError(text);
});

app.whenReady().then(() => {
    // npm run dev runs the stock Electron app: give the Dock the app's own
    // icon (the built app carries it in its bundle, build/icon.icns).
    if (!app.isPackaged && process.platform === "darwin") {
        const icon = nativeImage.createFromPath(join(__dirname, "../../build/icon.png"));
        if (!icon.isEmpty()) app.dock.setIcon(icon);
    }
    protocol.handle("media", async (request) => {
        // Drop any ?query: it only versions the URL (so a baked or replaced
        // file isn't served from cache), it isn't part of the path.
        const [url, query = ""] = request.url.replace("media://local", "").split("?");
        let filePath = decodeURIComponent(url);
        // An older version of a baked video, still being streamed by the
        // player it's handing over from: serve those bytes, not the new file.
        const version = new URLSearchParams(query).get("v");
        if (library.rootPath && version && /^[0-9a-f]+$/i.test(version)) {
            const previous = previousVersionPath(library.rootPath, version, path.extname(filePath));
            if (existsSync(previous)) filePath = previous;
        }
        let contentType = getMimeType(path.extname(filePath));

        try {
            // A lane's tile (&small): a large picture's smaller copy, if it has one.
            const small =
                library.rootPath && version && /^[0-9a-f]+$/i.test(version) && new URLSearchParams(query).has("small")
                    ? await getSmallCopy(library.rootPath, filePath, version)
                    : null;
            if (small) {
                filePath = small;
                contentType = "image/jpeg";
            } else if (!isBrowserNative(path.extname(filePath))) {
                // Formats Chromium can't decode are served as a JPEG copy.
                filePath = await getDisplayCopy(filePath);
                contentType = "image/jpeg";
            }
            const stat = statSync(filePath);
            const fileSize = stat.size;
            const rangeHeader = request.headers.get("range");

            if (rangeHeader) {
                const parts = rangeHeader.replace(/bytes=/, "").split("-");
                const start = parseInt(parts[0], 10);
                const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
                const chunkSize = end - start + 1;

                return new Response(fileStream(filePath, { start, end }), {
                    status: 206,
                    headers: {
                        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
                        "Accept-Ranges": "bytes",
                        "Content-Length": String(chunkSize),
                        "Content-Type": contentType,
                        ...CORS_HEADERS,
                    },
                });
            } else {
                return new Response(fileStream(filePath), {
                    status: 200,
                    headers: {
                        "Content-Length": String(fileSize),
                        "Content-Type": contentType,
                        "Accept-Ranges": "bytes",
                        ...CORS_HEADERS,
                    },
                });
            }
        } catch (err) {
            console.error("protocol error:", err);
            return new Response("Not found", { status: 404, headers: CORS_HEADERS });
        }
    });

    registerIpcHandlers();
    initModel();
    initMeasurers();
    setAppMenu();
    createWindow();

    app.on("activate", () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

// On macOS the app outlives its window (reopened from the Dock), so the
// database stays open until the app actually quits.
app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
});
app.on("will-quit", () => {
    // A filter on screen that wasn't used yet still goes in Recent.
    commitCurrentFilter();
    closeDb();
});
