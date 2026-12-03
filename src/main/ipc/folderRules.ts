import { ipcMain } from "electron";
import path from "path";
import {
    addFolderNo,
    addTagToFolder,
    convertFolderRule,
    getFolderByPath,
    getNoesForFolder,
    getTagByName,
    previewFolderNo,
    previewFolderTag,
    removeFolderNo,
    upsertFolder,
    upsertTag,
} from "../db";
import { record } from "../undo";
import { folderLabel, quote } from "./context";

// Folder tags and folder noes: previews, adding, removing, and
// turning a folder rule into one on each file.

export function registerFolderRulesHandlers(): void {
    ipcMain.handle(
        "add-tag-to-folder",
        (_event, folderRelPath: string, tag: string) => {
            return record(
                (res) => (res.ok ? `Added ${quote(tag.trim().toLowerCase())} to ${folderLabel(folderRelPath)}` : null),
                () => {
                    const folder = upsertFolder(
                        folderRelPath,
                        path.basename(folderRelPath),
                    );
                    const { id: tagId } = upsertTag(tag);
                    return addTagToFolder(folder.id, tagId);
                },
            );
        },
    );

    ipcMain.handle("preview-folder-tag", (_event, folderRelPath: string, tag: string) => {
        const folder = getFolderByPath(folderRelPath);
        const existing = getTagByName(tag.trim().toLowerCase());
        // A brand-new tag or folder row: no file can be marked no for it.
        if (!folder || !existing) return { swap: false, cleared: [], files: 0, names: [], affected: [] };
        return previewFolderTag(folder.id, existing.id);
    });

    // ── Folder noes ──
    ipcMain.handle("get-folder-noes", (_event, folderRelPath: string) => {
        const folder = getFolderByPath(folderRelPath);
        return folder ? getNoesForFolder(folder.id) : [];
    });
    ipcMain.handle("preview-folder-no", (_event, folderRelPath: string, tag: string) => {
        const folder = getFolderByPath(folderRelPath);
        const existing = getTagByName(tag.trim().toLowerCase());
        // A brand-new tag or folder row: nothing can clash or come off yet.
        if (!folder || !existing) return { swap: false, removed: [], files: 0 };
        return previewFolderNo(folder.id, existing.id);
    });
    ipcMain.handle("add-folder-no", (_event, folderRelPath: string, tag: string) =>
        record(
            (res) => (res.ok ? `No for ${quote(tag.trim().toLowerCase())} in ${folderLabel(folderRelPath)}` : null),
            () => {
                const folder = upsertFolder(folderRelPath, path.basename(folderRelPath));
                const { id: tagId } = upsertTag(tag);
                return addFolderNo(folder.id, tagId);
            },
        ),
    );
    ipcMain.handle("remove-folder-no", (_event, folderRelPath: string, tag: string) => {
        const folder = getFolderByPath(folderRelPath);
        const existing = getTagByName(tag);
        if (folder && existing) {
            record(`Removed the no for ${quote(existing.name)} from ${folderLabel(folderRelPath)}`, () =>
                removeFolderNo(folder.id, existing.id),
            );
        }
    });

    ipcMain.handle(
        "folder:convert-rule",
        (_event, folderRelPath: string, tag: string, kind: "tag" | "no") => {
            const folder = getFolderByPath(folderRelPath);
            const existing = getTagByName(tag);
            if (!folder || !existing) return 0;
            // Both halves: the folder's rule goes, each file gets its own.
            const label =
                kind === "tag"
                    ? `Removed ${quote(existing.name)} from ${folder.name} and gave each of its files the tag`
                    : `Removed 'no' for ${quote(existing.name)} from ${folder.name} and gave each of its files a 'no'`;
            return record(label, () => convertFolderRule(folder.id, existing.id, kind));
        },
    );
}
