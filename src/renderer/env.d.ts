import { CollectionField, CollectionFieldType, CollectionFacts, CollectionResult, CollectionsState, LinkSite, LinkSiteInput, DbFile, DbTag, DbFolder, DbTagCategory, PickOptions, PoolFilter, Tiers, FilterNode, RecentFilter, FilterState, TagUsage, TagCoverageRaw, TagImplication, TagImplicationPreview, FileNo, FolderNoPreview, FolderTagPreview, BatchTagResult, FolderRuleResult, HistoryItem, HistoryApplied, DbExport, ExportJob, SubfolderReport, FlattenResult, TagWebData } from "./src/shared/types/types";

export {};

/** A file's edits as Edit mode sends them. */
export interface FileEdits {
    rotation: number;
    crop: string | null;
    format: string | null;
}

export type EditPlan = { ok: true; lossy: boolean; larger: boolean } | { ok: false; reason: string };

export interface FolderNode {
    name: string;
    relativePath: string;
    children: FolderNode[];
}

declare global {
    interface Window {
        api: {
            /** Writes an entry in the error log (main/errorLog.ts). */
            logError: (text: string) => void;
            onProcessMessageSent: (
                callback: (data: { message: string, progress?: [number, number] }) => void,
            ) => () => void;
            /** Collections with files in subfolders (main/flatten.ts). */
            subfolderReports: () => Promise<SubfolderReport[]>;
            /** Keep a collection's subfolders (not asked again), or forget that. */
            keepSubfolders: (folder: string, keep: boolean) => Promise<void>;
            /** Flatten a collection: files up into it, subfolder names to the
             *  tags given (key → tag name; null: none). One undo step. */
            flattenCollection: (folder: string, tags: Record<string, string | null>) => Promise<FlattenResult>;
            /** What deleting a folder would affect (for the confirm). */
            folderDeletePreview: (folderRelPath: string) => Promise<{
                files: number;
                otherFiles: number;
                subfolders: number;
                tags: string[];
                fields: number;
                profileImage: boolean;
            } | null>;
            /** Delete a folder: its media to Unsorted ("unsort") or the Trash. */
            deleteFolder: (
                folderRelPath: string,
                mode: "trash" | "unsort",
            ) => Promise<{ ok: true } | { error: string }>;
            /** The window's own full screen (Sweep's F). */
            onFullscreenChange: (
                callback: (isFullscreen: boolean) => void,
            ) => () => void;
            

            selectRootFolder: () => Promise<string | null>;
            openLibrary: (folderPath: string) => Promise<{
                scanned: number;
                added: number;
                updated: number;
                unsupported: number;
            }>;
            getRootPath: () => Promise<string | null>;
            onLibraryInvalid: (callback: () => void) => void;
            onLibraryScanStarted: (callback: () => void) => () => void;
            onLibraryScanned: (
                callback: (
                    result: { scanned: number; added: number } | null,
                ) => void,
            ) => () => void;
            getSubfolders: () => Promise<FolderNode[]>;
            getAllActiveFiles: () => Promise<import("./types").DbFile[]>;
            getFilesInFolder: (
                folderRelPath: string,
            ) => Promise<import("./types").DbFile[]>;
            onMediaAdded: (
                callback: (file: {
                    relativePath: string;
                    hash: string;
                    mediaType: string;
                }) => void,
            ) => () => void;

            onMediaRemoved: (
                callback: (file: { relativePath: string }) => void,
            ) => () => void;

            /** A file changed in place (content baked / replaced, or its rotation setting). */
            onMediaUpdated: (
                callback: (data: {
                    relativePath: string;
                    file: DbFile | undefined;
                }) => void,
            ) => () => void;
            onMediaRenamed: (
                callback: (file: {
                    oldRelativePath: string;
                    relativePath: string;
                    hash: string;
                    mediaType: string;
                }) => void,
            ) => () => void;

            onFolderRenamed: (
                callback: (data: {
                    oldRelativePath: string;
                    relativePath: string;
                }) => void,
            ) => () => void;

            onFolderRemoved: (
                callback: (data: { relativePath: string }) => void,
            ) => () => void;

            onFolderAdded: (
                callback: (data: { relativePath: string }) => void,
            ) => () => void;

            /** Copies of videos that don't play as they are (main/playableCopy). */
            listPlayableCopies: () => Promise<{ hash: string; stage: "sound" | "silent"; path: string }[]>;
            /** Its path; "missing": the file isn't there; null: can't be made. */
            makePlayableCopy: (hash: string, stage: "sound" | "silent") => Promise<string | null>;
            /** Copies being made while views wait (main/preparing.ts): done
             *  of total since none were under way; 0 of 0 when idle. */
            preparingStatus: () => Promise<{ done: number; total: number }>;
            onPreparingStatus: (callback: (s: { done: number; total: number }) => void) => () => void;
            getThumbnailPath: (hash: string) => Promise<string | null>;
            getTags: (fileId: number) => Promise<DbTag[]>;
            addTag: (fileId: number, tag: string) => Promise<DbTag[]>;
            removeTag: (fileId: number, tag: string) => Promise<DbTag[]>;
            /** Tags often on the same files as this one, best first. */
            getRelatedTags: (tagId: number) => Promise<{ id: number; n: number }[]>;
            /** A cull round's candidates: the scope's ranked files, lowest
             *  score first (never-compared files left out). */
            /** Doubted noes (doubts) or Suggestions: where each video looks
             *  most like the tag (seconds, by file id). */
            getModelMoments: (tagId: number, which: "doubts" | "suggested") => Promise<Record<number, number>>;
            getCullFiles: (folderPrefixes: string[] | null, filter: FilterNode | null) => Promise<DbFile[]>;
            /** Sweep pass: the files a pass goes through for a tag
             *  (unordered). needs-firm leaves out yes, hard no, pass no; recheck
             *  leaves out what a rule decides. */
            getPassFiles: (
                folderPrefixes: string[] | null,
                filter: FilterNode | null,
                slot: { tagId: number; upperId: number | null },
                which: "needs-firm" | "recheck" | "all" | "model" | "doubts" | "suggested",
                /** Doubts and Suggestions: how sure the Model must be. */
                level?: "strict" | "normal" | "loose",
                /** Doubts: only the yeses, or only the noes. */
                side?: "yes" | "no",
            ) => Promise<DbFile[]>;
            /** Sweep pass: how many files each slot's pass would have (in order). */
            getPassCounts: (
                folderPrefixes: string[] | null,
                filter: FilterNode | null,
                slots: { tagId: number; upperId: number | null }[],
                which: "needs-firm" | "recheck" | "all" | "model" | "doubts" | "suggested",
                level?: "strict" | "normal" | "loose",
            ) => Promise<number[]>;
            /** Pass's Doubts: tags with doubts still standing in the
             *  scope, counted per level (starts checking tags that need it). */
            getDoubtTags: (
                folderPrefixes: string[] | null,
                filter: FilterNode | null,
            ) => Promise<{ tagId: number; strict: number; normal: number; loose: number }[]>;
            /** Pass's Suggestions: tags with suggested files still
             *  unanswered in the scope, counted per level. */
            getSuggestTags: (
                folderPrefixes: string[] | null,
                filter: FilterNode | null,
            ) => Promise<{ tagId: number; strict: number; normal: number; loose: number }[]>;
            /** A Doubts round's answer, given or kept: not doubted again. */
            markDoubtChecked: (fileId: number, tagId: number) => Promise<void>;
            /** Sweep pass: these files (order kept) that the pass still keeps. */
            prunePassList: (
                slot: { tagId: number; upperId: number | null },
                fileIds: number[],
                which: "needs-firm" | "recheck" | "all" | "model" | "doubts" | "suggested",
            ) => Promise<number[]>;
            /** Pass: of these files, the ones a folder no takes out of it. */
            passFolderRuled: (
                slot: { tagId: number; upperId: number | null },
                fileIds: number[],
                which: "needs-firm" | "recheck" | "all" | "model" | "doubts" | "suggested",
            ) => Promise<number[]>;
            /** Pass setup: the first candidate worth pairing with the tag. */
            findPassPartner: (
                folderPrefixes: string[] | null,
                filter: FilterNode | null,
                tagId: number,
                candidates: number[],
            ) => Promise<{ tagId: number; shared: number } | null>;
            /** A collection's files with no firm answer for the tag. */
            unansweredInFolder: (folderRelPath: string, tagId: number) => Promise<DbFile[]>;
            /** Sweep pass: 3 records a pass no (skipped if the file has the tag). */
            setPassNo: (fileId: number, tagId: number) => Promise<void>;
            /** Sweep pass: 2 (skip) clears a pass no. */
            clearPassNo: (fileId: number, tagId: number) => Promise<void>;
            /** Sweep pass: which of these files have a firm no for the tag
             *  (untagged only), hard (removed by hand) and/or pass. */
            getFirmNoes: (
                tagId: number,
                fileIds: number[],
            ) => Promise<{ fileId: number; hard: boolean; pass: boolean }[]>;
            /** Active files by id (order not kept), to rebuild a saved pass. */
            getFilesByIds: (fileIds: number[]) => Promise<DbFile[]>;
            /** The one unfinished Sweep pass, saved as JSON. */
            loadPassRun: () => Promise<string | null>;
            loadCullRound: () => Promise<string | null>;
            saveCullRound: (state: string) => Promise<void>;
            clearCullRound: () => Promise<void>;
            // Cull first (main/held.ts). "" is Unsorted.
            heldFolders: () => Promise<{ folder: string; count: number }[]>;
            heldFiles: (folder: string) => Promise<DbFile[]>;
            loadHeldCull: (folder: string) => Promise<string | null>;
            saveHeldCull: (folder: string, state: string) => Promise<void>;
            clearHeldCull: (folder: string) => Promise<void>;
            getFolderHoldNew: (folder: string) => Promise<boolean>;
            setFolderHoldNew: (folder: string, on: boolean) => Promise<void>;
            /** The marked files go, the folder's other held files are
             *  released (one undo step). Names that couldn't be deleted. */
            finishHeldCull: (folder: string, deleteIds: number[]) => Promise<string[]>;
            onHeldChanged: (callback: () => void) => () => void;
            savePassRun: (state: string) => Promise<void>;
            clearPassRun: () => Promise<void>;
            /** What per-tag coverage is worked out from (threshold applied
             *  in the renderer), over the library or a scope. */
            /** A duplicates round's end: merges, then the dropped copies go; names that couldn't. */
            duplicatesFinish: (merges: { keep: number; drop: number }[], apart: [number, number][]) => Promise<string[]>;
            getTagWeb: (folderPrefixes?: string[] | null, filter?: FilterNode | null) => Promise<TagWebData>;
            getTagCoverage: (
                folderPrefixes?: string[] | null,
                filter?: FilterNode | null,
            ) => Promise<TagCoverageRaw>;
            getAllTags: () => Promise<DbTag[]>;
            /** Swaps out a folder no for the same tag; refused when the
             *  folder would contradict itself. */
            addTagToFolder: (
                folderRelPath: string,
                tag: string,
            ) => Promise<FolderRuleResult>;
            getFolderNoes: (folderRelPath: string) => Promise<DbTag[]>;
            /** What adding a folder no would take off files (or why it can't). */
            previewFolderTag: (folderRelPath: string, tag: string) => Promise<FolderTagPreview | { error: string }>;
            previewFolderNo: (
                folderRelPath: string,
                tag: string,
            ) => Promise<FolderNoPreview | { error: string }>;
            addFolderNo: (folderRelPath: string, tag: string) => Promise<FolderRuleResult>;
            removeFolderNo: (folderRelPath: string, tag: string) => Promise<void>;
            /** A file's firm noes: its own and from its folder. */
            getFileNoes: (fileId: number) => Promise<FileNo[]>;
            /** Back to unchecked for that tag (hard, pass and Sweep time). */
            clearFileNo: (fileId: number, tagId: number) => Promise<void>;
            /** What a batch would do, per tag (see batchApply). */
            previewBatchApply: (
                selected: number[],
                rest: number[],
                tags: string[],
                mode: "yes" | "no",
            ) => Promise<BatchTagResult[]>;
            /** Batch Tag: selected get the tags (yes) or noes (no); the rest
             *  get the opposite where undecided. `keep`: selected files that
             *  disagree stay as they are. One undo entry. */
            batchApply: (
                selected: number[],
                rest: number[],
                tags: string[],
                mode: "yes" | "no",
                keep: boolean,
            ) => Promise<BatchTagResult[]>;
            /** What batchFolder would do, leaving the files that disagree. */
            previewBatchFolder: (
                folderRelPath: string,
                tagId: number,
                mode: "yes" | "no",
            ) => Promise<{ total: number; result: BatchTagResult }>;
            /** The answer on each of a collection's files now (no rule). */
            batchFolder: (
                folderRelPath: string,
                tagId: number,
                mode: "yes" | "no",
                keep: boolean,
            ) => Promise<BatchTagResult>;
            countFolderFiles: (folderRelPath: string) => Promise<number>;
            /** Folder tag/no → each file's own tag / no; returns file count. */
            convertFolderRule: (folderRelPath: string, tag: string, kind: "tag" | "no") => Promise<number>;
            getConflictFiles: (
                tagId: number,
                folderPrefixes?: string[] | null,
                filter?: FilterNode | null,
            ) => Promise<(DbFile & { reason: string })[]>;
            getFolderTags: (folderRelPath: string) => Promise<DbTag[]>;
            removeTagFromFolder: (
                folderRelPath: string,
                tag: string,
            ) => Promise<void>;
            getMostUsedTags: (folderId?: number) => Promise<DbTag[]>;
            getFileIdsByFilter: (filter: FilterNode | null) => Promise<number[]>;
            getRecentFilters: () => Promise<RecentFilter[]>;
            /** The filter on screen (main keeps it, for Recent). */
            setCurrentFilter: (tree: FilterNode | null) => void;
            /** The filter on screen is used: into Recent. */
            commitFilter: () => Promise<void>;
            /** Active files matching a filter: library-wide, and within the folders (null if none). */
            countFilter: (
                filter: FilterNode | null,
                folderPrefixes: string[] | null,
            ) => Promise<{ matches: number; total: number; inFolders: number | null; unmeasured: number }>;
            /** Sweep's next file: little-seen files first, settled ones
             *  rarely; `plain` (overlay hidden): any at random. */
            getSweepFile: (
                folderPrefixes: string[] | null,
                filter: FilterNode | null,
                excludeIds: number[],
                plain: boolean,
            ) => Promise<import("./types").DbFile | null>;
            /** Sweep: time on screen without a heart, weighted by screen share. */
            addSweepSkips: (entries: { fileId: number; weight: number }[]) => Promise<void>;
            /** "Place this properly": into Compare's queue. False: nothing
             *  changed (already waiting, hearted this session). */
            heartFile: (fileId: number) => Promise<boolean>;
            /** Hearted files in this Compare pool still waiting, first first. */
            getHeartQueue: (from: PoolFilter) => Promise<number[]>;
            /** How many files the library has (active ones): what the top
             *  and bottom sizes are a share of. */
            getLibrarySize: () => Promise<number>;
            onHeartsChanged: (callback: () => void) => () => void;
            /** The next files to compare (`include`: with these, if they fit;
             *  `pin`: with this one, whatever the filters say). */
            getSet: (
                from: PoolFilter,
                size: number,
                options: PickOptions,
                include: number[],
                pin: number | null,
            ) => Promise<DbFile[] | null>;
            /** Keeps the files that still fit in their places, filling the rest (null: a place to fill). */
            refitSet: (
                ids: (number | null)[],
                from: PoolFilter,
                fixed: number[],
                tiers: Tiers,
            ) => Promise<DbFile[] | null>;
            /** A pick: the first is the best of these. Returns them as they are now. */
            recordPick: (order: number[]) => Promise<{ files: DbFile[]; placed: { id: number; rank: number }[] } | null>;
            /** Collection fields, sites and every collection's values. */
            collectionsState: () => Promise<CollectionsState>;
            /** Facts worked out from each collection's files (Unsorted too). */
            collectionFacts: () => Promise<CollectionFacts[]>;
            createCollectionField: (input: {
                name: string;
                type: CollectionFieldType;
                multi: boolean;
                everywhere: boolean;
            }) => Promise<CollectionResult<{ field: CollectionField }>>;
            renameCollectionField: (id: number, name: string) => Promise<CollectionResult>;
            setCollectionFieldEverywhere: (id: number, on: boolean) => Promise<void>;
            /** What changing a field's type / several values would drop. */
            collectionFieldChangePreview: (
                id: number,
                type: CollectionFieldType,
                multi: boolean,
            ) => Promise<{ dropped: { collection: string; value: string }[] }>;
            changeCollectionField: (id: number, type: CollectionFieldType, multi: boolean) => Promise<CollectionResult>;
            /** How many collections have a value for the field. */
            collectionFieldUsage: (id: number) => Promise<number>;
            deleteCollectionField: (id: number) => Promise<void>;
            reorderCollectionFields: (ids: number[]) => Promise<void>;
            /** A collection's values for a field, replaced (one undo step). */
            setCollectionValues: (
                path: string,
                fieldId: number,
                values: string[],
            ) => Promise<CollectionResult<{ values: string[] }>>;
            createLinkSite: (input: LinkSiteInput) => Promise<CollectionResult<{ site: LinkSite }>>;
            updateLinkSite: (id: number, input: LinkSiteInput) => Promise<CollectionResult>;
            deleteLinkSite: (id: number) => Promise<void>;
            reorderLinkSites: (ids: number[]) => Promise<void>;
            setFolderProfileImage: (
                folderRelPath: string,
                hash: string | null,
            ) => Promise<void>;
            getFolder: (folderRelPath: string) => Promise<DbFolder | null>;
            renameFolder: (
                oldRelPath: string,
                newName: string,
            ) => Promise<
                { ok: true; newRelPath: string } | { ok: false; error: string }
            >;
            openExternal: (url: string) => Promise<void>;
            showInFolder: (absolutePath: string) => Promise<void>;
            createFolder: (
                name: string,
            ) => Promise<{ relativePath: string } | { error: string }>;
            /** Makes the folder and moves the files in: one undo step. */
            /** `hold`: Cull first (the files arrive held, main/held.ts). */
            moveIntoNewFolder: (
                absPaths: string[],
                name: string,
                hold?: boolean,
            ) => Promise<{ relativePath: string; moved: number; errors: string[] } | { error: string }>;
            /** `enforceNoes`: the user agreed to lose own tags the target
             *  folder's noes rule out. */
            moveIntoFolder: (
                absPaths: string[],
                targetFolder: string,
                enforceNoes?: boolean,
                hold?: boolean,
            ) => Promise<{ moved: number; errors: string[] }>;
            /** Library files that clash with the target's rules: own tags its
             *  noes rule out (`tags`), own noes on tags it gives (`cleared`). */
            previewMoveIntoFolder: (
                absPaths: string[],
                targetFolder: string,
            ) => Promise<{ absPath: string; fileId: number; filename: string; tags: string[]; cleared: string[] }[]>;
            getPathForFile: (file: File) => string;
            getSettingsSync: () => Record<string, unknown>;
            saveSettings: (settings: Record<string, unknown>) => Promise<void>;
            getRootFiles: () => Promise<DbFile[]>;
            countRootFiles: () => Promise<number>;
            fileReplace: (
                oldRelPath: string,
                newAbsPath: string,
            ) => Promise<DbFile>;
            /** One more quarter turn counter-clockwise on the file's rotation setting. */
            turnFile: (fileId: number) => Promise<DbFile>;
            bakePlan: (fileId: number) => Promise<EditPlan>;
            /** How writing these edits (or the saved ones) would go. */
            editPlan: (fileId: number, draft?: FileEdits) => Promise<EditPlan>;
            /** Edit mode's Done: the file's edits as one undo entry. */
            setFileEdits: (fileId: number, edits: FileEdits) => Promise<DbFile>;
            formatChoices: (mediaType: DbFile["media_type"]) => Promise<string[]>;
            fileEditsByHash: (hash: string) => Promise<{ rotation: number; crop: string | null }>;
            listExports: () => Promise<DbExport[]>;
            exportJobs: () => Promise<ExportJob[]>;
            startExport: (
                fileId: number,
            ) => Promise<
                | { kind: "existing"; export: DbExport }
                | { kind: "queued"; job: ExportJob }
                | { kind: "error"; reason: string }
            >;
            cancelExport: (jobId: number) => Promise<void>;
            deleteExports: (ids: number[]) => Promise<void>;
            dragExportOut: (e: DbExport) => void;
            onExportJobs: (callback: (jobs: ExportJob[]) => void) => () => void;
            onExportDone: (callback: (d: { export: DbExport }) => void) => () => void;
            onExportsChanged: (callback: () => void) => () => void;
            bakeFile: (fileId: number) => Promise<DbFile>;
            openFile: () => Promise<string | null>;
            deleteFile: (fileId: number) => Promise<void>;
            /** Several files as one undo entry; resolves to the names that failed. */
            deleteFiles: (fileIds: number[]) => Promise<string[]>;
            copyFileToClipboard: (filePath: string) => Promise<boolean>;
            dragFileOut: (file: DbFile) => void;
            dragFilesOut: (files: DbFile[]) => void;

            // Tag CRUD
            createTag: (name: string, categoryId: number | null) => Promise<DbTag>;
            updateTag: (
                id: number,
                name: string,
                categoryId: number | null,
            ) => Promise<
                | { ok: true; tag: DbTag }
                | { ok: false; conflict: DbTag & TagUsage }
            >;
            getTagUsage: (id: number) => Promise<TagUsage>;
            countMissingFiles: () => Promise<number>;
            countPicks: () => Promise<number>;
            /** All scores back to the start; false: the backup failed, nothing done. */
            resetAllScores: () => Promise<boolean>;
            getLibraryRanks: () => Promise<{ ranks: [number, number][]; total: number }>;
            getSettleStats: () => Promise<import("./src/shared/types/types").SettleStats>;
            getCollectionRanks: () => Promise<{
                ranked: number;
                collections: import("./src/shared/types/types").CollectionRank[];
            }>;
            onRanksChanged: (callback: () => void) => () => void;

            // Model (main/model.ts)
            modelStatus: () => Promise<import("./src/shared/types/types").ModelStatus>;
            modelDownload: () => Promise<void>;
            modelCancelDownload: () => Promise<void>;
            modelRemove: () => Promise<void>;
            modelRebuildIndex: () => Promise<void>;
            modelRedownload: () => Promise<void>;
            modelSetPaused: (paused: boolean) => Promise<void>;
            modelSetFast: (fast: boolean) => Promise<void>;
            modelSweepOpen: (open: boolean) => Promise<void>;
            /** `candidates` null: the whole library. */
            modelSearch: (
                text: string,
                candidates: number[] | null,
            ) => Promise<{
                order: number[];
                moments: Record<number, number>;
                error?: string;
                /** How many at the top are likely matches. */
                sure: number;
                /** Files marked "not this": left out. */
                hidden: number[];
                /** Files the Model hasn't read yet (at the end of order). */
                unread: number;
            }>;
            /** Files marked "not this" for the words. */
            modelSearchNoes: (text: string) => Promise<number[]>;
            modelSearchNo: (text: string, fileId: number, on: boolean) => Promise<void>;
            modelSearchRecord: (text: string) => Promise<void>;
            modelSearchHistory: () => Promise<string[]>;
            modelSearchHistoryRemove: (text: string) => Promise<void>;
            modelSearchHistoryClear: () => Promise<void>;
            modelSimilar: (
                fileId: number,
                candidates: number[] | null,
            ) => Promise<{ order: number[]; moments: Record<number, number>; error?: string }>;
            modelDuplicates: () => Promise<import("./src/shared/types/types").DuplicateState>;
            modelFindDuplicates: () => Promise<import("./src/shared/types/types").DuplicateState>;
            modelStopDuplicates: () => Promise<void>;
            onModelDuplicates: (callback: (s: import("./src/shared/types/types").DuplicateState) => void) => () => void;
            /** Checks the tags that need it (force: any with new answers;
             *  with tagId, only that one). */
            modelLearn: (force?: boolean, tagId?: number) => Promise<import("./src/shared/types/types").SkillsState>;
            /** Taste in a selection (main/taste.ts); learns it if due. */
            tasteGet: (
                folderPrefixes: string[] | null,
                filter: FilterNode | null,
            ) => Promise<import("./src/shared/types/types").TasteState>;
            /** Adds a phrase to test (or takes it away); learns again. */
            tasteOwn: (text: string, on: boolean, folderPrefixes: string[] | null, filter: FilterNode | null) => Promise<void>;
            onTasteStatus: (
                callback: (s: { running: boolean; scope?: string; progress?: { done: number; total: number } | null }) => void,
            ) => () => void;
            onTasteLearned: (callback: (scope: string) => void) => () => void;
            /** The checks as they stand, without starting any. */
            modelSkillsState: () => Promise<import("./src/shared/types/types").SkillsState>;
            onModelSkills: (
                callback: (s: import("./src/shared/types/types").SkillsState) => void,
            ) => () => void;
            onModelStatus: (callback: (s: import("./src/shared/types/types").ModelStatus) => void) => () => void;
            /** Measurers (main/measurers.ts): looks in their folder again. */
            measurersStatus: () => Promise<import("./src/shared/types/types").MeasurersState>;
            measurersSetOn: (ids: string[]) => Promise<void>;
            measurersMeasureAgain: (id: string) => Promise<void>;
            measurersOpenFolder: () => Promise<void>;
            /** Picks a measurer zip or folder to install (null: cancelled). */
            measurersInstallPick: () => Promise<string | null>;
            /** Installs it under its own name; one there already: exists, unless replacing. */
            measurersInstall: (
                src: string,
                replace: boolean,
            ) => Promise<
                | { ok: true; id: string; name: string }
                | { ok: false; exists: { id: string; name: string } }
                | { ok: false; problem: string }
            >;
            /** Every number a measurer has given (content hash → value; null: none). */
            measurersValues: (id: string) => Promise<Record<string, number | null>>;
            /** One file's numbers, by measurer (null: none); measured ones only. */
            measurersForFile: (hash: string) => Promise<{ id: string; name: string; value: number | null }[]>;
            onMeasurersStatus: (callback: (s: import("./src/shared/types/types").MeasurersState) => void) => () => void;
            onMeasurersMeasured: (
                callback: (m: { measurer: string; hash: string; value: number | null }) => void,
            ) => () => void;

            // Undo history (see main/undo.ts)
            historyList: () => Promise<HistoryItem[]>;
            historyUndo: () => Promise<HistoryApplied | null>;
            historyRedo: () => Promise<HistoryApplied | null>;
            /** View-state steps in the undo history (see main/undo.ts). */
            recordFilterStep: (
                label: string,
                before: FilterState,
                after: FilterState,
            ) => Promise<void>;
            recordSelectionStep: (before: string[], after: string[]) => Promise<void>;
            onHistoryChanged: (callback: (items: HistoryItem[]) => void) => () => void;
            onHistoryApplied: (callback: (applied: HistoryApplied) => void) => () => void;
            /** An undo/redo is waiting for the watcher to catch up. */
            onHistoryWaiting: (callback: () => void) => () => void;
            /** A new undoable change was made (in any view). */
            onLibraryChanged: (callback: () => void) => () => void;
            onMediaIncoming: (callback: (e: { relativePath: string }) => void) => () => void;
            onMediaIncomingDone: (callback: (e: { relativePath: string }) => void) => () => void;
            /** Edit ▸ Undo / Redo (⌘Z, ⇧⌘Z) from the app menu. */
            onHistoryKey: (callback: (action: "undo" | "redo") => void) => () => void;
            deleteMissingFiles: () => Promise<number>;
            /** A collection's next unsettled file to place. */
            mergeTags: (
                sourceId: number,
                targetId: number,
            ) => Promise<{ ok: true } | { ok: false; error: string }>;

            // Tag links ("kitten" implies "cat")
            getTagImplications: () => Promise<TagImplication[]>;
            previewTagImplication: (
                tagId: number,
                impliesId: number,
                action: "add" | "remove",
            ) => Promise<TagImplicationPreview | { error: string }>;
            addTagImplication: (
                tagId: number,
                impliesId: number,
            ) => Promise<{ ok: true } | { ok: false; error: string }>;
            removeTagImplication: (tagId: number, impliesId: number) => Promise<void>;
            deleteTag: (id: number) => Promise<void>;

            // Category CRUD
            getAllTagCategories: () => Promise<DbTagCategory[]>;
            createTagCategory: (name: string, color: string, icon: string) => Promise<DbTagCategory>;
            updateTagCategory: (id: number, updates: { name?: string; color?: string | null; icon?: string | null, order_index?: number, sweep?: number }) => Promise<void>;
            reorderTags: (categoryId: number | null, tagIds: number[]) => Promise<void>;
            ignoreDuplicates: (fileIds: number[]) => Promise<void>;
            getDuplicateIgnores: () => Promise<string[]>;
            setTagDescription: (tagId: number, text: string) => Promise<void>;
            setTagDescriptionOff: (tagId: number, off: boolean) => Promise<void>;
            setTagSweep: (tagId: number, on: boolean) => Promise<void>;
            setCategoryTagsSweep: (categoryId: number, on: boolean) => Promise<void>;
            deleteTagCategory: (id: number) => Promise<void>;

            // file drag out
            dragFileOut: (file: DbFile) => Promise<void>;
        };
    }
}
