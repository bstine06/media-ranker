import { ipcMain } from "electron";
import {
    batchApply,
    batchFolder,
    clearFileNo,
    getConflictFiles,
    getNoesForFile,
    getTagByName,
    previewBatchApply,
    previewBatchFolder,
} from "../db";
import { validateFilter } from "../tagFilter";
import { record } from "../undo";
import { fileLabel, filesLabel, folderLabel, plural, tagLabel, tagsLabel } from "./context";

// Noes on files, conflicts, and batches.

export function registerNoesHandlers(): void {
    // ── Noes on files ──
    ipcMain.handle("get-file-noes", (_event, fileId: number) => getNoesForFile(fileId));
    ipcMain.handle("clear-file-no", (_event, fileId: number, tagId: number) =>
        record(`Removed 'no' for ${tagLabel(tagId)} from ${fileLabel(fileId)}`, () =>
            clearFileNo(fileId, tagId),
        ),
    );
    // Batch Tag: the selected files get the tags (yes) or noes (no); the
    // rest of the files shown, if given, get the opposite where undecided
    // (a pass no / the tag). Folder rules win. One history entry.
    const batchTagIds = (tags: string[]) =>
        tags
            .map((t) => getTagByName(t.trim().toLowerCase())?.id)
            .filter((id): id is number => id != null);
    ipcMain.handle(
        "preview-batch-apply",
        (_event, selected: number[], rest: number[], tags: string[], mode: "yes" | "no") =>
            previewBatchApply(selected, rest, batchTagIds(tags), mode),
    );
    ipcMain.handle(
        "batch-apply",
        (
            _event,
            selected: number[],
            rest: number[],
            tags: string[],
            mode: "yes" | "no",
            keep: boolean,
        ) =>
            record(
                (res) => {
                    const ids = [...new Set(res.flatMap((r) => r.changedIds))];
                    const files = filesLabel(ids.length > 0 ? ids : selected);
                    const others = Math.max(0, ...res.map((r) => r.restChanged));
                    const what =
                        mode === "yes"
                            ? `Tagged ${files} ${tagsLabel(tags)}`
                            : `Marked ${files} as no for ${tagsLabel(tags)}`;
                    return others > 0 ? `${what} (and the opposite on ${plural(others, "other file")})` : what;
                },
                () => batchApply(selected, rest, batchTagIds(tags), mode, keep),
            ),
    );
    // B in a pass: the answer on each of a collection's files now.
    ipcMain.handle("preview-batch-folder", (_event, folderRelPath: string, tagId: number, mode: "yes" | "no") =>
        previewBatchFolder(folderRelPath, tagId, mode),
    );
    ipcMain.handle(
        "batch-folder",
        (_event, folderRelPath: string, tagId: number, mode: "yes" | "no", keep: boolean) =>
            record(
                (res) => {
                    const files = `${plural(res.changedIds.length, "file")} in ${folderLabel(folderRelPath)}`;
                    return mode === "yes"
                        ? `Tagged ${files} ${tagLabel(tagId)}`
                        : `Marked ${files} as no for ${tagLabel(tagId)}`;
                },
                () => batchFolder(folderRelPath, tagId, mode, keep),
            ),
    );

    ipcMain.handle(
        "get-conflict-files",
        (_event, tagId: number, folderPrefixes: string[] | null = null, filter: unknown = null) =>
            getConflictFiles(tagId, folderPrefixes, validateFilter(filter)),
    );
}
