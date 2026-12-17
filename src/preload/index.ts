import { contextBridge, ipcRenderer, webUtils } from "electron";
import { electronAPI } from "@electron-toolkit/preload";
import { DbFile, DbFolder, DbTag, DbTagCategory } from "@main/db";
import type { FilterNode } from "@main/tagFilter";
import type { HistoryItem, Applied as HistoryApplied } from "@main/undo";
import type { EditPlan } from "@main/edit";
import type { DbExport } from "@main/db";
import type { ExportJob, StartResult } from "@main/exports";
import type { CollectionRank, SettleStats } from "@main/scores";
import type { TagWebData } from "@main/db/tagWeb";
import type { DuplicateState, ModelRanking, ModelStatus, SearchRanking, SkillsState } from "@main/model";

/** Which files a pass goes through (main/pass.ts). */
type PassWhichArg = "needs-firm" | "recheck" | "all" | "model" | "doubts" | "suggested";

export interface FolderNode {
    name: string;
    relativePath: string;
    children: FolderNode[];
}

// One IPC listener per channel, passing each message on to every callback
// subscribed to it. (A listener per subscriber would trip Electron's "more
// than 10 listeners" warning as soon as a view shows more than 10 things that
// listen, e.g. thumbnails following media:updated.) Returns the unsubscribe.
type IpcHandler = (event: Electron.IpcRendererEvent, ...args: any[]) => void;
const subscribers = new Map<string, Set<IpcHandler>>();
function listen(channel: string, handler: IpcHandler): () => void {
    let set = subscribers.get(channel);
    if (!set) {
        const created = new Set<IpcHandler>();
        set = created;
        subscribers.set(channel, created);
        // A copy: one callback may unsubscribe others while it runs (as
        // Electron's own listeners would still all be called).
        ipcRenderer.on(channel, (event, ...args) => [...created].forEach((h) => h(event, ...args)));
    }
    set.add(handler);
    return () => void subscribers.get(channel)?.delete(handler);
}

const api = {
    // ── Utility ────────────────────────────────────────────────────────────

    /** Writes an entry in the error log (main/errorLog.ts). */
    logError: (text: string): void => ipcRenderer.send("log-error", text),

    onProcessMessageSent: (
        callback: (data: {
            message: string,
            progress?: [number, number]
        }) => void,
    ) => {
        const handler = (
            _event: unknown,
            data: { message: string, progress?: [number, number] },
        ) => callback(data);
        return listen("process:message-sent", handler);
    },

    onFullscreenChange: (callback: (isFullscreen: boolean) => void) => {
        const listener = (_: any, isFullscreen: boolean) => callback(isFullscreen);
        return listen("fullscreen-status", listener);
    },
    

    // ── Library setup ──────────────────────────────────────────────────────
    selectRootFolder: (): Promise<string | null> =>
        ipcRenderer.invoke("select-root-folder"),

    openLibrary: (
        folderPath: string,
    ): Promise<{
        scanned: number;
        added: number;
        updated: number;
        unsupported: number;
    }> => ipcRenderer.invoke("open-library", folderPath),

    getRootPath: (): Promise<string | null> =>
        ipcRenderer.invoke("get-root-path"),

    onLibraryInvalid: (callback: () => void) =>
        ipcRenderer.on("library:invalid", () => callback()),

    // Background catch-up scan at launch (see get-root-path).
    onLibraryScanStarted: (callback: () => void) => {
        const handler = () => callback();
        return listen("library:scan-started", handler);
    },
    onLibraryScanned: (
        callback: (result: { scanned: number; added: number } | null) => void,
    ) => {
        const handler = (
            _event: unknown,
            result: { scanned: number; added: number } | null,
        ) => callback(result);
        return listen("library:scanned", handler);
    },

    // ── Folders & files ────────────────────────────────────────────────────
    getSubfolders: (): Promise<FolderNode[]> =>
        ipcRenderer.invoke("get-subfolders"),

    getAllActiveFiles: (): Promise<unknown[]> =>
        ipcRenderer.invoke("get-all-active-files"),

    getFilesInFolder: (folderRelPath: string): Promise<unknown[]> =>
        ipcRenderer.invoke("get-files-in-folder", folderRelPath),

    listPlayableCopies: (): Promise<{ hash: string; stage: "sound" | "silent"; path: string }[]> =>
        ipcRenderer.invoke("list-playable-copies"),
    makePlayableCopy: (hash: string, stage: "sound" | "silent"): Promise<string | null> =>
        ipcRenderer.invoke("make-playable-copy", hash, stage),
    preparingStatus: (): Promise<{ done: number; total: number }> => ipcRenderer.invoke("preparing:status"),
    onPreparingStatus: (callback: (s: { done: number; total: number }) => void) => {
        const handler = (_: unknown, s: { done: number; total: number }) => callback(s);
        return listen("preparing:status", handler);
    },
    getThumbnailPath: (hash: string): Promise<string | null> =>
        ipcRenderer.invoke("get-thumbnail-path", hash),

    // ── Collection fields, sites and facts (main/ipc/collections.ts) ──
    collectionsState: (): Promise<unknown> => ipcRenderer.invoke("collections:state"),
    collectionFacts: (): Promise<unknown> => ipcRenderer.invoke("collections:facts"),
    createCollectionField: (input: { name: string; type: string; multi: boolean; everywhere: boolean }): Promise<unknown> =>
        ipcRenderer.invoke("collections:create-field", input),
    renameCollectionField: (id: number, name: string): Promise<unknown> =>
        ipcRenderer.invoke("collections:rename-field", id, name),
    setCollectionFieldEverywhere: (id: number, on: boolean): Promise<void> =>
        ipcRenderer.invoke("collections:set-everywhere", id, on),
    collectionFieldChangePreview: (id: number, type: string, multi: boolean): Promise<unknown> =>
        ipcRenderer.invoke("collections:change-preview", id, type, multi),
    changeCollectionField: (id: number, type: string, multi: boolean): Promise<unknown> =>
        ipcRenderer.invoke("collections:change-field", id, type, multi),
    collectionFieldUsage: (id: number): Promise<number> => ipcRenderer.invoke("collections:field-usage", id),
    deleteCollectionField: (id: number): Promise<void> => ipcRenderer.invoke("collections:delete-field", id),
    reorderCollectionFields: (ids: number[]): Promise<void> => ipcRenderer.invoke("collections:reorder-fields", ids),
    setCollectionValues: (path: string, fieldId: number, values: string[]): Promise<unknown> =>
        ipcRenderer.invoke("collections:set-values", path, fieldId, values),
    createLinkSite: (input: unknown): Promise<unknown> => ipcRenderer.invoke("collections:create-site", input),
    updateLinkSite: (id: number, input: unknown): Promise<unknown> => ipcRenderer.invoke("collections:update-site", id, input),
    deleteLinkSite: (id: number): Promise<void> => ipcRenderer.invoke("collections:delete-site", id),
    reorderLinkSites: (ids: number[]): Promise<void> => ipcRenderer.invoke("collections:reorder-sites", ids),

    setFolderProfileImage: (
        folderRelPath: string,
        hash: string | null,
    ): Promise<void> =>
        ipcRenderer.invoke("set-folder-profile-image", folderRelPath, hash),

    getFolder: (folderRelPath: string): Promise<DbFolder | null> =>
        ipcRenderer.invoke("get-folder", folderRelPath),

    renameFolder: (oldRelPath: string, newName: string) =>
        ipcRenderer.invoke("rename-folder", oldRelPath, newName),

    openExternal: (url: string) => ipcRenderer.invoke("open-external", url),

    showInFolder: (absolutePath: string) =>
        ipcRenderer.invoke("show-in-folder", absolutePath),

    createFolder: (
        name: string,
    ): Promise<{ relativePath: string } | { error: string }> =>
        ipcRenderer.invoke("create-folder", name),

    /** hold: Cull first (the files arrive held, main/held.ts). */
    moveIntoNewFolder: (
        absPaths: string[],
        name: string,
        hold = false,
    ): Promise<{ relativePath: string; moved: number; errors: string[] } | { error: string }> =>
        ipcRenderer.invoke("move-into-new-folder", absPaths, name, hold),

    moveIntoFolder: (
        absPaths: string[],
        targetFolder: string,
        enforceNoes = false,
        hold = false,
    ): Promise<{ moved: number; errors: string[] }> =>
        ipcRenderer.invoke("move-into-folder", absPaths, targetFolder, enforceNoes, hold),
    previewMoveIntoFolder: (
        absPaths: string[],
        targetFolder: string,
    ): Promise<{ absPath: string; fileId: number; filename: string; tags: string[]; cleared: string[] }[]> =>
        ipcRenderer.invoke("preview-move-into-folder", absPaths, targetFolder),

    getSettingsSync: (): Record<string, unknown> =>
        ipcRenderer.sendSync("settings:get-sync"),
    saveSettings: (settings: Record<string, unknown>): Promise<void> =>
        ipcRenderer.invoke("settings:save", settings),

    getRootFiles: (): Promise<DbFile[]> => ipcRenderer.invoke("get-root-files"),
    countRootFiles: (): Promise<number> => ipcRenderer.invoke("count-root-files"),

    // Absolute path of a File from a drag/drop (File.path is deprecated).
    getPathForFile: (file: File): string => webUtils.getPathForFile(file),

    fileReplace: (oldRelPath: string, newAbsPath: string): Promise<DbFile> =>
        ipcRenderer.invoke("file:replace", oldRelPath, newAbsPath),

    /** One more quarter turn counter-clockwise on the file's rotation
     *  setting (one undo entry). Resolves to the fresh record. */
    turnFile: (fileId: number): Promise<DbFile> => ipcRenderer.invoke("file:turn", fileId),

    /** How baking the file's edits would go (see main/edit.ts). */
    bakePlan: (fileId: number): Promise<EditPlan> => ipcRenderer.invoke("file:bake-plan", fileId),
    /** How writing these edits (or the saved ones) would go. */
    editPlan: (
        fileId: number,
        draft?: { rotation: number; crop: string | null; format: string | null },
    ): Promise<EditPlan> => ipcRenderer.invoke("file:edit-plan", fileId, draft),
    /** Edit mode's Done: the file's edits as one undo entry. */
    setFileEdits: (
        fileId: number,
        edits: { rotation: number; crop: string | null; format: string | null },
    ): Promise<DbFile> => ipcRenderer.invoke("file:set-edits", fileId, edits),
    formatChoices: (mediaType: DbFile["media_type"]): Promise<string[]> =>
        ipcRenderer.invoke("file:format-choices", mediaType),
    fileEditsByHash: (hash: string): Promise<{ rotation: number; crop: string | null }> =>
        ipcRenderer.invoke("file:edits-by-hash", hash),

    // ── Exports ──
    listExports: (): Promise<DbExport[]> => ipcRenderer.invoke("exports:list"),
    exportJobs: (): Promise<ExportJob[]> => ipcRenderer.invoke("exports:jobs"),
    startExport: (fileId: number): Promise<StartResult> => ipcRenderer.invoke("exports:start", fileId),
    cancelExport: (jobId: number): Promise<void> => ipcRenderer.invoke("exports:cancel", jobId),
    deleteExports: (ids: number[]): Promise<void> => ipcRenderer.invoke("exports:delete", ids),
    dragExportOut: (e: DbExport) => ipcRenderer.send("drag-file-out", e),
    onExportJobs: (callback: (jobs: ExportJob[]) => void) =>
        listen("exports:jobs", (_e, jobs: ExportJob[]) => callback(jobs)),
    onExportDone: (callback: (d: { export: DbExport }) => void) =>
        listen("exports:done", (_e, d: { export: DbExport }) => callback(d)),
    onExportsChanged: (callback: () => void) => listen("exports:changed", () => callback()),
    /** Bake the file's edits into it (one undo entry). The fresh record. */
    bakeFile: (fileId: number): Promise<DbFile> => ipcRenderer.invoke("file:bake", fileId),


    openFile: () => ipcRenderer.invoke("dialog:open-file"),

    deleteFile: (fileId: number): Promise<void> =>
        ipcRenderer.invoke("delete-file-by-id", fileId),
    /** Several files as one undo entry; resolves to the names that failed. */
    deleteFiles: (fileIds: number[]): Promise<string[]> =>
        ipcRenderer.invoke("delete-files", fileIds),

    copyFileToClipboard: (filePath: string): Promise<boolean> =>
        ipcRenderer.invoke("copy-file-to-clipboard", filePath),

    dragFileOut: (file: DbFile) => 
        ipcRenderer.send("drag-file-out", file),

    dragFilesOut: (files: DbFile[]) =>
        ipcRenderer.send("drag-files-out", files),

    // ── File watching ──────────────────────────────────────────────────────
    onMediaAdded: (
        callback: (file: {
            relativePath: string;
            hash: string;
            mediaType: string;
        }) => void,
    ) => {
        const handler = (
            _event: unknown,
            data: { relativePath: string; hash: string; mediaType: string },
        ) => callback(data);
        return listen("media:added", handler); // returns cleanup fn
    },

    onMediaRemoved: (callback: (file: { relativePath: string }) => void) => {
        const handler = (_event: unknown, data: { relativePath: string }) =>
            callback(data);
        return listen("media:removed", handler);
    },

    onMediaRenamed: (
        callback: (file: {
            oldRelativePath: string;
            relativePath: string;
            hash: string;
            mediaType: string;
        }) => void,
    ) => {
        const handler = (
            _event: unknown,
            data: {
                oldRelativePath: string;
                relativePath: string;
                hash: string;
                mediaType: string;
            },
        ) => callback(data);
        return listen("media:renamed", handler);
    },

    // A file changed in place (baked / replaced / turned); `file` is its
    // fresh record.
    onMediaUpdated: (
        callback: (data: { relativePath: string; file: DbFile | undefined }) => void,
    ) => {
        const handler = (
            _event: unknown,
            data: { relativePath: string; file: DbFile | undefined },
        ) => callback(data);
        return listen("media:updated", handler);
    },

    onFolderRenamed: (
        callback: (data: {
            oldRelativePath: string;
            relativePath: string;
        }) => void,
    ) => {
        const handler = (
            _event: unknown,
            data: { oldRelativePath: string; relativePath: string },
        ) => callback(data);
        return listen("folder:renamed", handler);
    },

    subfolderReports: (): Promise<unknown[]> => ipcRenderer.invoke("subfolders:reports"),
    keepSubfolders: (folder: string, keep: boolean): Promise<void> =>
        ipcRenderer.invoke("subfolders:keep", folder, keep),
    flattenCollection: (folder: string, tags: Record<string, string | null>): Promise<unknown> =>
        ipcRenderer.invoke("subfolders:flatten", folder, tags),

    folderDeletePreview: (
        folderRelPath: string,
    ): Promise<{
        files: number;
        otherFiles: number;
        subfolders: number;
        tags: string[];
        fields: number;
        profileImage: boolean;
    } | null> => ipcRenderer.invoke("folder:delete-preview", folderRelPath),
    deleteFolder: (
        folderRelPath: string,
        mode: "trash" | "unsort",
    ): Promise<{ ok: true } | { error: string }> =>
        ipcRenderer.invoke("folder:delete", folderRelPath, mode),
    onFolderRemoved: (callback: (data: { relativePath: string }) => void) => {
        const handler = (_event: unknown, data: { relativePath: string }) =>
            callback(data);
        return listen("folder:removed", handler);
    },

    onFolderAdded: (callback: (data: { relativePath: string }) => void) => {
        const handler = (_event: unknown, data: { relativePath: string }) =>
            callback(data);
        return listen("folder:added", handler);
    },

    // ── Tags ───────────────────────────────────────────────────────────────
    getTags: (fileId: number): Promise<DbTag[]> =>
        ipcRenderer.invoke("get-tags", fileId),

    addTag: (fileId: number, tag: string): Promise<DbTag[]> =>
        ipcRenderer.invoke("add-tag", fileId, tag),

    removeTag: (fileId: number, tag: string): Promise<DbTag[]> =>
        ipcRenderer.invoke("remove-tag", fileId, tag),

    getRelatedTags: (tagId: number): Promise<{ id: number; n: number }[]> =>
        ipcRenderer.invoke("get-related-tags", tagId),

    getModelMoments: (tagId: number, which: "doubts" | "suggested"): Promise<Record<number, number>> =>
        ipcRenderer.invoke("get-model-moments", tagId, which),
    getCullFiles: (folderPrefixes: string[] | null, filter: unknown) =>
        ipcRenderer.invoke("get-cull-files", folderPrefixes, filter),
    getPassFiles: (
        folderPrefixes: string[] | null,
        filter: FilterNode | null,
        slot: { tagId: number; upperId: number | null },
        which: PassWhichArg,
        /** Doubts and Suggestions: Strict, Normal or Loose. */
        level?: "strict" | "normal" | "loose",
        /** Doubts: only the yeses, or only the noes. */
        side?: "yes" | "no",
    ) => ipcRenderer.invoke("get-pass-files", folderPrefixes, filter, slot, which, level, side),
    getPassCounts: (
        folderPrefixes: string[] | null,
        filter: FilterNode | null,
        slots: { tagId: number; upperId: number | null }[],
        which: PassWhichArg,
        level?: "strict" | "normal" | "loose",
    ) => ipcRenderer.invoke("get-pass-counts", folderPrefixes, filter, slots, which, level),
    /** Tags with doubts still standing, counted per level. */
    getDoubtTags: (
        folderPrefixes: string[] | null,
        filter: FilterNode | null,
    ): Promise<{ tagId: number; strict: number; normal: number; loose: number }[]> =>
        ipcRenderer.invoke("pass:doubt-tags", folderPrefixes, filter),
    /** Tags with suggested files still unanswered, counted per level. */
    getSuggestTags: (
        folderPrefixes: string[] | null,
        filter: FilterNode | null,
    ): Promise<{ tagId: number; strict: number; normal: number; loose: number }[]> =>
        ipcRenderer.invoke("pass:suggest-tags", folderPrefixes, filter),
    markDoubtChecked: (fileId: number, tagId: number): Promise<void> =>
        ipcRenderer.invoke("pass:doubt-checked", fileId, tagId),
    prunePassList: (
        slot: { tagId: number; upperId: number | null },
        fileIds: number[],
        which: PassWhichArg,
    ): Promise<number[]> => ipcRenderer.invoke("prune-pass-list", slot, fileIds, which),
    passFolderRuled: (
        slot: { tagId: number; upperId: number | null },
        fileIds: number[],
        which: PassWhichArg,
    ): Promise<number[]> => ipcRenderer.invoke("pass-folder-ruled", slot, fileIds, which),
    findPassPartner: (
        folderPrefixes: string[] | null,
        filter: FilterNode | null,
        tagId: number,
        candidates: number[],
    ): Promise<{ tagId: number; shared: number } | null> =>
        ipcRenderer.invoke("find-pass-partner", folderPrefixes, filter, tagId, candidates),
    unansweredInFolder: (folderRelPath: string, tagId: number) =>
        ipcRenderer.invoke("unanswered-in-folder", folderRelPath, tagId),
    setPassNo: (fileId: number, tagId: number): Promise<void> =>
        ipcRenderer.invoke("set-pass-no", fileId, tagId),
    clearPassNo: (fileId: number, tagId: number): Promise<void> =>
        ipcRenderer.invoke("clear-pass-no", fileId, tagId),
    getFirmNoes: (
        tagId: number,
        fileIds: number[],
    ): Promise<{ fileId: number; hard: boolean; pass: boolean }[]> =>
        ipcRenderer.invoke("get-firm-noes", tagId, fileIds),
    getFilesByIds: (fileIds: number[]) => ipcRenderer.invoke("get-files-by-ids", fileIds),
    loadPassRun: (): Promise<string | null> => ipcRenderer.invoke("load-pass-run"),
    savePassRun: (state: string): Promise<void> => ipcRenderer.invoke("save-pass-run", state),
    clearPassRun: (): Promise<void> => ipcRenderer.invoke("clear-pass-run"),
    loadCullRound: (): Promise<string | null> => ipcRenderer.invoke("load-cull-round"),
    saveCullRound: (state: string): Promise<void> => ipcRenderer.invoke("save-cull-round", state),
    clearCullRound: (): Promise<void> => ipcRenderer.invoke("clear-cull-round"),

    // Cull first (main/held.ts). "" is Unsorted.
    heldFolders: (): Promise<{ folder: string; count: number }[]> => ipcRenderer.invoke("held:folders"),
    heldFiles: (folder: string): Promise<DbFile[]> => ipcRenderer.invoke("held:files", folder),
    loadHeldCull: (folder: string): Promise<string | null> => ipcRenderer.invoke("held:load-cull", folder),
    saveHeldCull: (folder: string, state: string): Promise<void> => ipcRenderer.invoke("held:save-cull", folder, state),
    clearHeldCull: (folder: string): Promise<void> => ipcRenderer.invoke("held:clear-cull", folder),
    getFolderHoldNew: (folder: string): Promise<boolean> => ipcRenderer.invoke("held:get-hold-new", folder),
    setFolderHoldNew: (folder: string, on: boolean): Promise<void> => ipcRenderer.invoke("held:set-hold-new", folder, on),
    /** The marked files go, the folder's other held files are released. */
    finishHeldCull: (folder: string, deleteIds: number[]): Promise<string[]> =>
        ipcRenderer.invoke("held:finish", folder, deleteIds),
    onHeldChanged: (callback: () => void): (() => void) => {
        const listener = () => callback();
        ipcRenderer.on("held:changed", listener);
        return () => ipcRenderer.removeListener("held:changed", listener);
    },

    duplicatesFinish: (merges: { keep: number; drop: number }[], apart: [number, number][]): Promise<string[]> =>
        ipcRenderer.invoke("duplicates:finish", merges, apart),

    getTagWeb: (folderPrefixes: string[] | null = null, filter: FilterNode | null = null): Promise<TagWebData> =>
        ipcRenderer.invoke("get-tag-web", folderPrefixes, filter),

    getTagCoverage: (folderPrefixes: string[] | null = null, filter: FilterNode | null = null) =>
        ipcRenderer.invoke("get-tag-coverage", folderPrefixes, filter),

    getAllTags: (): Promise<DbTag[]> => ipcRenderer.invoke("get-all-tags"),

    getFileIdsByFilter: (filter: FilterNode | null): Promise<number[]> =>
        ipcRenderer.invoke("get-file-ids-by-filter", filter),

    // ── Recent filters ────────────────────────────────────────────────
    getRecentFilters: () => ipcRenderer.invoke("filters:recent"),
    /** The filter on screen (main keeps it, for Recent). */
    setCurrentFilter: (tree: FilterNode | null) => ipcRenderer.send("filters:current", tree),
    /** The filter on screen is used: into Recent. */
    commitFilter: (): Promise<void> => ipcRenderer.invoke("filters:commit"),
    countFilter: (filter: FilterNode | null, folderPrefixes: string[] | null) =>
        ipcRenderer.invoke("filters:count", filter, folderPrefixes),

    addTagToFolder: (
        folderRelPath: string,
        tag: string,
    ): Promise<{ ok: true } | { ok: false; error: string }> =>
        ipcRenderer.invoke("add-tag-to-folder", folderRelPath, tag),

    getFolderNoes: (folderRelPath: string): Promise<DbTag[]> =>
        ipcRenderer.invoke("get-folder-noes", folderRelPath),
    previewFolderTag: (folderRelPath: string, tag: string) =>
        ipcRenderer.invoke("preview-folder-tag", folderRelPath, tag),
    previewFolderNo: (folderRelPath: string, tag: string) =>
        ipcRenderer.invoke("preview-folder-no", folderRelPath, tag),
    addFolderNo: (folderRelPath: string, tag: string) =>
        ipcRenderer.invoke("add-folder-no", folderRelPath, tag),
    removeFolderNo: (folderRelPath: string, tag: string): Promise<void> =>
        ipcRenderer.invoke("remove-folder-no", folderRelPath, tag),
    getFileNoes: (fileId: number) => ipcRenderer.invoke("get-file-noes", fileId),
    clearFileNo: (fileId: number, tagId: number): Promise<void> =>
        ipcRenderer.invoke("clear-file-no", fileId, tagId),
    previewBatchApply: (selected: number[], rest: number[], tags: string[], mode: "yes" | "no") =>
        ipcRenderer.invoke("preview-batch-apply", selected, rest, tags, mode),
    batchApply: (selected: number[], rest: number[], tags: string[], mode: "yes" | "no", keep: boolean) =>
        ipcRenderer.invoke("batch-apply", selected, rest, tags, mode, keep),
    previewBatchFolder: (folderRelPath: string, tagId: number, mode: "yes" | "no") =>
        ipcRenderer.invoke("preview-batch-folder", folderRelPath, tagId, mode),
    batchFolder: (folderRelPath: string, tagId: number, mode: "yes" | "no", keep: boolean) =>
        ipcRenderer.invoke("batch-folder", folderRelPath, tagId, mode, keep),
    countFolderFiles: (folderRelPath: string): Promise<number> =>
        ipcRenderer.invoke("folder:count-files", folderRelPath),
    convertFolderRule: (folderRelPath: string, tag: string, kind: "tag" | "no"): Promise<number> =>
        ipcRenderer.invoke("folder:convert-rule", folderRelPath, tag, kind),
    getConflictFiles: (
        tagId: number,
        folderPrefixes: string[] | null = null,
        filter: FilterNode | null = null,
    ) => ipcRenderer.invoke("get-conflict-files", tagId, folderPrefixes, filter),

    getFolderTags: (folderRelPath: string): Promise<DbTag[]> =>
        ipcRenderer.invoke("get-folder-tags", folderRelPath),

    removeTagFromFolder: (folderRelPath: string, tag: string): Promise<void> =>
        ipcRenderer.invoke("remove-tag-from-folder", folderRelPath, tag),

    getMostUsedTags: (folderId?: number): Promise<DbTag[]> =>
        ipcRenderer.invoke("get-most-used-tags", folderId),

    // ── Comparisons ────────────────────────────────────────────────────────
    getSweepFile: (
        folderPrefixes: string[] | null,
        filter: FilterNode | null,
        excludeIds: number[],
        plain: boolean,
    ): Promise<unknown | null> => ipcRenderer.invoke("get-sweep-file", folderPrefixes, filter, excludeIds, plain),
    addSweepSkips: (entries: { fileId: number; weight: number }[]): Promise<void> =>
        ipcRenderer.invoke("add-sweep-skips", entries),
    heartFile: (fileId: number): Promise<boolean> => ipcRenderer.invoke("heart-file", fileId),
    getHeartQueue: (from: unknown): Promise<number[]> => ipcRenderer.invoke("get-heart-queue", from),
    getLibrarySize: (): Promise<number> => ipcRenderer.invoke("get-library-size"),
    onHeartsChanged: (callback: () => void) => {
        const handler = () => callback();
        return listen("hearts:changed", handler);
    },
    getSet: (
        from: unknown,
        size: number,
        options: unknown,
        include: number[],
        pin: number | null,
    ): Promise<unknown[] | null> => ipcRenderer.invoke("get-set", from, size, options, include, pin),

    refitSet: (
        ids: (number | null)[],
        from: unknown,
        fixed: number[],
        tiers: unknown,
    ): Promise<unknown[] | null> => ipcRenderer.invoke("refit-set", ids, from, fixed, tiers),

    recordPick: (order: number[]): Promise<unknown[] | null> => ipcRenderer.invoke("record-pick", order),

    // Tag manager

    createTag: (
        name: string, 
        categoryId: number | null,
    ): Promise<DbTag> =>
        ipcRenderer.invoke("create-tag", name, categoryId),
    
    updateTag: (
        id: number,
        name: string,
        categoryId: number | null,
    ): Promise<
        | { ok: true; tag: DbTag }
        | { ok: false; conflict: DbTag & { files: number; folders: number } }
    > => ipcRenderer.invoke("update-tag", id, name, categoryId),

    countPicks: (): Promise<number> => ipcRenderer.invoke("count-picks"),
    resetAllScores: (): Promise<boolean> => ipcRenderer.invoke("reset-all-scores"),
    getSettleStats: (): Promise<SettleStats> => ipcRenderer.invoke("get-settle-stats"),
    getCollectionRanks: (): Promise<{ ranked: number; collections: CollectionRank[] }> =>
        ipcRenderer.invoke("get-collection-ranks"),
    getLibraryRanks: (): Promise<{ ranks: [number, number][]; total: number }> =>
        ipcRenderer.invoke("get-library-ranks"),
    // ── Undo history ──
    historyList: (): Promise<HistoryItem[]> => ipcRenderer.invoke("history:list"),
    historyUndo: (): Promise<HistoryApplied | null> => ipcRenderer.invoke("history:undo"),
    historyRedo: (): Promise<HistoryApplied | null> => ipcRenderer.invoke("history:redo"),
    recordFilterStep: (label: string, before: unknown, after: unknown): Promise<void> =>
        ipcRenderer.invoke("history:record-filter", label, before, after),
    recordSelectionStep: (before: string[], after: string[]): Promise<void> =>
        ipcRenderer.invoke("history:record-selection", before, after),
    onHistoryChanged: (callback: (items: HistoryItem[]) => void) => {
        const handler = (_e: unknown, items: HistoryItem[]) => callback(items);
        return listen("history:changed", handler);
    },
    onHistoryWaiting: (callback: () => void) => {
        const handler = () => callback();
        return listen("history:waiting", handler);
    },
    /** The watcher saw a new file and is reading it (then -done). */
    onMediaIncoming: (callback: (e: { relativePath: string }) => void) => {
        const handler = (_e: unknown, d: { relativePath: string }) => callback(d);
        return listen("media:incoming", handler);
    },
    onMediaIncomingDone: (callback: (e: { relativePath: string }) => void) => {
        const handler = (_e: unknown, d: { relativePath: string }) => callback(d);
        return listen("media:incoming-done", handler);
    },
    onLibraryChanged: (callback: () => void) => {
        const handler = () => callback();
        return listen("library:changed", handler);
    },
    onHistoryApplied: (callback: (applied: HistoryApplied) => void) => {
        const handler = (_e: unknown, applied: HistoryApplied) => callback(applied);
        return listen("history:applied", handler);
    },
    /** Edit ▸ Undo / Redo (⌘Z, ⇧⌘Z) from the app menu. */
    onHistoryKey: (callback: (action: "undo" | "redo") => void) => {
        const handler = (_e: unknown, action: "undo" | "redo") => callback(action);
        return listen("history:key", handler);
    },

    // ── Model (main/model.ts) ──
    modelStatus: (): Promise<ModelStatus> => ipcRenderer.invoke("model:status"),
    modelDownload: (): Promise<void> => ipcRenderer.invoke("model:download"),
    modelCancelDownload: (): Promise<void> => ipcRenderer.invoke("model:cancel-download"),
    modelRemove: (): Promise<void> => ipcRenderer.invoke("model:remove"),
    modelRebuildIndex: (): Promise<void> => ipcRenderer.invoke("model:rebuild-index"),
    modelRedownload: (): Promise<void> => ipcRenderer.invoke("model:redownload"),
    modelSetPaused: (paused: boolean): Promise<void> => ipcRenderer.invoke("model:set-paused", paused),
    modelSetFast: (fast: boolean): Promise<void> => ipcRenderer.invoke("model:set-fast", fast),
    modelSweepOpen: (open: boolean): Promise<void> => ipcRenderer.invoke("model:sweep-open", open),
    modelSimilar: (fileId: number, candidates: number[] | null): Promise<ModelRanking> =>
        ipcRenderer.invoke("model:similar", fileId, candidates),
    modelDuplicates: (): Promise<DuplicateState> => ipcRenderer.invoke("model:duplicates"),
    modelFindDuplicates: (): Promise<DuplicateState> => ipcRenderer.invoke("model:find-duplicates"),
    modelStopDuplicates: (): Promise<void> => ipcRenderer.invoke("model:stop-duplicates"),
    onModelDuplicates: (callback: (s: DuplicateState) => void) => {
        const handler = (_: unknown, s: DuplicateState) => callback(s);
        return listen("model:duplicates", handler);
    },
    modelSearch: (text: string, candidates: number[] | null): Promise<SearchRanking> =>
        ipcRenderer.invoke("model:search", text, candidates),
    modelSearchNoes: (text: string): Promise<number[]> => ipcRenderer.invoke("model:search-noes", text),
    modelSearchNo: (text: string, fileId: number, on: boolean): Promise<void> =>
        ipcRenderer.invoke("model:search-no", text, fileId, on),
    modelSearchRecord: (text: string): Promise<void> => ipcRenderer.invoke("model:search-record", text),
    modelSearchHistory: (): Promise<string[]> => ipcRenderer.invoke("model:search-history"),
    modelSearchHistoryRemove: (text: string): Promise<void> => ipcRenderer.invoke("model:search-history-remove", text),
    modelSearchHistoryClear: (): Promise<void> => ipcRenderer.invoke("model:search-history-clear"),
    modelLearn: (force?: boolean, tagId?: number): Promise<SkillsState> =>
        ipcRenderer.invoke("model:learn", force, tagId),
    modelSkillsState: (): Promise<SkillsState> => ipcRenderer.invoke("model:skills-state"),
    // ── Taste (main/taste.ts) ──
    tasteGet: (folderPrefixes: string[] | null, filter: unknown) => ipcRenderer.invoke("taste:get", folderPrefixes, filter),
    tasteOwn: (text: string, on: boolean, folderPrefixes: string[] | null, filter: unknown): Promise<void> =>
        ipcRenderer.invoke("taste:own", text, on, folderPrefixes, filter),
    onTasteStatus: (callback: (s: { running: boolean; scope?: string; progress?: { done: number; total: number } | null }) => void) => {
        const handler = (_: unknown, s: { running: boolean; scope?: string; progress?: { done: number; total: number } | null }) => callback(s);
        return listen("taste:status", handler);
    },
    onTasteLearned: (callback: (scope: string) => void) => {
        const handler = (_: unknown, scope: string) => callback(scope);
        return listen("taste:learned", handler);
    },
    onModelSkills: (callback: (s: SkillsState) => void) => {
        const handler = (_: unknown, s: SkillsState) => callback(s);
        return listen("model:skills", handler);
    },
    onModelStatus: (callback: (s: ModelStatus) => void) => {
        const handler = (_: unknown, s: ModelStatus) => callback(s);
        return listen("model:status", handler);
    },
    // ── Measurers (main/measurers.ts) ──
    measurersStatus: () => ipcRenderer.invoke("measurers:status"),
    measurersSetOn: (ids: string[]): Promise<void> => ipcRenderer.invoke("measurers:set-on", ids),
    measurersMeasureAgain: (id: string): Promise<void> => ipcRenderer.invoke("measurers:measure-again", id),
    measurersOpenFolder: (): Promise<void> => ipcRenderer.invoke("measurers:open-folder"),
    measurersInstallPick: (): Promise<string | null> => ipcRenderer.invoke("measurers:install-pick"),
    measurersInstall: (src: string, replace: boolean) => ipcRenderer.invoke("measurers:install", src, replace),
    measurersValues: (id: string): Promise<Record<string, number | null>> => ipcRenderer.invoke("measurers:values", id),
    measurersForFile: (hash: string): Promise<{ id: string; name: string; value: number | null }[]> =>
        ipcRenderer.invoke("measurers:for-file", hash),
    onMeasurersMeasured: (callback: (m: { measurer: string; hash: string; value: number | null }) => void) => {
        const handler = (_: unknown, m: { measurer: string; hash: string; value: number | null }) => callback(m);
        return listen("measurers:measured", handler);
    },
    onMeasurersStatus: (callback: (s: unknown) => void) => {
        const handler = (_: unknown, s: unknown) => callback(s);
        return listen("measurers:status", handler);
    },
    onRanksChanged: (callback: () => void) => {
        const handler = () => callback();
        return listen("ranks:changed", handler);
    },
    countMissingFiles: (): Promise<number> =>
        ipcRenderer.invoke("count-missing-files"),
    deleteMissingFiles: (): Promise<number> =>
        ipcRenderer.invoke("delete-missing-files"),
    getTagUsage: (id: number): Promise<{ files: number; folders: number }> =>
        ipcRenderer.invoke("get-tag-usage", id),

    mergeTags: (
        sourceId: number,
        targetId: number,
    ): Promise<{ ok: true } | { ok: false; error: string }> =>
        ipcRenderer.invoke("merge-tags", sourceId, targetId),

    // Tag links ("kitten" implies "cat")
    getTagImplications: (): Promise<{ tag_id: number; implies_id: number }[]> =>
        ipcRenderer.invoke("get-tag-implications"),
    previewTagImplication: (
        tagId: number,
        impliesId: number,
        action: "add" | "remove",
    ): Promise<
        | { files: number; convertedFiles: number; convertedFolders: number }
        | { error: string }
    > => ipcRenderer.invoke("preview-tag-implication", tagId, impliesId, action),
    addTagImplication: (
        tagId: number,
        impliesId: number,
    ): Promise<{ ok: true } | { ok: false; error: string }> =>
        ipcRenderer.invoke("add-tag-implication", tagId, impliesId),
    removeTagImplication: (tagId: number, impliesId: number): Promise<void> =>
        ipcRenderer.invoke("remove-tag-implication", tagId, impliesId),

    deleteTag: (
        id: number,
    ): Promise<void> =>
        ipcRenderer.invoke("delete-tag", id),

    // Tag category manager

    getAllTagCategories: (): Promise<DbTagCategory[]> =>
        ipcRenderer.invoke("get-all-tag-categories"),

    createTagCategory: (
        name: string,
        color: string,
        icon: string
    ): Promise<DbTagCategory> =>
        ipcRenderer.invoke("create-tag-category", name, color, icon),

    updateTagCategory: (
        id: number,
        updates: {
            name?: string,
            color?: string | null,
            icon?: string | null,
            order_index?: number,
            sweep?: number
        },
    ): Promise<void> =>
        ipcRenderer.invoke("update-tag-category", id, updates),

    reorderTags: (categoryId: number | null, tagIds: number[]): Promise<void> =>
        ipcRenderer.invoke("reorder-tags", categoryId, tagIds),
    ignoreDuplicates: (fileIds: number[]): Promise<void> => ipcRenderer.invoke("ignore-duplicates", fileIds),
    getDuplicateIgnores: (): Promise<string[]> => ipcRenderer.invoke("get-duplicate-ignores"),
    setTagDescriptionOff: (tagId: number, off: boolean): Promise<void> =>
        ipcRenderer.invoke("set-tag-description-off", tagId, off),
    setTagDescription: (tagId: number, text: string): Promise<void> =>
        ipcRenderer.invoke("set-tag-description", tagId, text),
    setTagSweep: (tagId: number, on: boolean): Promise<void> =>
        ipcRenderer.invoke("set-tag-sweep", tagId, on),
    setCategoryTagsSweep: (categoryId: number, on: boolean): Promise<void> =>
        ipcRenderer.invoke("set-category-tags-sweep", categoryId, on),

    deleteTagCategory: (
        id: number,
    ): Promise<void> =>
        ipcRenderer.invoke("delete-tag-category", id),
};

if (process.contextIsolated) {
    try {
        contextBridge.exposeInMainWorld("electron", electronAPI);
        contextBridge.exposeInMainWorld("api", api);
    } catch (error) {
        console.error(error);
    }
} else {
    // @ts-ignore
    window.electron = electronAPI;
    // @ts-ignore
    window.api = api;
}
