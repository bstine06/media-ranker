import { BrowserWindow, clipboard, dialog, ipcMain, nativeImage } from "electron";
import path, { join } from "path";
import { pathToFileURL } from "url";
import {
    type DbFile,
    addFileTurn,
    countMissingFiles,
    deleteMissingFiles,
    getAllActiveFiles,
    getDuplicateIgnores,
    getFileByHashAny,
    getFileById,
    getFileByPath,
    getFileIdsByFilter,
    getFilesByFolder,
    ignoreDuplicates,
    markFileMissingById,
    mergeDuplicate,
    setFileEdits,
} from "../db";
import { FORMAT_CHOICES, editPlan, hasEdits } from "../edit";
import { getThumbnailPath } from "../scanner";
import { SUPPORTED_EXTENSIONS } from "../formats";
import { listPlayableCopies, makePlayableCopy, originalExists } from "../playableCopy";
import { getPreparing } from "../preparing";
import { existsSync } from "fs";
import { validateFilter } from "../tagFilter";
import { ignoredPaths } from "../watcher";
import { replaceTrackedFile } from "../replaceFile";
import { bakeBeside, bakeFile } from "../bake";
import fs from "fs/promises";
import { beginStep, holdingPath, record } from "../undo";
import { getFilesByIds } from "../pass";
import { picksChanged } from "../scores";
import { modelLibraryChanged } from "../model";
import { measurersLibraryChanged } from "../measurers";
import { filesLabel, library, plural } from "./context";
import { findSidecars, moveSidecars } from "../sidecars";
import {
    clearHeldCull,
    getFolderHoldNew,
    getHeldFiles,
    getHeldFolders,
    loadHeldCull,
    releaseHeldIn,
    saveHeldCull,
    setFolderHoldNew,
} from "../held";

// Files: reading, thumbnails, playable copies, turning, cropping,
// baking, replacing, deleting, missing files, dragging out.

export function registerFilesHandlers(): void {
    ipcMain.handle("get-all-active-files", () => {
        return getAllActiveFiles();
    });

    ipcMain.handle("get-files-in-folder", (_event, folderRelPath: string) => {
        return getFilesByFolder(folderRelPath);
    });

    ipcMain.handle("get-thumbnail-path", (_event, hash: string) => {
        if (!library.rootPath) return null;
        const thumbPath = getThumbnailPath(library.rootPath, hash);
        return existsSync(thumbPath) ? thumbPath : null;
    });

    // Videos the app can't play as they are (see playableCopy.ts).
    ipcMain.handle("list-playable-copies", () => (library.rootPath ? listPlayableCopies(library.rootPath) : []));
    ipcMain.handle("make-playable-copy", (_event, hash: unknown, stage: unknown) => {
        if (!library.rootPath || typeof hash !== "string" || !/^[0-9a-f]+$/i.test(hash)) return null;
        if (!originalExists(library.rootPath, hash)) return "missing";
        return makePlayableCopy(library.rootPath, hash, stage === "silent" ? "silent" : "sound");
    });
    // Copies being made (see preparing.ts).
    ipcMain.handle("preparing:status", () => getPreparing());

    // The drawn edits (turn and crop) of the file with this content (folder
    // pictures only know the hash).
    ipcMain.handle("file:edits-by-hash", (_event, hash: string) => {
        const f = getFileByHashAny(hash);
        return { rotation: f?.rotation ?? 0, crop: f?.crop ?? null };
    });

    ipcMain.handle(
        "file:replace",
        async (_event, oldRelPath: string, newAbsPath: string) => {
            if (!library.rootPath) throw new Error("No library open");
            const win = BrowserWindow.getAllWindows()[0];
            const before = getFileByPath(oldRelPath);
            const step = beginStep(`Replaced ${before?.filename ?? path.basename(oldRelPath)}`);
            const held = await holdingPath(path.basename(oldRelPath));
            await replaceTrackedFile(
                library.rootPath,
                oldRelPath,
                newAbsPath,
                ignoredPaths,
                { hold: held },
                (fn) => step.db(fn),
            );
            if (before) step.disk({ kind: "swap", fileId: before.id, held });
            step.commit();
            const updated = getFileByPath(oldRelPath); // fresh record with new hash
            win?.webContents.send("media:updated", {
                relativePath: oldRelPath,
                file: updated,
            });
            return updated;
        },
    );

    // One more quarter turn counter-clockwise on a file's rotation setting
    // (the file itself is untouched). Instant, so the undo entry is made at
    // the press. Returns the fresh record and tells every view.
    ipcMain.handle("file:turn", (_event, fileId: number) => {
        const before = getFileById(fileId);
        if (!before) throw new Error("File not found");
        const step = beginStep(`Rotated ${before.filename}`);
        let updated: DbFile | undefined;
        step.db(() => {
            updated = addFileTurn(fileId);
        });
        step.meta = { kind: "turn", fileId };
        step.commit();
        BrowserWindow.getAllWindows()[0]?.webContents.send("media:updated", {
            relativePath: before.path,
            file: updated,
        });
        return updated;
    });

    // Edit mode's Done: the file's edits as one undo entry. Returns the
    // fresh record and tells every view.
    ipcMain.handle(
        "file:set-edits",
        (_event, fileId: number, edits: { rotation: number; crop: string | null; format: string | null }) => {
            const before = getFileById(fileId);
            if (!before) throw new Error("File not found");
            const choices = FORMAT_CHOICES[before.media_type];
            const format =
                edits.format && choices.includes(edits.format.toLowerCase()) ? edits.format.toLowerCase() : null;
            const crop = typeof edits.crop === "string" && edits.crop.length < 500 ? edits.crop : null;
            const step = beginStep(`Edited ${before.filename}`);
            let updated: DbFile | undefined;
            step.db(() => {
                updated = setFileEdits(fileId, { rotation: Number(edits.rotation) || 0, crop, format });
            });
            step.meta = { kind: "turn", fileId };
            step.commit();
            BrowserWindow.getAllWindows()[0]?.webContents.send("media:updated", {
                relativePath: before.path,
                file: updated,
            });
            return updated;
        },
    );

    // The formats a file can be exported / baked as.
    ipcMain.handle("file:format-choices", (_event, mediaType: DbFile["media_type"]) => {
        return FORMAT_CHOICES[mediaType] ?? [];
    });

    // How writing a file's edits would go (the saved ones, or a draft):
    // lossy, larger, or not possible (why).
    ipcMain.handle(
        "file:edit-plan",
        async (
            _event,
            fileId: number,
            draft?: { rotation: number; crop: string | null; format: string | null },
        ) => {
            if (!library.rootPath) throw new Error("No library open");
            const file = getFileById(fileId);
            if (!file) throw new Error("File not found");
            const f = draft ? { ...file, ...draft } : file;
            return editPlan(f, path.join(library.rootPath, file.path));
        },
    );
    // Kept for older callers: the saved edits' plan.
    ipcMain.handle("file:bake-plan", async (_event, fileId: number) => {
        if (!library.rootPath) throw new Error("No library open");
        const file = getFileById(fileId);
        if (!file) throw new Error("File not found");
        return editPlan(file, path.join(library.rootPath, file.path));
    });

    // Bake a file's edits into it (one undo entry: undo puts the original
    // file and the edits back). Returns the fresh record and tells every view.
    ipcMain.handle("file:bake", async (_event, fileId: number) => {
        if (!library.rootPath) throw new Error("No library open");
        const file = getFileById(fileId);
        if (!file) throw new Error("File not found");
        if (!hasEdits(file)) return file;
        const step = beginStep(`Baked ${file.filename}`);
        const res = await bakeFile(library.rootPath, file, ignoredPaths, (fn) => step.db(fn));
        await bakeBeside(library.rootPath, file, step, ignoredPaths);
        if (res.kind === "swap") step.disk({ kind: "swap", fileId: file.id, held: res.held });
        else step.disk({ kind: "reformat", fileId: file.id, held: res.held, oldAbs: res.oldAbs, newAbs: res.newAbs });
        step.meta = { kind: "turn", fileId: file.id };
        step.commit();
        const updated = getFileById(file.id);
        const win = BrowserWindow.getAllWindows()[0];
        if (updated && updated.path !== file.path) {
            win?.webContents.send("media:renamed", {
                oldRelativePath: file.path,
                relativePath: updated.path,
                hash: updated.content_hash,
                mediaType: updated.media_type,
            });
        }
        win?.webContents.send("media:updated", { relativePath: file.path, file: updated });
        return updated;
    });

    ipcMain.handle("dialog:open-file", async () => {
        const result = await dialog.showOpenDialog({
            properties: ["openFile"],
            filters: [{ name: "Media", extensions: SUPPORTED_EXTENSIONS }],
        });
        return result.canceled ? null : result.filePaths[0];
    });

    // Deleting files: into the holding folder (undo), not the Trash; they
    // reach the Trash when they leave the history. One history entry for
    // the lot. Returns the names of files that couldn't be deleted.
    // `then`: more for the same step, after the deletes (a cull's release).
    const deleteFiles = async (
        fileIds: number[],
        label = `Deleted ${filesLabel(fileIds)}`,
        then?: (step: ReturnType<typeof beginStep>) => void,
    ): Promise<string[]> => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!library.rootPath) throw Error("unable to read library.rootPath");
        const root = library.rootPath;
        const step = beginStep(label);
        const failed: string[] = [];
        const leaving = new Set(
            fileIds.map((id) => getFileById(id)).flatMap((f) => (f ? [path.join(root, f.path)] : [])),
        );
        for (const fileId of fileIds) {
            const file = getFileById(fileId);
            if (!file) continue;
            try {
                const absolutePath = path.join(root, file.path);
                // Its sidecars go too (into the holding folder, back on undo).
                const cars = await findSidecars(absolutePath, leaving, file.live_ext ?? null);
                const held = await holdingPath(file.filename);
                ignoredPaths.add(absolutePath);
                try {
                    await fs.rename(absolutePath, held);
                } finally {
                    setTimeout(() => ignoredPaths.delete(absolutePath), 1500);
                }
                step.disk({ kind: "move", from: absolutePath, to: held, fileId });
                await moveSidecars(cars, (car) => holdingPath(path.basename(car.path)), step);
                step.db(() => markFileMissingById(fileId));
                win?.webContents.send("media:removed", { relativePath: file.path });
            } catch (error) {
                console.error("Failed to delete file:", error);
                failed.push(file.filename);
            }
        }
        then?.(step);
        step.meta = { kind: "delete", fileIds };
        step.commit();
        return failed;
    };

    ipcMain.handle("delete-file-by-id", async (_event, fileId: number) => {
        const failed = await deleteFiles([fileId]);
        if (failed.length > 0) throw new Error(`Couldn't delete ${failed[0]}`);
    });
    ipcMain.handle("delete-files", (_event, fileIds: number[]) => deleteFiles(fileIds));

    // ── Cull first (held.ts) ──
    ipcMain.handle("held:folders", () => getHeldFolders());
    ipcMain.handle("held:files", (_event, folder: string) => getHeldFiles(String(folder ?? "")));
    ipcMain.handle("held:load-cull", (_event, folder: string) => loadHeldCull(String(folder ?? "")));
    ipcMain.handle("held:save-cull", (_event, folder: string, state: string) =>
        saveHeldCull(String(folder ?? ""), String(state)),
    );
    ipcMain.handle("held:clear-cull", (_event, folder: string) => clearHeldCull(String(folder ?? "")));
    ipcMain.handle("held:get-hold-new", (_event, folder: string) => getFolderHoldNew(String(folder ?? "")));
    ipcMain.handle("held:set-hold-new", (_event, folder: string, on: boolean) =>
        setFolderHoldNew(String(folder ?? ""), on === true),
    );
    // The end of a folder's cull: the files marked go, the rest of its held
    // files are released (one undo step: undo brings the files back, held).
    ipcMain.handle("held:finish", async (_event, folder: string, deleteIds: number[]) => {
        const where = String(folder ?? "");
        const ids = Array.isArray(deleteIds) ? deleteIds.filter((x) => typeof x === "number") : [];
        const kept = getHeldFiles(where).length - ids.length;
        const label =
            ids.length > 0
                ? `Culled ${where || "Unsorted"}: deleted ${filesLabel(ids)}, kept ${plural(Math.max(0, kept), "file")}`
                : `Culled ${where || "Unsorted"}: kept ${plural(Math.max(0, kept), "file")}`;
        const failed = await deleteFiles(ids, label, (step) => step.db(() => releaseHeldIn(where)));
        clearHeldCull(where);
        // The Model and the measurers go on with the released files.
        try {
            modelLibraryChanged();
        } catch (err) {
            console.error("Model:", err);
        }
        measurersLibraryChanged();
        BrowserWindow.getAllWindows()[0]?.webContents.send("held:changed");
        return failed;
    });

    ipcMain.handle(
        "copy-file-to-clipboard",
        async (event, filePath: string) => {
            clipboard.writeBuffer(
                "public.file-url",
                Buffer.from(pathToFileURL(filePath).href, "utf-8"),
            );
            return true;
        },
    );

    // ── Tags ─────────────────────────────────────────────────────────────────

    ipcMain.handle("get-files-by-ids", (_event, fileIds: number[]) => getFilesByIds(fileIds));
    ipcMain.handle("get-file-ids-by-filter", (_event, filter: unknown) =>
        getFileIdsByFilter(validateFilter(filter)),
    );

    ipcMain.handle("count-missing-files", () => countMissingFiles());
    ipcMain.handle("delete-missing-files", () =>
        record((n) => (n > 0 ? `Removed ${plural(n, "missing file")}` : null), () => {
            const n = deleteMissingFiles();
            if (n > 0) picksChanged();
            return n;
        }),
    );

    ipcMain.handle("ignore-duplicates", (_event, fileIds: number[]) =>
        record(`Ignored ${fileIds.length} duplicates`, () => ignoreDuplicates(fileIds)),
    );
    ipcMain.handle("get-duplicate-ignores", () => getDuplicateIgnores());
    // The end of a duplicates round: each copy that goes leaves its tags,
    // noes and picks to the one kept, then goes; copies kept as "not a
    // copy" are set aside for good. One undo step.
    ipcMain.handle(
        "duplicates:finish",
        async (_event, merges: { keep: number; drop: number }[], apart: [number, number][]) => {
            const ms = (Array.isArray(merges) ? merges : []).filter(
                (m) => typeof m?.keep === "number" && typeof m?.drop === "number" && m.keep !== m.drop,
            );
            const aside = (Array.isArray(apart) ? apart : []).filter(
                (p) => Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number",
            );
            const dropIds = [...new Set(ms.map((m) => m.drop))];
            const label =
                dropIds.length > 0
                    ? `Duplicates: deleted ${filesLabel(dropIds)}`
                    : `Duplicates: set aside ${plural(aside.length, "pair")}`;
            const failed = await deleteFiles(dropIds, label, (step) =>
                step.db(() => {
                    // Only copies that really went (one that couldn't be
                    // moved keeps its own answers).
                    for (const m of ms) if (getFileById(m.drop)?.status === "missing") mergeDuplicate(m.keep, m.drop);
                    for (const p of aside) ignoreDuplicates(p);
                }),
            );
            if (ms.length > 0) picksChanged();
            return failed;
        },
    );
    ipcMain.on("drag-file-out", (event, file: DbFile) => {
        if (!file || !library.rootPath) return;
        const filePath = join(library.rootPath, file.path);
        if (!existsSync(filePath)) return;

        event.sender.startDrag({
            file: filePath,
            icon: getDragIcon(getThumbnailPath(library.rootPath, file.content_hash)),
        });
    });

    // Drag several files at once (a Browse selection).
    ipcMain.on("drag-files-out", (event, files: DbFile[]) => {
        if (!library.rootPath || !Array.isArray(files) || files.length === 0) return;
        const root = library.rootPath;
        const present = files.filter((f) => existsSync(join(root, f.path)));
        if (present.length === 0) return;
        const paths = present.map((f) => join(root, f.path));

        event.sender.startDrag({
            file: paths[0],
            files: paths,
            icon: getDragIcon(getThumbnailPath(root, present[0].content_hash)),
        });
    });
}

// Image shown under the cursor while dragging a file out of the app: the
// file's thumbnail if it has one, else a generic file icon. The fallback is
// embedded (not loaded from src/) so it survives packaging; macOS refuses to
// start a drag with an empty icon.
const FALLBACK_DRAG_ICON_DATA_URL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAABHNCSVQICAgIfAhkiAAAAAlwSFlzAAAAdgAAAHYBTnsmCAAAABl0RVh0U29mdHdhcmUAd3d3Lmlua3NjYXBlLm9yZ5vuPBoAAADhSURBVDiNndO/SgNBEMfxjxqwMTFqk9LX8BF8iYCF+BARrMTSwj5gI1j4HIIgloI2lv4JInqdohZ3S5Zwczn9wTY78/vu7DDDVAd4Dc47jrAg0Ape0A3il7jGGEt5YDEDTPARvYBhZb7A8ixgnr6whTNs4jQFOi0Bh9hR9uAO2+jjLSUMcNsSpsodRBWcYz0wXmGUX9QB9tELAI+zF3WAVeX/6lS0AexiLQDcKAeqEbAXmGvV1MRv5fA8/RWQmviJ5/9UcD/PlCuNcoEN8TLl6la5RV5BgRM8aFjZSj84ToBfH9spjYC2aR8AAAAASUVORK5CYII=";
const DRAG_ICON_MAX = 96;

function getDragIcon(thumbnailPath: string): Electron.NativeImage {
    const thumb = existsSync(thumbnailPath)
        ? nativeImage.createFromPath(thumbnailPath)
        : null;
    if (thumb && !thumb.isEmpty()) {
        const { width, height } = thumb.getSize();
        const scale = Math.min(1, DRAG_ICON_MAX / Math.max(width, height));
        return thumb.resize({
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale)),
        });
    }
    return nativeImage.createFromDataURL(FALLBACK_DRAG_ICON_DATA_URL);
}
