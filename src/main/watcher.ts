// main/watcher.ts
import chokidar, { FSWatcher } from "chokidar";
import { join, relative, extname, basename, dirname } from "path";
import { statSync, existsSync } from "fs";
import { BrowserWindow } from "electron";
import {
    upsertFile,
    getFilesByPathPrefix,
    renameFolderPaths,
    markFileMissing,
    getFileByPathAny,
    getFileByHashAny,
    setFileStatus,
    getFolderByPath,
    upsertFolder,
    renameFolderPath,
    updateFileFolderAndPath,
    normalizeFolderIds,
    dropTagsCoveredByInheritance,
    setLiveExt,
    getDb,
    type DbFile,
} from "./db";
import { clipPathOf, isLiveClipExt, isLivePhotoExt, partnerOf } from "./livePhoto";
import { holdIfAsked } from "./held";
import {
    generateSizedImage,
    getMediaType,
    ensureDir,
    hashFile,
    type MediaType,
} from "./scanner";
import { saveRootPath, INTERNAL_NAMES } from "./config";
import { unlink } from "fs/promises";
import { thumbDir as thumbDirOf } from "./libraryDir";
import { dropSmallCopy } from "./smallCopy";

/** Folders the app is renaming itself: the watcher skips the rename
 *  events those cause (see rename-folder). */
export const pendingAppRenames = new Set<string>();

const RENAME_WINDOW_MS = 2000;

// "cats" is a library folder (a collection); "cats/kittens" is storage in it.
const isTopLevel = (relativeDir: string): boolean =>
    !/[\\/]/.test(relativeDir);
const watchers = new Map<string, FSWatcher>();

export const ignoredPaths = new Set<string>();

// Always grab the current, live window rather than closing over a reference
// that may later point to a destroyed BrowserWindow (e.g. after the window
// is closed and recreated via app.on("activate") on macOS).
function getActiveWindow(): BrowserWindow | null {
    const win = BrowserWindow.getAllWindows()[0];
    return win && !win.isDestroyed() ? win : null;
}

// Pending unlinks: hash -> { relativePath, timer }
// Populated when unlink fires first (Windows / Linux ordering)
const pendingUnlinks = new Map<
    string,
    {
        relativePath: string;
        timer: ReturnType<typeof setTimeout>;
    }
>();

// Pending adds: hash -> { relativePath, filename, mtime, mediaType, timer }
// Populated when add fires first (macOS ordering)
const pendingAdds = new Map<
    string,
    {
        relativePath: string;
        filename: string;
        mtime: number;
        mediaType: "photo" | "gif" | "video";
        timer: ReturnType<typeof setTimeout>;
    }
>();

// Pending folder unlinks: oldRelativeDir -> timer
// Populated when unlinkDir fires first (Windows / Linux ordering)
const pendingDirUnlinks = new Map<
    string,
    {
        timer: ReturnType<typeof setTimeout>;
    }
>();

// Pending folder adds: dirName -> { newRelativeDir, timer }
// Populated when addDir fires first (macOS ordering)
const pendingDirAdds = new Map<
    string,
    {
        newRelativeDir: string;
        timer: ReturnType<typeof setTimeout>;
    }
>();

async function waitUntilFileStable(
    filePath: string,
    intervalMs = 200,
    maxWaitMs = 300_000,
): Promise<void> {
    let lastSize = -1;
    let waited = 0;
    while (waited < maxWaitMs) {
        await new Promise((r) => setTimeout(r, intervalMs));
        waited += intervalMs;
        try {
            const { size } = statSync(filePath);
            if (size === lastSize && size > 0) return;
            lastSize = size;
        } catch {
            // file might not be visible yet, keep waiting
        }
    }
    throw new Error(`File never stabilized: ${filePath}`);
}

// Added files waiting out their debounce, and ones being checked (waiting
// to stop changing, being hashed) right now.
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
let addsInFlight = 0;

/** Something seen on disk isn't in the database yet: an added file still
 *  being hashed, or a remove/add waiting for its other half (a rename). */
export function watcherBusy(): boolean {
    return (
        debounceTimers.size > 0 ||
        addsInFlight > 0 ||
        pendingUnlinks.size > 0 ||
        pendingAdds.size > 0 ||
        pendingDirUnlinks.size > 0 ||
        pendingDirAdds.size > 0
    );
}

/** Waits until the watcher has caught up (see watcherBusy), at most
 *  `timeoutMs`. `onSlow` runs once if that takes more than a moment.
 *  Resolves true if it caught up. */
export async function waitForWatcher(timeoutMs: number, onSlow: () => void): Promise<boolean> {
    const start = Date.now();
    let told = false;
    while (watcherBusy()) {
        const waited = Date.now() - start;
        if (waited >= timeoutMs) return false;
        if (!told && waited >= 400) {
            told = true;
            onSlow();
        }
        await new Promise((r) => setTimeout(r, 100));
    }
    return true;
}

export function watchFolder(rootPath: string, _win: BrowserWindow): void {
    if (watchers.has(rootPath)) return;

    const thumbDir = thumbDirOf(rootPath);
    ensureDir(thumbDir);

    // Folders are top-level, as in the scanner and in-app moves: a file
    // anywhere under "cats/" belongs to "cats". null = library root.
    function topFolderId(relativePath: string): number | null {
        const parts = relativePath.split(/[\\/]/);
        if (parts.length < 2) return null;
        const top = parts[0];
        return (getFolderByPath(top) ?? upsertFolder(top, top)).id;
    }

    // A tracked file moved on disk (Finder, another app): point the record at
    // the new path and file it under the folder it's in now, the same as
    // moving it inside the app. It inherits that folder's tags (see db.ts).
    function commitFileMove(
        record: DbFile,
        relativePath: string,
        mtime: number,
    ): void {
        const folderId = topFolderId(relativePath);
        updateFileFolderAndPath(
            record.content_hash,
            relativePath,
            basename(relativePath),
            mtime,
            folderId,
        );
    }

    // A file's thumbnail is deleted when it goes missing, so one coming back
    // (restored from the Trash, moved back in) needs it rebuilt. No-op when
    // the thumbnail is still there.
    async function ensureThumbnail(
        filePath: string,
        hash: string,
        mediaType: MediaType,
    ): Promise<void> {
        await generateSizedImage(
            filePath,
            join(thumbDir, `${hash}.jpg`),
            400,
            mediaType,
        ).catch((err) => console.warn("Thumbnail failed for", filePath, err));
    }

    // Rewrites all DB records under oldRelativeDir to newRelativeDir and
    // emits media:renamed for each affected file.
    function commitFolderRename(
        oldRelativeDir: string,
        newRelativeDir: string,
    ): void {
        const affected = getFilesByPathPrefix(oldRelativeDir); // fetch before rewriting
        renameFolderPaths(oldRelativeDir, newRelativeDir); // single atomic UPDATE

        // Only top-level folders are collections (with a row, tags, etc.).
        const wasTop = isTopLevel(oldRelativeDir);
        const isTop = isTopLevel(newRelativeDir);
        if (wasTop && isTop) {
            renameFolderPath(oldRelativeDir, newRelativeDir);
        } else if (isTop) {
            // A subfolder moved up to the top: a new collection. Reuses a
            // leftover row if a folder by that name existed before.
            upsertFolder(newRelativeDir, basename(newRelativeDir));
        }
        // (A collection moved into another folder keeps its row at the old
        // path, like a deleted folder: move it back out and it has its tags.)

        // Files now belong to (and inherit tags from) their new top folder.
        normalizeFolderIds();
        dropTagsCoveredByInheritance();

        for (const record of affected) {
            const newRelativePath =
                newRelativeDir + record.path.slice(oldRelativeDir.length);
            getActiveWindow()?.webContents.send("media:renamed", {
                oldRelativePath: record.path,
                relativePath: newRelativePath,
                hash: record.content_hash,
                mediaType: record.media_type,
            });
        }
        const win = getActiveWindow();
        if (wasTop && isTop) {
            win?.webContents.send("folder:renamed", {
                oldRelativePath: oldRelativeDir,
                relativePath: newRelativeDir,
            });
        } else if (wasTop) {
            win?.webContents.send("folder:removed", {
                relativePath: oldRelativeDir,
            });
        } else if (isTop) {
            win?.webContents.send("folder:added", {
                relativePath: newRelativeDir,
            });
        }
    }

    // ── Live Photos (livePhoto.ts) ──────────────────────────────────────────
    const sendUpdated = (relativePath: string): void => {
        const file = getFileByPathAny(relativePath);
        if (file) getActiveWindow()?.webContents.send("media:updated", { relativePath, file });
    };
    /** A photo or clip showed up: if it makes a Live Photo with the file
     *  beside it, the photo gets its clip and the clip isn't a file of its
     *  own (a row it got before its photo arrived goes missing). Returns
     *  whether `filePath` is a clip that's part of a photo. */
    const linkLive = async (filePath: string): Promise<boolean> => {
        if (!isLiveClipExt(filePath) && !isLivePhotoExt(filePath)) return false;
        const pair = await partnerOf(filePath);
        if (!pair) return false;
        const photoRel = relative(rootPath, pair.photo);
        if (setLiveExt(photoRel, extname(pair.clip))) sendUpdated(photoRel);
        const clipRel = relative(rootPath, pair.clip);
        const own = getFileByPathAny(clipRel);
        if (own?.status === "active") {
            markFileMissing(clipRel);
            getActiveWindow()?.webContents.send("media:removed", { relativePath: clipRel });
        }
        return filePath === pair.clip;
    };
    /** A clip left: the photo it was part of (still beside where it was)
     *  loses it, unless it's back (or moved along with its photo). */
    const unlinkLive = (filePath: string): void => {
        const dir = relative(rootPath, dirname(filePath));
        const stem = basename(filePath, extname(filePath));
        const like = (dir ? `${dir}/${stem}.` : `${stem}.`).replace(/[\\%_]/g, (c) => `\\${c}`);
        const photos = getDb()
            .prepare(`SELECT * FROM files WHERE live_ext IS NOT NULL AND path LIKE ? ESCAPE '\\'`)
            .all(`${like}%`) as DbFile[];
        for (const p of photos) {
            setTimeout(() => {
                const now = getFileByPathAny(p.path);
                if (!now?.live_ext || existsSync(clipPathOf(join(rootPath, now.path), now.live_ext))) return;
                if (setLiveExt(now.path, null)) sendUpdated(now.path);
            }, RENAME_WINDOW_MS);
        }
    };

    const watcher = chokidar.watch(rootPath, {
        ignored: (filePath: string) => {
            if (ignoredPaths.has(filePath)) return true;
            const seg = filePath.replace(rootPath, "").split(/[\\/]/);
            // Ignore dot-files/folders (system files, .DS_Store, .git, etc.)
            if (seg.some((s) => s.startsWith("."))) return true;
            // Ignore only known internal app paths, not all underscore-prefixed names
            if (seg.some((s) => INTERNAL_NAMES.has(s))) return true;
            return false;
        },
        persistent: true,
        ignoreInitial: true,
    });

    // ── File added ────────────────────────────────────────────────────────────
    watcher.on("add", async (filePath) => {
        const mediaType = getMediaType(extname(filePath));
        if (!mediaType) return;

        const existing = debounceTimers.get(filePath);
        if (existing) clearTimeout(existing);
        // Seen but not read yet (hashing, thumbnail): views can show it's on
        // its way instead of an empty folder.
        else getActiveWindow()?.webContents.send("media:incoming", { relativePath: relative(rootPath, filePath) });

        debounceTimers.set(
            filePath,
            setTimeout(async () => {
                debounceTimers.delete(filePath);
                addsInFlight++;
                try {
                    await waitUntilFileStable(filePath);
                    // Library closed / switched while we waited.
                    if (watchers.get(rootPath) !== watcher) return;
                    // A Live Photo's clip: part of its photo, not a file.
                    if (isLiveClipExt(filePath) && (await linkLive(filePath))) return;

                    const stat = statSync(filePath);
                    const relativePath = relative(rootPath, filePath);
                    const hash = await hashFile(filePath);

                    // ── Case 1: unlink fired first (Windows/Linux) ──────────────────
                    const pendingUnlink = pendingUnlinks.get(hash);
                    if (pendingUnlink) {
                        clearTimeout(pendingUnlink.timer);
                        pendingUnlinks.delete(hash);
                        const moved = getFileByHashAny(hash);
                        if (moved) commitFileMove(moved, relativePath, stat.mtimeMs);
                        getActiveWindow()?.webContents.send("media:renamed", {
                            oldRelativePath: pendingUnlink.relativePath,
                            relativePath,
                            hash,
                            mediaType,
                        });
                        return;
                    }

                    const existingRecord = getFileByHashAny(hash);

                    // ── Case 2: file returning from trash (same path, was missing) ───
                    if (
                        existingRecord?.status === "missing" &&
                        existingRecord.path === relativePath
                    ) {
                        await ensureThumbnail(filePath, hash, mediaType);
                        setFileStatus(hash, "active");
                        getActiveWindow()?.webContents.send("media:added", {
                            relativePath,
                            hash,
                            mediaType,
                        });

                        return;
                    }

                    // ── Case 3: add fires first (macOS rename) ───────────────────────
                    if (
                        existingRecord &&
                        existingRecord.path !== relativePath
                    ) {
                        const timer = setTimeout(async () => {
                          try {
                            pendingAdds.delete(hash);
                            // No unlink arrived and the original is still
                            // there: this is a copy (e.g. Finder's Duplicate),
                            // not a move. Leave the record on the original.
                            if (
                                existingRecord.status === "active" &&
                                existsSync(join(rootPath, existingRecord.path))
                            ) {
                                return;
                            }
                            commitFileMove(existingRecord, relativePath, stat.mtimeMs);
                            if (existingRecord.status === "missing") {
                                await ensureThumbnail(filePath, hash, mediaType);
                                setFileStatus(hash, "active");
                                getActiveWindow()?.webContents.send("media:added", {
                                    relativePath,
                                    hash,
                                    mediaType,
                                });
                            } else {
                                getActiveWindow()?.webContents.send("media:renamed", {
                                    oldRelativePath: existingRecord.path,
                                    relativePath,
                                    hash,
                                    mediaType,
                                });
                            }
                          } catch (err) {
                            console.error("Watcher failed to process:", filePath, err);
                          }
                        }, RENAME_WINDOW_MS);

                        pendingAdds.set(hash, {
                            relativePath,
                            filename: basename(filePath),
                            mtime: stat.mtimeMs,
                            mediaType,
                            timer,
                        });
                        return;
                    }

                    // ── Case 4: genuinely new file ───────────────────────────────────
                    const thumbPath = join(thumbDir, `${hash}.jpg`);
                    await generateSizedImage(
                        filePath,
                        thumbPath,
                        400,
                        mediaType,
                    ).catch(() => {});

                    const inserted = upsertFile({
                        content_hash: hash,
                        path: relativePath,
                        filename: basename(filePath),
                        media_type: mediaType,
                        mtime: stat.mtimeMs,
                        size: stat.size,
                        status: "active",
                        missing_since: null,
                        folder_id: topFolderId(relativePath),
                    });
                    // Cull first: held, if the drop or its folder asks.
                    holdIfAsked(inserted);
                    getActiveWindow()?.webContents.send("media:added", {
                        relativePath,
                        hash,
                        mediaType,
                    });
                } catch (err) {
                    console.error("Watcher failed to process:", filePath, err);
                } finally {
                    // A photo whose clip was already there.
                    if (isLivePhotoExt(filePath) && watchers.get(rootPath) === watcher) {
                        linkLive(filePath).catch((err) => console.error("Live Photo check failed:", filePath, err));
                    }
                    addsInFlight--;
                    getActiveWindow()?.webContents.send("media:incoming-done", {
                        relativePath: relative(rootPath, filePath),
                    });
                }
            }, 500),
        );
    });

    // ── File removed ──────────────────────────────────────────────────────────
    watcher.on("unlink", (filePath) => {
        const relativePath = relative(rootPath, filePath);
        const record = getFileByPathAny(relativePath);

        if (isLiveClipExt(filePath) && (!record || record.status === "missing")) unlinkLive(filePath);
        if (!record) return;
        if (record.status === "missing") return;

        // ── Case 1: add fired first (macOS) ─────────────────────────────────
        const pendingAdd = pendingAdds.get(record.content_hash);
        if (pendingAdd) {
            clearTimeout(pendingAdd.timer);
            pendingAdds.delete(record.content_hash);
            commitFileMove(record, pendingAdd.relativePath, pendingAdd.mtime);
            getActiveWindow()?.webContents.send("media:renamed", {
                oldRelativePath: relativePath,
                relativePath: pendingAdd.relativePath,
                hash: record.content_hash,
                mediaType: pendingAdd.mediaType,
            });
            return;
        }

        // ── Case 2: unlink fires first (Windows/Linux) ──────────────────────
        const { content_hash } = record;
        const timer = setTimeout(() => {
            try {
                pendingUnlinks.delete(content_hash);
                markFileMissing(relativePath);
                dropSmallCopy(rootPath, content_hash);
                unlink(join(thumbDir, `${content_hash}.jpg`)).catch((err) => {
                    if (err.code !== "ENOENT") {
                        console.error(
                            "Failed to delete thumbnail:",
                            content_hash,
                            err,
                        );
                    }
                });
                getActiveWindow()?.webContents.send("media:removed", { relativePath });
            } catch (err) {
                console.error("Failed to process file removal:", relativePath, err);
            }
        }, RENAME_WINDOW_MS);

        pendingUnlinks.set(content_hash, { relativePath, timer });
    });

    // ── Folder removed ────────────────────────────────────────────────────────
    watcher.on("unlinkDir", (dirPath) => {
        const oldRelativeDir = relative(rootPath, dirPath);

        // Root folder itself was renamed/moved — signal the frontend to reset
        if (oldRelativeDir === "") {
            saveRootPath(null);
            getActiveWindow()?.webContents.send("library:invalid");
            return;
        }

        if (pendingAppRenames.has(dirPath)) {
            pendingAppRenames.delete(dirPath);
            return;
        }

        const dirName = basename(dirPath);

        // ── Case 1: addDir fired first (macOS) ──────────────────────────────
        // A pending add exists for this dirname — pair it up and commit.
        const pendingAdd = pendingDirAdds.get(dirName);
        if (pendingAdd) {
            clearTimeout(pendingAdd.timer);
            pendingDirAdds.delete(dirName);
            commitFolderRename(oldRelativeDir, pendingAdd.newRelativeDir);
            return;
        }

        // ── Case 2: unlinkDir fires first (Windows/Linux) ───────────────────
        // Hold the delete and wait to see if a matching addDir arrives.
        const timer = setTimeout(() => {
            try {
                pendingDirUnlinks.delete(oldRelativeDir);
                // The folder's row (tags, metadata, profile image) is kept:
                // its files inherit its tags, so if the folder comes back at
                // the same path, everything is as it was.
                const affected = getFilesByPathPrefix(oldRelativeDir);
                for (const record of affected) {
                    markFileMissing(record.path);
                    dropSmallCopy(rootPath, record.content_hash);
                    unlink(join(thumbDir, `${record.content_hash}.jpg`)).catch(
                        (err) => {
                            if (err.code !== "ENOENT") {
                                console.error(
                                    "Failed to delete thumbnail:",
                                    record.content_hash,
                                    err,
                                );
                            }
                        },
                    );
                    getActiveWindow()?.webContents.send("media:removed", {
                        relativePath: record.path,
                    });
                }
                getActiveWindow()?.webContents.send("folder:removed", {
                    relativePath: oldRelativeDir,
                });
            } catch (err) {
                console.error("Failed to process folder removal:", oldRelativeDir, err);
            }
        }, RENAME_WINDOW_MS);

        pendingDirUnlinks.set(oldRelativeDir, { timer });
    });

    // ── Folder added ──────────────────────────────────────────────────────────
    watcher.on("addDir", (dirPath) => {
        const newRelativeDir = relative(rootPath, dirPath);

        // Ignore the root itself which fires on watcher init.
        if (newRelativeDir === "") return;

        // Bail early if this is a rename from the app, managed at the ipc handler
        if (pendingAppRenames.has(dirPath)) {
            pendingAppRenames.delete(dirPath);
            return; // IPC handler already took care of it
        }

        const dirName = basename(dirPath);

        // ── Case 1: unlinkDir fired first (Windows/Linux) ───────────────────
        // Find a pending unlink whose dirname matches — that's our rename pair.
        for (const [oldRelativeDir, pending] of pendingDirUnlinks) {
            if (basename(oldRelativeDir) === dirName) {
                clearTimeout(pending.timer);
                pendingDirUnlinks.delete(oldRelativeDir);
                commitFolderRename(oldRelativeDir, newRelativeDir);
                return;
            }
        }

        // ── Case 2: addDir fires first (macOS) ──────────────────────────────
        // Hold off and wait for the matching unlinkDir. If none arrives within
        // the window it's a genuinely new folder; individual `add` events for
        // its contents will handle any files inside.
        const timer = setTimeout(() => {
            try {
                pendingDirAdds.delete(dirName);
                // A new subfolder is just storage: no row, nothing to show.
                if (!isTopLevel(newRelativeDir)) return;
                upsertFolder(newRelativeDir, dirName);
                getActiveWindow()?.webContents.send("folder:added", {
                    relativePath: newRelativeDir,
                });
            } catch (err) {
                console.error("Failed to process folder add:", newRelativeDir, err);
            }
        }, RENAME_WINDOW_MS);

        pendingDirAdds.set(dirName, { newRelativeDir, timer });
    });

    watcher.on("error", (err) => console.error("Watcher error:", err));

    watchers.set(rootPath, watcher);
}

export async function unwatchAll(): Promise<void> {
    for (const [path, w] of watchers) {
        await w.close();
        watchers.delete(path);
    }
    // Drop rename-detection timers still pending from the old library, so
    // they don't fire against whatever library is opened next.
    for (const pending of [pendingUnlinks, pendingAdds, pendingDirUnlinks, pendingDirAdds]) {
        for (const { timer } of pending.values()) clearTimeout(timer);
        pending.clear();
    }
    for (const timer of debounceTimers.values()) clearTimeout(timer);
    debounceTimers.clear();
}