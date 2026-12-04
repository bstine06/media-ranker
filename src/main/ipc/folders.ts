import { BrowserWindow, ipcMain } from "electron";
import path, { join } from "path";
import {
    countFolderFiles,
    countRootFiles,
    deleteFolderMetadataField,
    deleteFolderTree,
    getAllMetadataFieldNames,
    getFileByPath,
    getFilesByFolder,
    getFilesByPathPrefix,
    getFolderByPath,
    getFolderMetadataByPath,
    getRootFiles,
    getTagsForFolderByPath,
    markFileMissingById,
    moveFileRecord,
    noesGivenByFolder,
    removeTagFromFolderByPath,
    renameFolderPath,
    renameFolderPaths,
    setFolderMetadataField,
    setFolderProfileImageByPath,
    tagsRuledOutByFolder,
    upsertFolder,
} from "../db";
import { EXPORTS_DIR } from "../exports";
import { getFolderTree, getMediaType } from "../scanner";
import { existsSync } from "fs";
import { ignoredPaths } from "../watcher";
import fs from "fs/promises";
import { type Step, beginStep, holdingPath, record } from "../undo";
import { findSidecars, moveSidecars, sidecarDest } from "../sidecars";
import {
    fileLabel,
    folderLabel,
    folderNameError,
    library,
    listTree,
    moveAcrossVolumes,
    plural,
    quote,
    renameAsync,
} from "./context";
import { pendingAppRenames } from "../watcher";

// Collections: reading them, their metadata and pictures, creating,
// renaming, deleting, and moving files into them.

export function registerFoldersHandlers(): void {
    ipcMain.handle("get-subfolders", () => {
        if (!library.rootPath) return [];
        return getFolderTree(library.rootPath);
    });

    ipcMain.handle("get-folder-metadata", (_event, folderRelPath: string) => {
        return getFolderMetadataByPath(folderRelPath);
    });

    ipcMain.handle(
        "set-folder-metadata-field",
        (
            _event,
            folderRelPath: string,
            key: string,
            value: string,
            type: string,
        ) => {
            record(`Set ${key} on ${folderLabel(folderRelPath)}`, () =>
                setFolderMetadataField(folderRelPath, key, value, type as any),
            );
        },
    );

    ipcMain.handle(
        "delete-folder-metadata-field",
        (_event, folderRelPath: string, key: string) => {
            record(`Removed ${key} from ${folderLabel(folderRelPath)}`, () =>
                deleteFolderMetadataField(folderRelPath, key),
            );
        },
    );

    ipcMain.handle("get-metadata-fields", () => {
        return getAllMetadataFieldNames();
    });

    ipcMain.handle(
        "set-folder-profile-image",
        (_event, folderRelPath: string, hash: string | null) => {
            record(
                hash
                    ? `Changed the picture of ${folderLabel(folderRelPath)}`
                    : `Removed the picture of ${folderLabel(folderRelPath)}`,
                () => setFolderProfileImageByPath(folderRelPath, hash),
            );
        },
    );

    ipcMain.handle("get-folder", (_event, folderRelPath: string) => {
        return getFolderByPath(folderRelPath);
    });

    ipcMain.handle("get-folder-tags", (_event, folderRelPath: string) => {
        return getTagsForFolderByPath(folderRelPath);
    });

    ipcMain.handle(
        "remove-tag-from-folder",
        (_event, folderRelPath: string, tag: string) => {
            record(`Removed ${quote(tag)} from ${folderLabel(folderRelPath)}`, () =>
                removeTagFromFolderByPath(folderRelPath, tag),
            );
        },
    );

    ipcMain.handle(
        "rename-folder",
        async (_event, oldRelPath: string, newName: string) => {
            if (!library.rootPath) return { ok: false, error: "No library open" };
            const win = BrowserWindow.getAllWindows()[0];

            newName = newName.trim();
            const invalid = folderNameError(newName);
            if (invalid) return { ok: false, error: invalid };

            const parentDir = path.dirname(oldRelPath);
            const newRelPath =
                parentDir === "." ? newName : `${parentDir}/${newName}`;
            const oldAbsPath = path.join(library.rootPath, oldRelPath);
            const newAbsPath = path.join(library.rootPath, newRelPath);

            if (
                existsSync(newAbsPath) &&
                oldAbsPath.toLowerCase() !== newAbsPath.toLowerCase()
            ) {
                return {
                    ok: false,
                    error: `A folder named «${newName}» already exists here`,
                };
            }

            try {
                // Grab affected records BEFORE rewriting the DB
                const affected = getFilesByPathPrefix(oldRelPath);

                ignoredPaths.add(oldAbsPath);
                ignoredPaths.add(newAbsPath);
                pendingAppRenames.add(newAbsPath);
                await renameAsync(oldAbsPath, newAbsPath);
                ignoredPaths.delete(oldAbsPath);
                ignoredPaths.delete(newAbsPath);

                const step = beginStep(
                    `Renamed ${folderLabel(oldRelPath)} to ${newName}`,
                );
                step.disk({
                    kind: "move",
                    from: oldAbsPath,
                    to: newAbsPath,
                    folder: { fromRel: oldRelPath, toRel: newRelPath, mode: "rename", fileIds: [] },
                });
                step.db(() => {
                    renameFolderPaths(oldRelPath, newRelPath);
                    renameFolderPath(oldRelPath, newRelPath);
                });
                step.commit();

                // Emit exactly what commitFolderRename would have emitted
                for (const record of affected) {
                    const newFilePath =
                        newRelPath + record.path.slice(oldRelPath.length);
                    win.webContents.send("media:renamed", {
                        oldRelativePath: record.path,
                        relativePath: newFilePath,
                        hash: record.content_hash,
                        mediaType: record.media_type,
                    });
                }
                win.webContents.send("folder:renamed", {
                    oldRelativePath: oldRelPath,
                    relativePath: newRelPath,
                });

                return { ok: true, newRelPath };
            } catch (err: any) {
                ignoredPaths.delete(oldAbsPath);
                ignoredPaths.delete(newAbsPath);
                return { ok: false, error: err.message };
            }
        },
    );

    ipcMain.handle("get-root-files", () => getRootFiles());
    ipcMain.handle("count-root-files", () => countRootFiles());

    // Move files into a top-level library folder ("" = the library root,
    // i.e. Unsorted). Files already in the
    // library keep their record (score, tags, history); the folder's tags are
    // applied. Files from outside the library are just moved in and the
    // watcher indexes them. Never overwrites: clashes get " (2)" etc.
    const moveIntoFolder = async (
        absPaths: string[],
        targetFolder: string,
        enforceNoes = false,
        step?: Step,
    ): Promise<{ moved: number; errors: string[] }> => {
            const own = !step;
            const s = step ?? beginStep("");
            const movedIds: number[] = [];
            try {
            const errors: string[] = [];
            let moved = 0;
            if (!library.rootPath) return { moved, errors: ["No library open."] };
            const root = library.rootPath;
            const targetDir = path.join(root, targetFolder);
            if (!existsSync(targetDir)) {
                return { moved, errors: [`Folder "${targetFolder}" not found.`] };
            }
            const win = BrowserWindow.getAllWindows()[0];

            // A name free there, for the file and its Live Photo clip
            // (`liveExt`) alike, so the pair keeps one name.
            const freeName = (dir: string, filename: string, liveExt: string | null = null): string => {
                const ext = path.extname(filename);
                const stem = filename.slice(0, filename.length - ext.length);
                const free = (s: string) =>
                    !existsSync(path.join(dir, s + ext)) && !(liveExt && existsSync(path.join(dir, s + liveExt)));
                if (free(stem)) return filename;
                for (let i = 2; ; i++) {
                    if (free(`${stem} (${i})`)) return `${stem} (${i})${ext}`;
                }
            };

            const exportsDir = path.join(root, EXPORTS_DIR) + path.sep;
            const leaving = new Set(absPaths);
            for (const src of absPaths) {
                // Exports stay apart from the library (dragged out of the
                // app only).
                if (src.startsWith(exportsDir)) {
                    errors.push("Exports can't be moved into collections.");
                    continue;
                }
                try {
                    if (path.dirname(src) === targetDir) continue; // already there
                    const rel = path.relative(root, src);
                    const insideLibrary =
                        !rel.startsWith("..") && !path.isAbsolute(rel);
                    const record = insideLibrary ? getFileByPath(rel) : undefined;
                    // Its sidecars (and Live Photo clip), found before it
                    // moves (they follow it).
                    const cars = await findSidecars(src, leaving, record?.live_ext ?? null);

                    const filename = freeName(targetDir, path.basename(src), record?.live_ext ?? null);
                    const dest = path.join(targetDir, filename);

                    if (!record) {
                        // Untracked / external file: plain move, watcher indexes it.
                        // Views hear it's on its way now, not once the watcher
                        // notices (the new folder looked empty for a moment);
                        // the watcher says when it's done.
                        const incoming = getMediaType(path.extname(dest))
                            ? path.relative(root, dest)
                            : null;
                        if (incoming) win?.webContents.send("media:incoming", { relativePath: incoming });
                        try {
                            await moveAcrossVolumes(src, dest);
                        } catch (err) {
                            if (incoming) win?.webContents.send("media:incoming-done", { relativePath: incoming });
                            throw err;
                        }
                        // Undoable only within one volume (a plain rename back).
                        const undoable =
                            insideLibrary ||
                            (await fs.stat(path.dirname(src)).then(
                                async (a) => a.dev === (await fs.stat(targetDir)).dev,
                                () => false,
                            ));
                        if (undoable) s.disk({ kind: "move", from: src, to: dest });
                        await moveSidecars(cars, (car) => sidecarDest(car, dest), s, moveAcrossVolumes, undoable);
                        moved++;
                        continue;
                    }

                    const newRel = path.relative(root, dest);
                    ignoredPaths.add(src);
                    ignoredPaths.add(dest);
                    try {
                        await fs.rename(src, dest);
                    } finally {
                        // Hold the ignore briefly: chokidar reports the
                        // events asynchronously after the rename returns.
                        setTimeout(() => {
                            ignoredPaths.delete(src);
                            ignoredPaths.delete(dest);
                        }, 1500);
                    }

                    const folder = targetFolder
                        ? upsertFolder(targetFolder, path.basename(targetFolder))
                        : null;
                    s.disk({ kind: "move", from: src, to: dest, fileId: record.id });
                    await moveSidecars(cars, (car) => sidecarDest(car, dest), s);
                    s.db(() =>
                        moveFileRecord(record.id, newRel, filename, folder?.id ?? null, enforceNoes),
                    );
                    movedIds.push(record.id);

                    win?.webContents.send("media:renamed", {
                        oldRelativePath: rel,
                        relativePath: newRel,
                        hash: record.content_hash,
                        mediaType: record.media_type,
                    });
                    moved++;
                } catch (err) {
                    console.error("Failed to move", src, err);
                    errors.push(`Couldn't move ${path.basename(src)}`);
                }
            }
            return { moved, errors };
            } finally {
                if (own) {
                    s.label =
                        movedIds.length === 1
                            ? `Moved ${fileLabel(movedIds[0])} to ${folderLabel(targetFolder)}`
                            : `Moved ${plural(Math.max(s.ops.length, movedIds.length), "file")} to ${folderLabel(targetFolder)}`;
                    s.commit();
                }
            }
    };

    ipcMain.handle(
        "move-into-folder",
        (_event, absPaths: string[], targetFolder: string, enforceNoes?: boolean) =>
            moveIntoFolder(absPaths, targetFolder, enforceNoes === true),
    );

    // Before a move: the library files that clash with the target folder's
    // rules (for the confirm): own tags its noes rule out (`tags`), and own
    // noes on tags it gives (`cleared`).
    ipcMain.handle(
        "preview-move-into-folder",
        (_event, absPaths: string[], targetFolder: string) => {
            if (!library.rootPath || !targetFolder) return [];
            const folder = getFolderByPath(targetFolder);
            if (!folder) return [];
            const targetDir = path.join(library.rootPath, targetFolder);
            const out: {
                absPath: string;
                fileId: number;
                filename: string;
                tags: string[];
                cleared: string[];
            }[] = [];
            for (const src of absPaths) {
                if (path.dirname(src) === targetDir) continue;
                const rel = path.relative(library.rootPath, src);
                if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
                const record = getFileByPath(rel);
                if (!record) continue;
                const tags = tagsRuledOutByFolder(record.id, folder.id);
                const cleared = noesGivenByFolder(record.id, folder.id);
                if (tags.length > 0 || cleared.length > 0) {
                    out.push({ absPath: src, fileId: record.id, filename: record.filename, tags, cleared });
                }
            }
            return out;
        },
    );

    // ── Deleting a folder (Browse) ───────────────────────────────────────
    // What deleting would affect, for the confirm: its media files, other
    // files in it (not media: they go to the Trash with the folder either
    // way), subfolders, and what only the folder holds (tags, metadata,
    // profile image).
    ipcMain.handle("folder:delete-preview", async (_event, folderRelPath: string) => {
        if (!library.rootPath) return null;
        const root = library.rootPath;
        const files = getFilesByFolder(folderRelPath);
        const tracked = new Set(files.map((f) => f.path));
        let otherFiles = 0;
        let subfolders = 0;
        const walk = async (dir: string): Promise<void> => {
            let entries: import("fs").Dirent[] = [];
            try {
                entries = await fs.readdir(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                if (entry.name.startsWith(".")) continue;
                const abs = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    subfolders++;
                    await walk(abs);
                } else if (!tracked.has(path.relative(root, abs))) {
                    otherFiles++;
                }
            }
        };
        await walk(path.join(root, folderRelPath));
        const folder = getFolderByPath(folderRelPath);
        return {
            files: files.length,
            otherFiles,
            subfolders,
            tags: getTagsForFolderByPath(folderRelPath)
                .filter((t) => !t.inherited)
                .map((t) => t.name),
            metadata: getFolderMetadataByPath(folderRelPath).length,
            profileImage: !!folder?.profile_image_hash,
        };
    });

    // Delete a folder. "unsort": its media moves to the library root
    // (Unsorted) first, keeping scores, tags and history; "trash": it all
    // goes to the Trash. The folder itself (with anything left in it) goes
    // to the Trash, and its tags, metadata and profile image are dropped.
    // If any file can't be moved to Unsorted, nothing is deleted.
    ipcMain.handle(
        "folder:delete",
        async (
            _event,
            folderRelPath: string,
            mode: "trash" | "unsort",
        ): Promise<{ ok: true } | { error: string }> => {
            if (!library.rootPath) return { error: "No library open." };
            if (!folderRelPath || folderRelPath.split("/").includes("..") || path.isAbsolute(folderRelPath)) {
                return { error: "That isn't a folder in the library." };
            }
            const root = library.rootPath;
            const dirAbs = path.join(root, folderRelPath);
            const files = getFilesByFolder(folderRelPath);
            const win = BrowserWindow.getAllWindows()[0];
            const step = beginStep(`Deleted ${folderLabel(folderRelPath)}`);

            if (mode === "unsort" && files.length > 0) {
                const { errors } = await moveIntoFolder(
                    files.map((f) => path.join(root, f.path)),
                    "",
                    false,
                    step,
                );
                if (errors.length > 0) {
                        // The files that did move can still be undone.
                    step.label = `Moved files out of ${folderLabel(folderRelPath)}`;
                    step.commit();
                    return {
                        error:
                            `${errors.length} file${errors.length === 1 ? "" : "s"} couldn't be ` +
                            `moved to Unsorted, so the folder was kept. ${errors[0]}.`,
                    };
                }
            }

            // Into the holding folder (undo), not the Trash.
            try {
                if (existsSync(dirAbs)) {
                    const held = await holdingPath(path.basename(dirAbs));
                    const paths = [dirAbs, ...(await listTree(dirAbs))];
                    paths.forEach((p) => ignoredPaths.add(p));
                    try {
                        await fs.rename(dirAbs, held);
                    } finally {
                        setTimeout(() => paths.forEach((p) => ignoredPaths.delete(p)), 1500);
                    }
                    step.disk({
                        kind: "move",
                        from: dirAbs,
                        to: held,
                        folder: {
                            fromRel: folderRelPath,
                            toRel: folderRelPath,
                            mode: "delete",
                            fileIds: mode === "trash" ? files.map((f) => f.id) : [],
                        },
                    });
                }
            } catch (err) {
                console.error("Failed to set folder aside:", dirAbs, err);
                if (step.ops.length > 0 || step.sql.length > 0) {
                    step.label = `Moved files out of ${folderLabel(folderRelPath)}`;
                    step.commit();
                }
                return { error: "Couldn't delete the folder." };
            }

            step.db(() => {
                if (mode === "trash") {
                    for (const f of files) markFileMissingById(f.id);
                }
                deleteFolderTree(folderRelPath);
            });
            step.commit();
            if (mode === "trash") {
                for (const f of files) {
                    win?.webContents.send("media:removed", { relativePath: f.path });
                }
            }
            win?.webContents.send("folder:removed", { relativePath: folderRelPath });
            return { ok: true };
        },
    );

    // Create a new top-level folder in the library. Returns its relative path,
    // or an error message for the UI.
    // Makes the folder on disk and records it in `step` (not committed).
    const makeFolder = async (
        name: string,
        step: Step,
    ): Promise<{ relativePath: string } | { error: string }> => {
        if (!library.rootPath) return { error: "No library open." };
        const trimmed = name.trim();
        const invalid = folderNameError(trimmed);
        if (invalid) return { error: invalid };
        const absolutePath = join(library.rootPath, trimmed);
        try {
            await fs.mkdir(absolutePath);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "EEXIST") {
                return { error: "A folder with that name already exists." };
            }
            console.error("Failed to create folder:", err);
            return { error: "Couldn't create the folder." };
        }
        step.disk({ kind: "mkdir", path: absolutePath, relPath: trimmed });
        step.db(() => upsertFolder(trimmed, trimmed));
        return { relativePath: trimmed };
    };

    ipcMain.handle(
        "create-folder",
        async (
            _event,
            name: string,
        ): Promise<{ relativePath: string } | { error: string }> => {
            const step = beginStep("");
            const made = await makeFolder(name, step);
            if ("relativePath" in made) {
                step.label = `Created ${made.relativePath}`;
                step.commit();
            }
            return made;
        },
    );

    // Filing into a folder made for the purpose: one undo step, so undo
    // puts the files back AND removes the folder.
    ipcMain.handle(
        "move-into-new-folder",
        async (
            _event,
            absPaths: string[],
            name: string,
        ): Promise<{ relativePath: string; moved: number; errors: string[] } | { error: string }> => {
            const step = beginStep("");
            const made = await makeFolder(name, step);
            if ("error" in made) return made;
            try {
                const res = await moveIntoFolder(absPaths, made.relativePath, false, step);
                return { relativePath: made.relativePath, ...res };
            } finally {
                const n = step.ops.filter((o) => o.kind === "move").length;
                step.label = n > 0
                    ? `Moved ${plural(n, "file")} to new folder ${made.relativePath}`
                    : `Created ${made.relativePath}`;
                step.commit();
            }
        },
    );

    // A folder rule turned into one on each file (the folder's files keep
    // it as their own; new files won't get it).
    ipcMain.handle("folder:count-files", (_event, folderRelPath: string) => {
        const folder = getFolderByPath(folderRelPath);
        return folder ? countFolderFiles(folder.id) : 0;
    });
}
