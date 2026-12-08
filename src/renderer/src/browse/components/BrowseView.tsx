import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDataVersion, useHistoryVersion } from "@renderer/hooks/useHistoryVersion";
import type {
    DbFile,
    FilterNode,
    DbFolderMetadata,
    DbTag,
    DbTagWithCategory,
    View,
} from "../../shared/types/types";
import { TagPill } from "@renderer/components/TagPill";
import MediaTile from "./MediaTile";
import { useStatus } from "../../contexts/StatusContext";
import { SortMode } from "../types/browserTypes";
import { SORTS, sortFiles } from "@renderer/lib/sorts";
import BrowseRow from "./BrowseRow";
import MetadataView from "./MetadataView";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useTags } from "@renderer/contexts/TagsContext";
import { toMediaUrl } from "@renderer/lib/media";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { SlotResolver } from "@renderer/hooks/useScrollSlots";
import ScrollView from "@renderer/components/ScrollView";
import type { TileShape } from "@renderer/media/MediaLayer";
import { turnedAspect } from "@renderer/lib/turn";
import { INSPECT_MS, INSPECT_OUT_MS } from "@renderer/lib/inspect";
import { searchTags } from "@renderer/lib/tagSearch";
import { tagDescription } from "@renderer/lib/tagDescription";
import { showInFolder } from "@renderer/lib/filesystem";
import { TagIcon } from "@renderer/components/icons/TagIcon";
import { usePreloadNext } from "@renderer/hooks/usePreloadNext";
import FolderTagPanel from "./FolderTagPanel";
import { isEditable, setUndoOverride } from "@renderer/lib/undoOverride";
import { useGuardedMove } from "@renderer/hooks/useGuardedMove";
import { heartFile } from "@renderer/lib/heart";
import { KEYS, isTyping } from "@renderer/lib/keys";
import ConfirmDialog from "@renderer/components/ConfirmDialog";
import { usePin } from "@renderer/contexts/PinContext";
import { useSimilarRequest } from "@renderer/contexts/SimilarRequestContext";
import ThumbnailImage from "@renderer/shared/components/ThumbnailImage";
import SearchHistory from "./SearchHistory";
import { useModelStatus } from "@renderer/hooks/useModelStatus";

// ─── BrowseView ───────────────────────────────────────────────────────────────

const getDisplayFolder = (path: string): string | null => {
    const [top] = path.split("/").filter(Boolean);
    return top ?? null;
};

export default function BrowseView({
    active,
    setView,
}: {
    active: boolean;
    setView: (view: View) => void;
}): JSX.Element {
    const [fields, setFields] = useState<
        { key: string; value: string; type: string }[]
    >([]);
    const [folderProfileHash, setFolderProfileHash] = useState<string | null>(
        null,
    );
    const [folderProfileMap, setFolderProfileMap] = useState<
        Record<string, string | null>
    >({});
    const [metadataFields, setMetadataFields] = useState<string[]>([]); // for autocomplete
    const [metadata, setMetadata] = useState<DbFolderMetadata | null>(null);
    const [editingMetadata, setEditingMetadata] = useState(false);
    // Deleting the open folder: first what to do with its files, then a
    // confirm listing everything it affects.
    const [folderDelete, setFolderDelete] = useState<
        | { step: "choose"; folder: string; files: number }
        | {
              step: "confirm";
              folder: string;
              mode: "trash" | "unsort";
              preview: NonNullable<Awaited<ReturnType<typeof window.api.folderDeletePreview>>>;
          }
        | null
    >(null);
    const [draftProfileImage, setDraftProfileImage] = useState<
        string | undefined
    >();
    // However editing ends (Save, Cancel, another folder, an undo), the
    // picked picture goes with it, or its tile stays highlighted.
    useEffect(() => {
        if (!editingMetadata) setDraftProfileImage(undefined);
    }, [editingMetadata]);
    // Nothing in the editor is saved until Save, so the app's history has
    // nothing of it to undo: while it's open (and Browse is on screen), ⌘Z
    // outside a text box abandons the edit (picture pick included) and
    // closes the editor. ⇧⌘Z has nothing to redo.
    useEffect(() => {
        if (!editingMetadata || !active) return;
        return setUndoOverride((action) => {
            if (isEditable(document.activeElement)) return "pass";
            if (action === "redo") return "empty";
            setEditingMetadata(false);
            setRenameError(null);
            return "done";
        });
    }, [editingMetadata, active]);
    const [draftName, setDraftName] = useState<string>("");
    const [renameError, setRenameError] = useState<string | null>(null);

    const [folderTags, setFolderTags] = useState<DbTag[]>([]);

    const [files, setFiles] = useState<DbFile[]>([]);
    // The grid unmounts while a file is open; coming back puts it where it
    // was. A different folder starts at the top.
    const listScroll = useRef(0);
    const saveScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
        listScroll.current = e.currentTarget.scrollTop;
    }, []);
    const restoreScroll = useCallback((el: HTMLDivElement | null) => {
        if (el) el.scrollTop = listScroll.current;
    }, []);
    const [browseScrollIndex, setBrowseScrollIndex] = useState<number | null>(
        null,
    );
    // The file view as an inspection, over the grid (which stays, dimmed):
    // the file's one player flies from its hover zoom, or grows from its
    // tile (`arrive`, its thumbnail `poster` the player's loading picture),
    // and on closing shrinks back onto the tile of the file then on screen.
    const [fileView, setFileView] = useState<{
        closing: boolean;
        shown: boolean;
        arrive: TileShape | null;
        poster?: string;
    } | null>(null);
    const fileViewRef = useRef(fileView);
    fileViewRef.current = fileView;
    const browseBoxRef = useRef<HTMLDivElement>(null);
    // A tile's (or row's) thumbnail, as a plain picture of its file: its box
    // (the picture is drawn cover in it) and the picture's shape as drawn.
    const tileAt = (index: number): { el: HTMLElement; shape: TileShape | null; poster?: string } | null => {
        const el = browseBoxRef.current?.querySelector<HTMLElement>(`[data-browse-index="${index}"]`);
        if (!el) return null;
        const img = el.querySelector<HTMLImageElement>("img");
        const file = sortedFilesRef.current[index];
        if (!img || !file || !img.naturalWidth || !img.naturalHeight) return { el, shape: null };
        const box = img.closest<HTMLElement>("[data-turn-box]") ?? img;
        const rect = box.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return { el, shape: null };
        const a = img.naturalWidth / img.naturalHeight;
        return { el, shape: { rect, aspect: turnedAspect(file, a) }, poster: img.src };
    };
    const openFileView = (index: number) => {
        if (fileViewRef.current) return;
        const t = tileAt(index);
        setFileView({ closing: false, shown: false, arrive: t?.shape ?? null, poster: t?.poster });
        setBrowseScrollIndex(index);
    };
    // Closing: the tile of the file on screen is brought into view first, so
    // the player has it to land on.
    const closeFileView = () => {
        const fv = fileViewRef.current;
        if (!fv || fv.closing) return;
        if (browseScrollIndex !== null) tileAt(browseScrollIndex)?.el.scrollIntoView({ block: "nearest" });
        setFileView({ ...fv, closing: true });
    };
    // Gone at once (another folder, nothing left to show).
    const dropFileView = () => {
        setFileView(null);
        setBrowseScrollIndex(null);
    };

    // ── Selection ───────────────────────────────────────────────────────────
    // ⌘-click toggles a file; "Select" mode makes plain clicks toggle too.
    // The selection can be batch tagged, or dragged (to a folder / out).
    const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
    const [selectMode, setSelectMode] = useState(false);

    const [showTagPanel, setShowTagPanel] = useState<boolean>(false);
    // Files waiting on the delete confirm: one from a tile's trash button,
    // or the whole selection.
    const [deleting, setDeleting] = useState<DbFile[] | null>(null);

    const { pin } = usePin();
    const pinAndCompare = (file: DbFile) => {
        pin(file);
        setView("compare");
    };

    const { setStatus, resetStatus } = useStatus();
    const { guardedMove, moveDialog } = useGuardedMove();
    const {
        rootPath,
        activeFolder,
        setActiveFolder,
        handleFolderMetadataChanged,
        showUnsorted,
        setShowUnsorted,
    } = useFolders();
    useEffect(() => {
        listScroll.current = 0;
    }, [activeFolder, showUnsorted]);
    const { refreshTags, activeFilter, filter, loadedFeed, applyFilter, clearFilter, allTags, tagMap } = useTags();
    const {
        tileSize,
        browseSortMode: sortMode,
        setBrowseSortMode: setSortMode,
        browseSortDirection: sortDirection,
        setBrowseSortDirection: setSortDirection,
        browseViewMode: viewMode,
        setBrowseViewMode: setViewMode,
    } = useSettings();

    //get files on mount, clear browseScroll
    useEffect(() => {
        getFilesForFolder(activeFolder, activeFilter, showUnsorted);
        setFileView(null);
        setBrowseScrollIndex(null);
    }, [rootPath, activeFolder, activeFilter, showUnsorted]);

    // The launch-time catch-up scan can add, move or drop files in bulk
    // without per-file events: reload the list once it's done.
    useEffect(() => {
        return window.api.onLibraryScanned((result) => {
            if (result)
                getFilesForFolder(activeFolder, activeFilter, showUnsorted);
        });
    }, [activeFolder, activeFilter, showUnsorted]);

    // G: the tile (or row) under the mouse in the file view, as in Sweep,
    // Pass and Compare; G again, or Esc, closes it. R: turns the tile (or
    // row) under the mouse, zoomed or not (one undo step per press). S:
    // hearts it (a stamp on it). Not while picking a folder picture. (An open tag picker keeps Esc for
    // itself.)
    useEffect(() => {
        if (!active || editingMetadata) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
            if (document.querySelector("[data-modal]")) return;
            if (browseScrollIndex !== null) {
                if (e.code !== "KeyG" && e.code !== "Escape") return;
                e.preventDefault();
                closeFileView();
                return;
            }
            if (e.code !== "KeyG" && e.code !== KEYS.rotate && e.code !== KEYS.heart) return;
            const el = document.querySelector<HTMLElement>("[data-browse-index]:hover");
            if (!el) return;
            e.preventDefault();
            const index = Number(el.dataset.browseIndex);
            if (e.code === KEYS.heart) {
                const file = sortedFilesRef.current[index];
                if (file) heartFile(file, el);
                return;
            }
            if (e.code === KEYS.rotate) {
                const file = sortedFilesRef.current[index];
                if (file) window.api.turnFile(file.id).catch((err: unknown) => console.error("Rotate failed:", err));
                return;
            }
            openFileView(index);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active, browseScrollIndex, editingMetadata]);

    // Files the watcher has seen but is still reading (a drop from outside
    // the library, a Finder copy): the folder says they're coming instead
    // of looking empty for a moment.
    const [incoming, setIncoming] = useState<Set<string>>(new Set());
    useEffect(() => {
        setIncoming(new Set());
        const offIn = window.api.onMediaIncoming(({ relativePath }) =>
            setIncoming((s) => new Set(s).add(relativePath)),
        );
        // Done reading: it leaves once it's in the grid (below), or after a
        // moment if it never shows (refused, or not in this view). Dropping
        // it straight away left "No media found" up until the list reloaded.
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const offDone = window.api.onMediaIncomingDone(({ relativePath }) => {
            const t = setTimeout(() => {
                timers.delete(t);
                setIncoming((s) => {
                    if (!s.has(relativePath)) return s;
                    const next = new Set(s);
                    next.delete(relativePath);
                    return next;
                });
            }, 1500);
            timers.add(t);
        });
        return () => {
            offIn();
            offDone();
            timers.forEach(clearTimeout);
        };
    }, [rootPath]);
    useEffect(() => {
        if (incoming.size === 0) return;
        const shown = new Set(files.map((f) => f.path));
        if (![...incoming].some((p) => shown.has(p))) return;
        setIncoming((s) => new Set([...s].filter((p) => !shown.has(p))));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [files]);
    const incomingHere = [...incoming].filter((p) =>
        showUnsorted ? !p.includes("/") : activeFolder ? p.startsWith(activeFolder + "/") : true,
    ).length;
    const addingNote =
        incomingHere > 0 ? `Adding ${incomingHere} file${incomingHere === 1 ? "" : "s"}…` : null;

    // An undo/redo can change which files match the tag filter.
    const historyVersion = useHistoryVersion();
    // Scores move for files that weren't picked too (every pick is weighed
    // together): the list takes the fresh ones, once Browse is up.
    const scoresStale = useRef(false);
    const freshScores = useRef<() => void>(() => {});
    freshScores.current = () => {
        if (!active) {
            scoresStale.current = true;
            return;
        }
        scoresStale.current = false;
        window.api
            .getFilesByIds(filesForScores.current.map((f) => f.id))
            .then((rows) => {
                const byId = new Map(rows.map((r) => [r.id, r]));
                setFiles((prev) => {
                    let changed = false;
                    const next = prev.map((f) => {
                        const r = byId.get(f.id);
                        if (!r || (r.elo_score === f.elo_score && r.comparison_count === f.comparison_count)) return f;
                        changed = true;
                        return { ...f, elo_score: r.elo_score, comparison_count: r.comparison_count };
                    });
                    return changed ? next : prev;
                });
            })
            .catch(() => {});
    };
    const filesForScores = useRef(files);
    filesForScores.current = files;
    useEffect(() => {
        if (active && scoresStale.current) freshScores.current();
    }, [active]);
    useEffect(() => {
        let t: ReturnType<typeof setTimeout> | null = null;
        const off = window.api.onRanksChanged(() => {
            if (t) clearTimeout(t);
            t = setTimeout(() => freshScores.current(), 300);
        });
        return () => {
            off();
            if (t) clearTimeout(t);
        };
    }, []);
    useEffect(() => {
        if (historyVersion > 0) getFilesForFolder(activeFolder, activeFilter, showUnsorted);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [historyVersion]);

    const handleDelete = async () => {
        if (!deleting) return;
        const files = deleting;
        setDeleting(null);
        // All in one call: one undo entry.
        let failed: string[] = [];
        try {
            failed = await window.api.deleteFiles(files.map((f) => f.id));
        } catch (error) {
            console.error("Failed to delete files:", error);
            failed = files.map((f) => f.filename);
        }
        if (failed.length > 0) {
            setStatus(
                `Couldn't move to trash: ${failed.slice(0, 3).join(", ")}${
                    failed.length > 3 ? ` and ${failed.length - 3} more` : ""
                }`,
            );
        }
    };

    useEffect(() => {
        const loadProfiles = async () => {
            const folders = Array.from(
                new Set(
                    files.map((f) => getDisplayFolder(f.path)).filter(Boolean),
                ),
            );

            const entries = await Promise.all(
                folders.map(async (folder) => {
                    const data = folder
                        ? await window.api.getFolder(folder)
                        : null;
                    return [folder, data?.profile_image_hash ?? null];
                }),
            );

            setFolderProfileMap(Object.fromEntries(entries));
        };

        if (!activeFolder && files.length > 0) {
            loadProfiles();
        }
    }, [files, activeFolder]);

    const getFilesForFolder = useCallback(
        async (
            folder: string | null,
            filter: FilterNode | null,
            unsorted = false,
        ) => {
            setActiveFolder(folder);
            const result: DbFile[] = unsorted
                ? await window.api.getRootFiles()
                : folder
                  ? await window.api.getFilesInFolder(folder)
                  : await window.api.getAllActiveFiles();

            //filter on tags
            if (filter) {
                const tagMatchFileIds = await window.api.getFileIdsByFilter(filter);
                const tagMatchSet = new Set(tagMatchFileIds);
                const filteredResult = result.filter((f) => {
                    return tagMatchSet.has(f.id);
                });
                setFiles(filteredResult);
            } else {
                setFiles(result);
            }
        },
        [],
    );

    //load folder metadata on folder change
    useEffect(() => {
        if (!activeFolder) {
            setFields([]);
            setFolderProfileHash(null);
            setFolderTags([]);
            setMetadataFields([]);
            setEditingMetadata(false);
            setRenameError(null);
            return;
        }

        const load = async () => {
            try {
                const [dbFields, dbFolder, tags, fieldNames] =
                    await Promise.all([
                        window.api.getFolderMetadata(activeFolder),
                        window.api.getFolder(activeFolder),
                        window.api.getFolderTags(activeFolder),
                        window.api.getMetadataFields(),
                    ]);
                setFields(dbFields);
                setFolderTags(tags);
                setMetadataFields(fieldNames);
                setFolderProfileHash(dbFolder?.profile_image_hash ?? null);
            } catch {
                setFields([]);
                setFolderProfileHash(null);
                setFolderTags([]);
            }
        };

        load();
        setEditingMetadata(false);
        setRenameError(null);
        // historyVersion: an undo/redo may have changed the folder's tags,
        // metadata or picture.
    }, [rootPath, activeFolder, historyVersion]);

    // A change made in another view (a tag link in Tag Manager) can change
    // this folder's tags while Browse sits hidden: refetch just those.
    const dataVersion = useDataVersion();
    useEffect(() => {
        if (dataVersion === 0 || !activeFolder) return;
        let alive = true;
        window.api.getFolderTags(activeFolder).then((tags) => {
            if (alive) setFolderTags(tags);
        });
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dataVersion]);

    // With a tag filter on, any tag change (a folder tag, a batch, a link
    // in Tag Manager, a file tagged anywhere) can change which files match:
    // reload the list. Not while a file is open here, or tagging it could
    // pull it out from under you; that waits until the file view closes.
    const staleFilterList = useRef(false);
    useEffect(() => {
        if (dataVersion === 0 || !activeFilter) return;
        if (browseScrollIndex !== null) {
            staleFilterList.current = true;
            return;
        }
        getFilesForFolder(activeFolder, activeFilter, showUnsorted);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dataVersion]);
    useEffect(() => {
        if (browseScrollIndex !== null || !staleFilterList.current) return;
        staleFilterList.current = false;
        if (activeFilter) getFilesForFolder(activeFolder, activeFilter, showUnsorted);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [browseScrollIndex === null]);
    // A fresh load (other folder or filter) makes any pending reload moot.
    useEffect(() => {
        staleFilterList.current = false;
    }, [rootPath, activeFolder, activeFilter, showUnsorted]);

    const handleDrop = async (e: React.DragEvent) => {
        e.preventDefault();
        setStatus("Adding files...");
        const paths = Array.from(e.dataTransfer.files).map((f) =>
            window.api.getPathForFile(f),
        );
        // "All Files" has no target folder: new files land in the library
        // root (Unsorted). Files already in the library (e.g. a tile dropped
        // back onto the grid) are left where they are.
        const toMove = activeFolder
            ? paths
            : paths.filter((p) => !(rootPath && p.startsWith(rootPath + "/")));
        if (toMove.length === 0) {
            resetStatus();
            return;
        }
        const result = await guardedMove(toMove, activeFolder ?? "");
        if (!result) {
            resetStatus();
            return;
        }
        const { errors } = result;
        if (errors.length > 0) {
            setStatus(errors.join(" · "));
            return;
        }
        await new Promise((r) => setTimeout(r, 1000));
        resetStatus();
    };

    // Step two: what deleting will do, from a fresh look at the folder.
    const chooseFolderDelete = async (mode: "trash" | "unsort") => {
        if (!folderDelete) return;
        const preview = await window.api.folderDeletePreview(folderDelete.folder);
        if (!preview) {
            setFolderDelete(null);
            return;
        }
        setFolderDelete({ step: "confirm", folder: folderDelete.folder, mode, preview });
    };

    const confirmFolderDelete = async () => {
        if (folderDelete?.step !== "confirm") return;
        const { folder, mode } = folderDelete;
        setFolderDelete(null);
        setStatus(mode === "unsort" ? "Moving files to Unsorted…" : "Deleting folder…");
        const result = await window.api.deleteFolder(folder, mode);
        if ("error" in result) {
            setStatus(result.error);
            return;
        }
        // The folder's gone from the sidebar and Browse moves off it (the
        // folder:removed event); the moved files show up in Unsorted.
        resetStatus();
    };

    const handleEditStart = () => {
        setDraftProfileImage(folderProfileHash ?? undefined);
        setDraftName(activeFolder ?? "");
        setRenameError(null);
        setEditingMetadata(true);
    };

    const handleAddFolderTag = async (tag: string) => {
        if (!activeFolder) return { ok: true as const };
        const res = await window.api.addTagToFolder(activeFolder, tag);
        const tags = await window.api.getFolderTags(activeFolder);
        setFolderTags(tags);
        refreshTags();
        return res;
    };

    const reloadFolderTags = async () => {
        if (!activeFolder) return;
        setFolderTags(await window.api.getFolderTags(activeFolder));
    };

    const handleRemoveFolderTag = async (tag: string) => {
        if (!activeFolder) return;
        await window.api.removeTagFromFolder(activeFolder, tag);
        const tags = await window.api.getFolderTags(activeFolder);
        setFolderTags(tags);
        refreshTags();
    };

    const handleMetadataSave = async (
        updatedFields: { key: string; value: string; type: string }[],
        newName: string,
    ) => {
        if (!activeFolder) return;
        if (newName.trim() === "") {
            setRenameError("Folder name cannot be empty");
            return;
        }

        // A field needs a name to be stored.
        updatedFields = updatedFields
            .map((f) => ({ ...f, key: f.key.trim() }))
            .filter((f) => f.key);

        // Fields removed (or renamed) while editing are deleted, or they'd
        // come back on the next load.
        const keptKeys = new Set(updatedFields.map((f) => f.key));
        await Promise.all([
            ...fields
                .filter((f) => !keptKeys.has(f.key))
                .map((f) =>
                    window.api.deleteFolderMetadataField(activeFolder, f.key),
                ),
            ...updatedFields.map((f) =>
                window.api.setFolderMetadataField(
                    activeFolder,
                    f.key,
                    f.value,
                    f.type,
                ),
            ),
        ]);

        // Save profile image
        await window.api.setFolderProfileImage(
            activeFolder,
            draftProfileImage ?? null,
        );
        setFolderProfileHash(draftProfileImage ?? null);
        handleFolderMetadataChanged();

        if (newName !== activeFolder) {
            const result = await window.api.renameFolder(activeFolder, newName);
            if (!result.ok) {
                setRenameError(result.error);
                return;
            }
        }

        setFields(updatedFields);
        setRenameError(null);
        setEditingMetadata(false);
        setDraftProfileImage(undefined);
    };

    const isSelected = (file: DbFile) => selectedIds.has(file.id);

    const toggleSelected = (file: DbFile) =>
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(file.id)) next.delete(file.id);
            else next.add(file.id);
            return next;
        });

    const clearSelection = useCallback(() => {
        setSelectedIds(new Set());
        setSelectMode(false);
    }, []);

    const handleTileClick = (
        file: DbFile,
        index: number,
        e?: React.MouseEvent,
    ) => {
        if (editingMetadata) {
            setDraftProfileImage((prev) =>
                prev === file.content_hash ? undefined : file.content_hash,
            );
        } else if (selectMode || e?.metaKey || e?.ctrlKey) {
            toggleSelected(file);
        } else {
            if (search && !similar) recordSearch(search.text);
            openFileView(index);
        }
    };

    // After a batch (Batch Tag): the selection is kept so the same files
    // can be dragged/moved next.
    const handleAfterBatch = () => {
        refreshTags();
    };

    // ── Search (the Model): words re-sort the shown files, best match first ──
    const modelStatus = useModelStatus();
    const canSearch = !!modelStatus?.installed && !modelStatus.indexError;
    const [searchText, setSearchText] = useState("");
    const [search, setSearch] = useState<{
        text: string;
        order: number[];
        moments: Record<number, number>;
        error?: string;
        /** How many at the top are likely matches (the rest: guesses). */
        sure: number;
        /** Marked "not this": left out of the results. */
        hidden: number[];
    } | null>(null);
    const [searching, setSearching] = useState(false);
    // Tags in the search: typing a tag's name suggests it under the box
    // (keep typing to ignore it); picked (click, or Space Space), it's a
    // pill and the results are files with every pill's tag, ranked by any
    // words. They belong to the search: clearing it clears them, and the
    // sidebar's filter is never touched.
    const [pills, setPills] = useState<DbTagWithCategory[]>([]);
    const [pillFileIds, setPillFileIds] = useState<Set<number> | null>(null);
    const [suggestAt, setSuggestAt] = useState(0);
    // (Tags need no Model: without it the box takes tags only.)
    const suggestions = useMemo(() => {
        const taken = new Set(pills.map((p) => p.id));
        return searchTags(
            searchText.trim().toLowerCase(),
            allTags.filter((t) => !taken.has(t.id)),
            3,
        );
    }, [searchText, allTags, pills]);
    useEffect(() => setSuggestAt(0), [searchText]);
    // The list shows only while the box has focus; Esc closes it, typing
    // or clicking the box opens it again.
    const [suggestOpen, setSuggestOpen] = useState(false);
    const showSuggest = suggestOpen && suggestions.length > 0;
    const pickSuggestion = (tag: DbTagWithCategory) => {
        setPills((p) => [...p, tag]);
        setSearchText("");
    };
    const clearSearch = () => {
        setSearchText("");
        setPills([]);
    };
    const pillKey = pills.map((p) => p.id).join(",");
    useEffect(() => {
        if (pills.length === 0) {
            setPillFileIds(null);
            return;
        }
        let stale = false;
        void window.api
            .getFileIdsByFilter({ kind: "group", op: "and", items: pills.map((p) => ({ kind: "tag", id: p.id })) })
            .then((ids) => {
                if (!stale) setPillFileIds(new Set(ids));
            });
        return () => {
            stale = true;
        };
        // (files: a tag added or taken off changes who has it.)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pillKey, files]);
    // Guesses under the pills: shown files without the pills' tags that the
    // Model clearly matches to the pills' descriptions (each its name unless
    // written; switched off: adds nothing) and any words, averaged. Listed
    // after the tagged files, below a line. None without the Model.
    const [guesses, setGuesses] = useState<number[]>([]);
    const pillTexts = pills
        .map((p) => tagDescription(tagMap.get(p.id) ?? p))
        .filter((t): t is string => !!t);
    const pillTextKey = pillTexts.join("\u0000");
    useEffect(() => {
        const words = searchText.trim();
        if (pills.length === 0 || !canSearch || !pillFileIds || pillTexts.length === 0) {
            setGuesses([]);
            return;
        }
        const candidates = files.filter((f) => !pillFileIds.has(f.id)).map((f) => f.id);
        let stale = false;
        const timer = setTimeout(() => {
            void window.api.modelGuess(words ? [...pillTexts, words] : pillTexts, candidates).then((r) => {
                if (!stale) setGuesses(r.error ? [] : r.order.slice(0, r.sure));
            });
        }, 350);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pillTextKey, pillFileIds, searchText, canSearch, files]);
    // The files the search works on: the shown ones, narrowed by the pills.
    const searchPool = useMemo(
        () => (pills.length === 0 ? files : files.filter((f) => pillFileIds?.has(f.id))),
        [files, pills.length, pillFileIds],
    );
    // Refinements: "not this" / "more like this" marks on results, kept per
    // search words (main/db.ts). A change searches again.
    const [marksVersion, setMarksVersion] = useState(0);
    const [marks, setMarks] = useState<{ fileId: number; kind: "yes" | "no" }[]>([]);
    const [marksOpen, setMarksOpen] = useState(false);
    const [markedFiles, setMarkedFiles] = useState<Map<number, DbFile>>(new Map());
    useEffect(() => {
        const text = searchText.trim();
        if (!text || !canSearch) {
            setMarks([]);
            return;
        }
        let stale = false;
        void window.api.modelSearchMarks(text).then((m) => {
            if (stale) return;
            setMarks(m);
            void window.api.getFilesByIds(m.map((x) => x.fileId)).then((fs) => {
                if (!stale) setMarkedFiles(new Map(fs.map((f) => [f.id, f])));
            });
        });
        return () => {
            stale = true;
        };
    }, [searchText, canSearch, marksVersion]);
    useEffect(() => setMarksOpen(false), [searchText]);
    const markSearch = (file: DbFile, kind: "yes" | "no" | null) => {
        const text = searchText.trim();
        if (!text) return;
        // "Not this" leaves at once; the new order follows.
        if (kind === "no") setSearch((s) => (s ? { ...s, hidden: [...s.hidden, file.id] } : s));
        void window.api.modelSearchMark(text, file.id, kind).then(() => {
            setMarksVersion((v) => v + 1);
            recordSearch(text);
        });
    };
    const clearMarks = () => {
        const text = searchText.trim();
        if (!text) return;
        setMarksOpen(false);
        void window.api.modelSearchClear(text).then(() => setMarksVersion((v) => v + 1));
    };
    const searchMarkOf = (fileId: number) => marks.find((m) => m.fileId === fileId)?.kind ?? null;
    // Search history: a search counts once it's used (Enter, a result opened
    // or marked). The menu shows under the empty box while it has focus.
    const [historyOpen, setHistoryOpen] = useState(false);
    const [searchHistoryVersion, setSearchHistoryVersion] = useState(0);
    const searchRowRef = useRef<HTMLDivElement>(null);
    const recordSearch = (text = searchText) => {
        if (!text.trim() || !canSearch) return;
        void window.api.modelSearchRecord(text).then(() => setSearchHistoryVersion((v) => v + 1));
    };
    useEffect(() => {
        if (searchText) setHistoryOpen(false);
    }, [searchText]);
    useEffect(() => {
        if (!historyOpen) return;
        const onDown = (e: MouseEvent) => {
            const t = e.target as HTMLElement;
            if (searchRowRef.current?.contains(t) || t.closest("[data-modal]")) return;
            setHistoryOpen(false);
        };
        window.addEventListener("mousedown", onDown);
        return () => window.removeEventListener("mousedown", onDown);
    }, [historyOpen]);
    useEffect(() => {
        const text = searchText.trim();
        if (!text || !canSearch) {
            setSearch(null);
            setSearching(false);
            return;
        }
        let stale = false;
        setSearching(true);
        const timer = setTimeout(() => {
            void window.api.modelSearch(text, searchPool.map((f) => f.id)).then((r) => {
                if (stale) return;
                setSearching(false);
                setSearch({ text, ...r });
            });
        }, 350);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [searchText, searchPool, canSearch, marksVersion]);

    // ── Find similar: a file's lookalikes first, here or in the whole library ──
    const [similar, setSimilar] = useState<{
        file: DbFile;
        scope: "here" | "library";
        /** Whole library: where Browse was, to go back to on ✕. */
        back: { folder: string | null; unsorted: boolean; filter: typeof filter; feed: typeof loadedFeed } | null;
    } | null>(null);
    const [similarResult, setSimilarResult] = useState<{
        order: number[];
        moments: Record<number, number>;
        error?: string;
    } | null>(null);
    const [similarBusy, setSimilarBusy] = useState(false);
    // Going somewhere else ends it (but not our own switch to the library).
    const ownSwitch = useRef(false);
    useEffect(() => {
        if (ownSwitch.current) {
            ownSwitch.current = false;
            return;
        }
        setSimilar(null);
    }, [rootPath, activeFolder, activeFilter, showUnsorted]);
    const similarFiles = similar?.scope === "here" ? files : null;
    useEffect(() => {
        setSimilarResult(null);
        if (!similar) {
            setSimilarBusy(false);
            return;
        }
        let stale = false;
        setSimilarBusy(true);
        void window.api
            .modelSimilar(similar.file.id, similarFiles ? similarFiles.map((f) => f.id) : null)
            .then((r) => {
                if (stale) return;
                setSimilarBusy(false);
                setSimilarResult(r);
            });
        return () => {
            stale = true;
        };
    }, [similar, similarFiles]);
    const startSimilar = (file: DbFile, scope: "here" | "library") => {
        clearSearch();
        let back = null;
        if (scope === "library") {
            back = { folder: activeFolder, unsorted: showUnsorted, filter, feed: loadedFeed };
            const moves = activeFolder !== null || showUnsorted || activeFilter !== null;
            if (moves) {
                ownSwitch.current = true;
                setActiveFolder(null);
                setShowUnsorted(false);
                if (filter) clearFilter();
            }
        }
        setSimilar({ file, scope, back });
    };
    // Asked for from a file view elsewhere: "collection" goes to the file's
    // own collection (no filter) first.
    const { request: similarRequest } = useSimilarRequest();
    useEffect(() => {
        if (!similarRequest) return;
        const { file, scope } = similarRequest;
        if (scope === "library") {
            startSimilar(file, "library");
            return;
        }
        clearSearch();
        const folder = file.path.includes("/") ? file.path.split("/")[0] : null;
        const back = { folder: activeFolder, unsorted: showUnsorted, filter, feed: loadedFeed };
        const moves = activeFolder !== folder || showUnsorted !== (folder === null) || activeFilter !== null;
        if (moves) {
            ownSwitch.current = true;
            setActiveFolder(folder);
            setShowUnsorted(folder === null);
            if (filter) clearFilter();
        }
        setSimilar({ file, scope: "here", back: moves ? back : null });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [similarRequest?.n]);
    const endSimilar = () => {
        const back = similar?.back;
        setSimilar(null);
        // Back where it was (going anywhere else meanwhile ended it already).
        if (back) {
            setActiveFolder(back.folder);
            setShowUnsorted(back.unsorted);
            if (back.filter) applyFilter(back.filter, back.feed);
        }
    };
    // Right-click on a file: find similar.
    const [fileMenu, setFileMenu] = useState<{ x: number; y: number; file: DbFile } | null>(null);
    useEffect(() => {
        if (!fileMenu) return;
        const close = () => setFileMenu(null);
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
        window.addEventListener("mousedown", close);
        window.addEventListener("keydown", onKey);
        window.addEventListener("wheel", close);
        window.addEventListener("blur", close);
        return () => {
            window.removeEventListener("mousedown", close);
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("wheel", close);
            window.removeEventListener("blur", close);
        };
    }, [fileMenu]);
    const openFileMenu = (e: React.MouseEvent, file: DbFile) => {
        e.preventDefault();
        setFileMenu({ x: e.clientX, y: e.clientY, file });
    };

    const ranking = similar ? similarResult : search;
    const rankedFiles = useMemo(() => {
        const plain = sortFiles(similar ? files : searchPool, sortMode, sortDirection);
        if (!ranking || ranking.error) return plain;
        // Best match first; files it hasn't read yet after, in the usual order.
        // A search leaves out the files marked "not this".
        const hidden = new Set(!similar && search ? search.hidden : []);
        const at = new Map(ranking.order.map((id, i) => [id, i]));
        return plain
            .filter((f) => !hidden.has(f.id))
            .sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity));
    }, [files, searchPool, sortMode, sortDirection, ranking, similar, search]);
    // Tag pills: the tagged files, then the guesses (best first).
    const pillMode = !similar && pills.length > 0;
    const guessFiles = useMemo(() => {
        if (!pillMode || guesses.length === 0) return [];
        const byId = new Map(files.map((f) => [f.id, f]));
        return guesses.map((id) => byId.get(id)).filter((f): f is DbFile => !!f);
    }, [pillMode, guesses, files]);
    const sortedFiles = useMemo(
        () => (guessFiles.length ? [...rankedFiles, ...guessFiles] : rankedFiles),
        [rankedFiles, guessFiles],
    );
    // A search: where the likely matches end (a line there); null: no line.
    // With pills: where the tagged files end and the guesses begin.
    const sureEnd = pillMode
        ? guessFiles.length
            ? rankedFiles.length
            : null
        : !similar && search && !search.error && sortedFiles.length > 0 && search.sure < sortedFiles.length
          ? search.sure
          : null;
    const sortedFilesRef = useRef(sortedFiles);
    sortedFilesRef.current = sortedFiles;

    const selectedFiles = useMemo(
        () => sortedFiles.filter((f) => selectedIds.has(f.id)),
        [sortedFiles, selectedIds],
    );

    // New folder / filters: start with nothing selected.
    useEffect(() => {
        clearSelection();
    }, [rootPath, activeFolder, activeFilter, showUnsorted, clearSelection]);

    // Files that leave the view (moved, deleted) drop out of the selection.
    useEffect(() => {
        setSelectedIds((prev) => {
            if (prev.size === 0) return prev;
            const present = new Set(files.map((f) => f.id));
            const next = new Set([...prev].filter((id) => present.has(id)));
            return next.size === prev.size ? prev : next;
        });
    }, [files]);

    // ⌘A selects everything visible; Esc clears. Only on the grid/list (not
    // the scroll view), and never while typing in a field.
    useEffect(() => {
        if (!active || browseScrollIndex !== null) return;
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement | null;
            if (
                t &&
                (t.tagName === "INPUT" ||
                    t.tagName === "TEXTAREA" ||
                    t.isContentEditable)
            ) {
                return;
            }
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
                e.preventDefault();
                setSelectedIds(new Set(sortedFiles.map((f) => f.id)));
            } else if (
                (e.metaKey || e.ctrlKey) &&
                e.key === "Backspace" &&
                selectedFiles.length > 0
            ) {
                // Finder's shortcut for Move to Trash.
                e.preventDefault();
                setDeleting(selectedFiles);
            } else if (
                e.key === "Escape" &&
                (selectedIds.size > 0 || selectMode)
            ) {
                clearSelection();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active, browseScrollIndex, sortedFiles, selectedIds, selectedFiles, selectMode, clearSelection]);

    // Dragging a selected file drags the whole selection; dragging any other
    // file drags just that one (like Finder).
    const handleDragOut = (file: DbFile) => {
        if (selectedIds.has(file.id) && selectedFiles.length > 1) {
            window.api.dragFilesOut(selectedFiles);
        } else {
            window.api.dragFileOut(file);
        }
    };

    useEffect(() => {
        // Whether a file at this path belongs in the current view (by
        // location; tag filters are applied by reloading). A folder includes
        // its subfolders.
        const inView = (path: string): boolean =>
            activeFolder
                ? path.startsWith(activeFolder + "/")
                : showUnsorted
                  ? !path.includes("/")
                  : true;
        // Coalesced: a folder rename sends one event per file.
        let reloadTimer: ReturnType<typeof setTimeout> | null = null;
        const reload = () => {
            if (!rootPath) return;
            if (reloadTimer) clearTimeout(reloadTimer);
            reloadTimer = setTimeout(() => {
                reloadTimer = null;
                getFilesForFolder(activeFolder, activeFilter, showUnsorted);
            }, 100);
        };

        const handleAdded = window.api.onMediaAdded(({ relativePath }) => {
            // Reload rather than insert: we need the full DbFile.
            if (inView(relativePath)) reload();
        });

        const handleRemoved = window.api.onMediaRemoved(({ relativePath }) => {
            // always remove from state regardless of which folder is active
            setFiles((prev) => prev.filter((f) => f.path !== relativePath));
        });

        const handleRenamed = window.api.onMediaRenamed(
            ({ oldRelativePath, relativePath }) => {
                // A move can change a file's inherited folder tags, so with a
                // tag filter on, just reload. Same for a file moving into view
                // from elsewhere (it isn't in the list to update).
                if (
                    (activeFilter != null || !inView(oldRelativePath)) &&
                    inView(relativePath)
                ) {
                    reload();
                    return;
                }
                // Moved out of the view: drop it from the grid.
                if (!inView(relativePath)) {
                    setFiles((prev) =>
                        prev.filter((f) => f.path !== oldRelativePath),
                    );
                    return;
                }
                setFiles((prev) =>
                    prev.map((f) =>
                        f.path === oldRelativePath
                            ? {
                                  ...f,
                                  path: relativePath,
                                  filename:
                                      relativePath.split("/").pop() ??
                                      f.filename,
                              }
                            : f,
                    ),
                );
            },
        );

        // Edited in place (e.g. rotated): swap in the fresh record so the
        // tile shows the new thumbnail.
        const handleUpdated = window.api.onMediaUpdated(({ file }) => {
            if (!file) return;
            setFiles((prev) => prev.map((f) => (f.id === file.id ? file : f)));
        });

        return () => {
            handleAdded();
            handleRemoved();
            handleRenamed();
            handleUpdated();
            if (reloadTimer) clearTimeout(reloadTimer);
        };
    }, [rootPath, activeFolder, showUnsorted, activeFilter, getFilesForFolder]);

    // The file view remembers WHICH file is on screen (by id), never a bare
    // position: the list changes under it (deletes, undo/redo, Finder, the
    // filter), so the position is worked out from the id whenever needed.
    // `browseScrollIndex` only says the view is open and feeds the counter.
    //  - Scrolling takes the neighbour of the shown file in the list as it
    //    is right now.
    //  - When the shown file leaves the list (deleted here or elsewhere, a
    //    redo, Finder, filtered out), the file that took its place slides in.
    //  - An undone delete brings its file back on screen, but only if it
    //    lands right next to the shown file.
    const shownIdRef = useRef<number | null>(null);
    const shownAtRef = useRef(0);
    const restoreIds = useRef<number[] | null>(null);
    const [jumpTo, setJumpTo] = useState<{ file: DbFile; dir: "up" | "down"; n: number } | null>(null);
    const slideTo = (file: DbFile, dir: "up" | "down") => {
        shownIdRef.current = file.id;
        setJumpTo((j) => ({ file, dir, n: (j?.n ?? 0) + 1 }));
    };
    useEffect(
        () =>
            window.api.onHistoryApplied((a) => {
                if (a.direction === "undo" && !a.error && a.meta?.kind === "delete") {
                    restoreIds.current = a.meta.fileIds;
                }
            }),
        [],
    );
    // Opening and closing the view.
    useEffect(() => {
        if (browseScrollIndex === null) {
            shownIdRef.current = null;
            restoreIds.current = null;
            // Or the next file view would replay it as it opens.
            setJumpTo(null);
        } else if (shownIdRef.current === null) {
            shownIdRef.current = sortedFiles[browseScrollIndex]?.id ?? null;
            shownAtRef.current = browseScrollIndex;
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [browseScrollIndex === null]);
    useEffect(() => {
        if (browseScrollIndex === null || shownIdRef.current === null) return;
        const shown = shownIdRef.current;
        let at = sortedFiles.findIndex((f) => f.id === shown);
        if (at < 0) {
            // The shown file is gone: the one now in its place takes over
            // (the one before it, if it was last). Nothing left: close.
            if (sortedFiles.length === 0) {
                dropFileView();
                return;
            }
            const last = shownAtRef.current >= sortedFiles.length;
            at = Math.min(shownAtRef.current, sortedFiles.length - 1);
            slideTo(sortedFiles[at], last ? "up" : "down");
        }
        shownAtRef.current = at;
        if (at !== browseScrollIndex) setBrowseScrollIndex(at);
        const ids = restoreIds.current;
        if (!ids) return;
        const found = ids
            .map((id) => sortedFiles.findIndex((f) => f.id === id))
            .filter((i) => i >= 0);
        if (found.length === 0) return; // the list hasn't caught up yet
        restoreIds.current = null;
        const near = found.filter((i) => i !== at && Math.abs(i - at) <= 1);
        if (near.length === 0) return;
        const to = near[0];
        shownAtRef.current = to;
        setBrowseScrollIndex(to);
        slideTo(sortedFiles[to], to < at ? "up" : "down");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sortedFiles]);

    const resolver: SlotResolver = useCallback(
        async (dir) => {
            if (browseScrollIndex === null) return null;
            const shown = shownIdRef.current;
            const found = shown != null ? sortedFiles.findIndex((f) => f.id === shown) : -1;
            const at = found >= 0 ? found : Math.min(shownAtRef.current, sortedFiles.length - 1);
            const next = dir === "down" ? at + 1 : at - 1;
            if (next < 0 || next > sortedFiles.length - 1) return null;
            const file = sortedFiles[next];
            shownIdRef.current = file.id;
            shownAtRef.current = next;
            setBrowseScrollIndex(next);
            return file;
        },
        [sortedFiles, browseScrollIndex],
    );

    usePreloadNext(sortedFiles, browseScrollIndex, rootPath);

    let fileViewEl: JSX.Element | null = null;
    if (rootPath && browseScrollIndex !== null) {
        const currentFile = sortedFiles[browseScrollIndex];

        const currentFolder = currentFile
            ? getDisplayFolder(currentFile.path)
            : null;

        fileViewEl = (
            <ScrollView
                initialFile={currentFile}
                resolver={resolver}
                active={active}
                rootPath={rootPath!}
                folderProfileHash={
                    activeFolder
                        ? folderProfileHash
                        : ((currentFolder
                              ? folderProfileMap[currentFolder]
                              : null) ?? null)
                }
                onFolderClick={(folderName) => {
                    // To that folder's grid, even when it's the one already
                    // open (the file view closes).
                    dropFileView();
                    setActiveFolder(folderName);
                    if (folderName === null) setShowUnsorted(true);
                    else setShowUnsorted(false);
                    setView("browse");
                }}
                onFileClick={(file) => showInFolder(rootPath!, file.path)}
                onClose={closeFileView}
                inspect={
                    fileView
                        ? {
                              closing: fileView.closing,
                              onShown: () => setFileView((f) => (f && !f.shown ? { ...f, shown: true } : f)),
                              onClosed: dropFileView,
                              arriveFrom: () => fileViewRef.current?.arrive ?? null,
                              posterUrl: fileView.poster,
                              leaveTo: (file) => {
                                  const i = sortedFilesRef.current.findIndex((f) => f.id === file.id);
                                  return i >= 0 ? (tileAt(i)?.shape ?? null) : null;
                              },
                          }
                        : undefined
                }
                jumpTo={jumpTo}
                moments={ranking && !ranking.error ? ranking.moments : undefined}
                onSimilar={
                    canSearch
                        ? (file, scope) => {
                              dropFileView();
                              startSimilar(file, scope);
                          }
                        : undefined
                }
                onPin={pinAndCompare}
                searchRefine={
                    !similar && search && !search.error
                        ? { words: search.text, markOf: searchMarkOf, mark: markSearch }
                        : undefined
                }
                progress={{
                    index: browseScrollIndex + 1,
                    total: sortedFiles.length,
                    sure:
                        !similar && !pillMode && search && !search.error
                            ? Math.min(search.sure, sortedFiles.length)
                            : undefined,
                }}
            />
        );
    }

    const dimmed = !!fileView?.shown && !fileView.closing;
    return (
    <div ref={browseBoxRef} className="relative flex flex-1 flex-col overflow-hidden">
    {fileViewEl && (
        <div className="absolute inset-0 z-20 flex flex-col">{fileViewEl}</div>
    )}
    <div
        style={{
            opacity: dimmed ? 0.06 : 1,
            transition: `opacity ${fileView?.closing ? INSPECT_OUT_MS : INSPECT_MS}ms ease-out`,
        }}
        className="flex flex-1 flex-col overflow-hidden"
        onDragOver={(e) => e.preventDefault()}
        onDragEnter={(e) => e.preventDefault()}
        onDrop={handleDrop}
    >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-neutral-800 px-5 py-3">
            <div className="flex items-center gap-3 min-w-0">
                <h2 className="truncate text-sm font-medium text-neutral-300">
                    {showUnsorted ? "Unsorted" : (activeFolder ?? "All Files")}
                </h2>
                <button
                    onClick={() =>
                        selectMode ? clearSelection() : setSelectMode(true)
                    }
                    title="Select files (or ⌘-click any file · ⌘A selects all · Esc clears)"
                    className={`shrink-0 text-xs rounded px-2 py-1 transition-colors ${
                        selectMode
                            ? "bg-neutral-700 text-neutral-200"
                            : "text-neutral-600 hover:text-neutral-400"
                    }`}
                >
                    Select
                </button>
                {(selectMode || selectedIds.size > 0) && (
                    <div className="flex shrink-0 items-center gap-1 text-xs">
                        <span className="tabular-nums text-neutral-400 mr-1">
                            {selectedFiles.length} selected
                        </span>
                        <button
                            onClick={() =>
                                setSelectedIds(new Set(sortedFiles.map((f) => f.id)))
                            }
                            className="rounded px-2 py-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200 transition-colors"
                        >
                            All
                        </button>
                        <button
                            onClick={() => setShowTagPanel(true)}
                            disabled={selectedFiles.length === 0}
                            title="Batch tag the selection"
                            className="rounded px-2 py-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-neutral-500 transition-colors"
                        >
                            Tag
                        </button>
                        <button
                            onClick={() => setDeleting(selectedFiles)}
                            disabled={selectedFiles.length === 0}
                            title="Move the selection to the trash (⌘⌫)"
                            className="rounded px-2 py-1 text-neutral-500 hover:bg-red-950 hover:text-red-300 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-neutral-500 transition-colors"
                        >
                            Delete
                        </button>
                        <button
                            onClick={clearSelection}
                            className="rounded px-2 py-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200 transition-colors"
                        >
                            Clear
                        </button>
                    </div>
                )}
            </div>
            <div className="flex items-center gap-3">
                <div className="flex gap-1">
                    {(Object.keys(SORTS) as SortMode[]).map((mode) => (
                        <button
                            key={mode}
                            onClick={() => setSortMode(mode)}
                            title={SORTS[mode].title}
                            className={`flex items-center gap-1 text-xs rounded px-2 py-1 transition-colors ${
                                sortMode === mode
                                    ? "bg-neutral-700 text-neutral-200"
                                    : "text-neutral-600 hover:text-neutral-400"
                            }`}
                        >
                            <svg
                                className="w-3 h-3"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={2}
                            >
                                <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d={SORTS[mode].icon}
                                />
                            </svg>
                            {/* Icons only in narrow windows; the title names it. */}
                            <span className="hidden lg:inline">
                                {SORTS[mode].label}
                            </span>
                        </button>
                    ))}
                </div>

                <div className="flex gap-2">
                    {(["down", "up"] as const).map((direction) => (
                        <button
                            key={direction}
                            onClick={() => setSortDirection(direction)}
                            title={(SORTS[sortMode] ?? SORTS.alphabetical).order[direction]}
                            className={`flex items-center gap-1 text-xs rounded px-2 py-1 transition-colors ${
                                sortDirection === direction
                                    ? "bg-neutral-700 text-neutral-200"
                                    : "text-neutral-600 hover:text-neutral-400"
                            }`}
                        >
                            <svg
                                className="w-3 h-3"
                                fill="none"
                                viewBox="0 0 24 24"
                                stroke="currentColor"
                                strokeWidth={2}
                            >
                                <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d={
                                        direction === "down"
                                            ? "M19.5 8.25l-7.5 7.5-7.5-7.5"
                                            : "M4.5 15.75l7.5-7.5 7.5 7.5"
                                    }
                                />
                            </svg>
                        </button>
                    ))}
                </div>

                <div className="flex items-center rounded bg-neutral-800 p-0.5">
                    <button
                        onClick={() => setViewMode("grid")}
                        title="Grid view"
                        className={`rounded p-1 transition-colors ${
                            viewMode === "grid"
                                ? "bg-neutral-600 text-neutral-200"
                                : "text-neutral-600 hover:text-neutral-400"
                        }`}
                    >
                        <svg
                            className="w-3.5 h-3.5"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth={2}
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25A2.25 2.25 0 0113.5 18v-2.25z"
                            />
                        </svg>
                    </button>
                    <button
                        onClick={() => setViewMode("rows")}
                        title="Row view"
                        className={`rounded p-1 transition-colors ${
                            viewMode === "rows"
                                ? "bg-neutral-600 text-neutral-200"
                                : "text-neutral-600 hover:text-neutral-400"
                        }`}
                    >
                        <svg
                            className="w-3.5 h-3.5"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth={2}
                        >
                            <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zM3.75 12h.007v.008H3.75V12zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm-.375 5.25h.007v.008H3.75v-.008zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z"
                            />
                        </svg>
                    </button>
                </div>

                
                    <button
                        onClick={() => setShowTagPanel(!showTagPanel)}
                        title="Folder tags"
                        className={`rounded p-1.5 transition-colors ${
                            showTagPanel
                                ? "bg-neutral-700 text-neutral-200"
                                : "text-neutral-600 hover:text-neutral-400"
                        }`}
                    >
                        <TagIcon className="w-4 h-4" />
                    </button>

                {/* Hidden in narrow windows to leave room for the folder name. */}
                <span className="hidden lg:inline whitespace-nowrap text-xs text-neutral-600">
                    {files.length} files
                </span>
            </div>
        </div>

        {/* Search */}
        <div ref={searchRowRef} className="relative flex items-center gap-2 border-b border-neutral-800 px-5 py-1.5">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} className="h-3.5 w-3.5 shrink-0 text-neutral-600">
                <circle cx="8.5" cy="8.5" r="5.5" />
                <path d="M13 13l4 4" strokeLinecap="round" />
            </svg>
            {similar && (
                <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-neutral-300">
                    <span className="shrink-0 text-neutral-500">Similar to</span>
                    <span className="truncate" title={similar.file.path}>
                        {similar.file.filename}
                    </span>
                    <span className="shrink-0 text-neutral-500">
                        · {similar.scope === "here" ? "in this view" : "in the whole library"}
                    </span>
                </span>
            )}
            {!similar &&
                pills.map((tag) => (
                    <TagPill
                        key={tag.id}
                        tag={tag}
                        applied
                        title="Only files with this tag (✕ or Backspace takes it off)"
                        onRemove={() => setPills((p) => p.filter((x) => x.id !== tag.id))}
                    />
                ))}
            <input
                value={searchText}
                hidden={!!similar}
                onChange={(e) => {
                    setSearchText(e.target.value);
                    setSuggestOpen(true);
                }}
                onFocus={() => {
                    setSuggestOpen(true);
                    if (!searchText) setHistoryOpen(true);
                }}
                onBlur={() => setSuggestOpen(false)}
                onClick={() => {
                    setSuggestOpen(true);
                    if (!searchText) setHistoryOpen(true);
                }}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Escape") {
                        if (showSuggest) setSuggestOpen(false);
                        else if (searchText || pills.length > 0) clearSearch();
                        else (e.target as HTMLInputElement).blur();
                    } else if (e.key === " " && showSuggest && searchText.endsWith(" ")) {
                        // Space Space: the suggested tag (one space just types).
                        e.preventDefault();
                        pickSuggestion(suggestions[Math.min(suggestAt, suggestions.length - 1)]);
                    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && showSuggest) {
                        e.preventDefault();
                        const n = suggestions.length;
                        setSuggestAt((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
                    } else if (e.key === "Backspace" && !searchText && pills.length > 0) {
                        setPills((p) => p.slice(0, -1));
                    } else if (e.key === "Enter") {
                        recordSearch();
                        (e.target as HTMLInputElement).blur();
                    }
                }}
                maxLength={300}
                placeholder={
                    canSearch
                        ? "Search by what's in it, e.g. a dog on the beach at sunset"
                        : modelStatus?.installed
                          ? "Tags (word search needs the Model working: Model view)"
                          : "Tags (word search needs the Model: Model view)"
                }
                className="min-w-0 flex-1 bg-transparent py-0.5 text-xs text-neutral-200 placeholder-neutral-600 outline-none disabled:cursor-not-allowed"
            />
            {(similar ? similarBusy : searching) && (
                <span className="shrink-0 text-[11px] text-neutral-600">Searching…</span>
            )}
            {!similar && pills.length > 0 && pillFileIds && searchPool.length === 0 && guessFiles.length === 0 && (
                <span className="shrink-0 text-[11px] text-neutral-500">
                    No files here with {pills.length === 1 ? "this tag" : "all these tags"}
                </span>
            )}
            {!(similar ? similarBusy : searching) && ranking?.error && (
                <span className="shrink-0 text-[11px] text-red-400" title={ranking.error}>
                    {similar ? ranking.error : "Search failed"}
                </span>
            )}
            {!(similar ? similarBusy : searching) && ranking && !ranking.error && (() => {
                const read = new Set(ranking.order);
                const unread = (similar ? files : searchPool).filter((f) => !read.has(f.id)).length;
                return unread > 0 ? (
                    <span className="shrink-0 text-[11px] text-neutral-600">{unread} not read yet (at the end)</span>
                ) : null;
            })()}
            {!similar && marks.length > 0 && (
                <div className="relative shrink-0">
                    <button
                        onClick={() => setMarksOpen((v) => !v)}
                        title="What's been marked for these words"
                        className={`rounded px-1.5 py-0.5 text-[11px] ${
                            marksOpen ? "bg-neutral-700 text-neutral-100" : "text-sky-300 hover:bg-neutral-800"
                        }`}
                    >
                        Refined
                        <span className="text-neutral-400">
                            {(() => {
                                const no = marks.filter((m) => m.kind === "no").length;
                                const yes = marks.length - no;
                                return [no && ` · ${no} not this`, yes && ` · ${yes} more like this`]
                                    .filter(Boolean)
                                    .join("");
                            })()}
                        </span>
                    </button>
                    {marksOpen && (
                        <div className="absolute right-0 top-full z-40 mt-1 w-72 rounded-md border border-neutral-700 bg-neutral-900 p-2 text-xs shadow-xl">
                            <div className="mb-1.5 flex items-center justify-between">
                                <span className="text-neutral-400">Marked for "{searchText.trim()}"</span>
                                <button onClick={clearMarks} className="text-neutral-400 hover:text-neutral-100">
                                    Clear all
                                </button>
                            </div>
                            <div className="max-h-72 space-y-1 overflow-y-auto">
                                {marks.map((m) => {
                                    const f = markedFiles.get(m.fileId);
                                    return (
                                        <div key={m.fileId} className="flex items-center gap-2">
                                            <div className="h-9 w-9 shrink-0 overflow-hidden rounded bg-neutral-800">
                                                {f && <ThumbnailImage contentHash={f.content_hash} className="h-full w-full" />}
                                            </div>
                                            <span className="min-w-0 flex-1 truncate text-neutral-300" title={f?.path}>
                                                {f?.filename ?? "…"}
                                            </span>
                                            <span className={m.kind === "no" ? "text-red-300" : "text-emerald-300"}>
                                                {m.kind === "no" ? "not this" : "more like this"}
                                            </span>
                                            <button
                                                onClick={() => f && markSearch(f, null)}
                                                title="Take this mark off"
                                                className="px-1 text-neutral-500 hover:text-neutral-100"
                                            >
                                                ✕
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            )}
            {historyOpen && !similar && !searchText && canSearch && (
                <SearchHistory
                    version={searchHistoryVersion + marksVersion}
                    onPick={(text) => {
                        setHistoryOpen(false);
                        setSearchText(text);
                        recordSearch(text);
                    }}
                    onClose={() => setHistoryOpen(false)}
                    onChanged={() => setMarksVersion((v) => v + 1)}
                />
            )}
            {!similar && showSuggest && (
                <div className="absolute left-10 top-full z-40 mt-1 flex min-w-[14rem] flex-col rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl">
                    {suggestions.map((tag, i) => (
                        <button
                            key={tag.id}
                            // Keeps the box focused (and typing) while clicking.
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => pickSuggestion(tag)}
                            onMouseEnter={() => setSuggestAt(i)}
                            className={`flex items-center gap-2 px-3 py-1 text-left ${
                                i === Math.min(suggestAt, suggestions.length - 1) ? "bg-neutral-800" : ""
                            }`}
                        >
                            <span style={{ color: tag.category?.color ?? "#888" }}>{tag.category?.icon ?? "●"}</span>
                            <span className="text-neutral-200">{tag.name}</span>
                            <span className="ml-auto text-neutral-500">tag</span>
                        </button>
                    ))}
                    <span className="px-3 pt-1 text-[10px] text-neutral-500">
                        Space Space or click: only files with it · keep typing to search the words
                    </span>
                </div>
            )}
            {(searchText || pills.length > 0 || similar) && (
                <button
                    onClick={() => (similar ? endSimilar() : clearSearch())}
                    title={similar ? "Back to the usual order" : "Clear the search (Esc)"}
                    className="shrink-0 rounded px-1 text-xs text-neutral-500 hover:text-neutral-300"
                >
                    ✕
                </button>
            )}
        </div>

        {/* Body */}
        <div className="flex flex-1 overflow-hidden">
            <div className="flex flex-1 flex-col overflow-hidden">
                {activeFolder && (
                    <MetadataView
                        folderName={activeFolder}
                        fields={fields}
                        profileImage={folderProfileHash}
                        metadataFields={metadataFields}
                        files={files}
                        editing={editingMetadata}
                        draftProfileImage={draftProfileImage}
                        draftName={draftName}
                        renameError={renameError}
                        onDraftNameChange={setDraftName}
                        onEditStart={handleEditStart}
                        onDelete={async () => {
                            const preview = await window.api.folderDeletePreview(activeFolder);
                            setFolderDelete({
                                step: "choose",
                                folder: activeFolder,
                                files: preview?.files ?? files.length,
                            });
                        }}
                        onSave={handleMetadataSave}
                        onCancel={() => {
                            setEditingMetadata(false);
                            setRenameError(null);
                        }}
                    />
                )}

                {files.length > 0 && addingNote && (
                    <div className="flex items-center gap-2 px-4 py-1.5 text-xs text-neutral-400">
                        <span className="h-3 w-3 animate-spin rounded-full border-2 border-neutral-600 border-t-neutral-300" />
                        {addingNote}
                    </div>
                )}
                {files.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center gap-2 text-neutral-600 text-sm">
                        {addingNote ? (
                            <>
                                <span className="h-4 w-4 animate-spin rounded-full border-2 border-neutral-700 border-t-neutral-300" />
                                {addingNote}
                            </>
                        ) : (
                            "No media found in this folder."
                        )}
                    </div>
                ) : viewMode === "grid" ? (
                    <div
                        ref={restoreScroll}
                        onScroll={saveScroll}
                        className="flex-1 overflow-y-auto overflow-x-hidden select-none"
                        style={{ scrollbarGutter: "stable" }}
                    >
                        {(sureEnd == null
                            ? [[0, sortedFiles.length]]
                            : [
                                  [0, sureEnd],
                                  [sureEnd, sortedFiles.length],
                              ]
                        ).map(([from, to], part) => (
                            <Fragment key={part}>
                            {sureEnd != null && part === 1 && <SureLine sure={sureEnd} guesses={pillMode ? guessFiles.length : null} />}
                            {to > from && (
                        <div
                            className="grid-media p-4"
                            style={
                                {
                                    "--grid-tile-size": `${tileSize}px`,
                                } as React.CSSProperties
                            }
                        >
                            {sortedFiles.slice(from, to).map((file, k) => {
                                const i = from + k;
                                return (
                                <div
                                    key={file.id}
                                    data-browse-index={i}
                                    className={`relative cursor-pointer overflow-hidden transition-all ${
                                        draftProfileImage === file.content_hash || isSelected(file)
                                            ? "ring-2 ring-blue-500 bg-blue-500/10"
                                            : "ring-1 ring-transparent"
                                    }`}
                                    onClick={(e) => handleTileClick(file, i, e)}
                                    onContextMenu={(e) => openFileMenu(e, file)}
                                >
                                    <MediaTile
                                        file={file}
                                        rootPath={rootPath!}
                                        onClickTrash={() => setDeleting([file])}
                                        onClickPin={() => pinAndCompare(file)}
                                        onDragOut={() => handleDragOut(file)}
                                        previewOff={fileView != null}
                                    />
                                    {draftProfileImage ===
                                        file.content_hash && (
                                        <div className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-blue-500 flex items-center justify-center">
                                            <svg
                                                className="w-3 h-3 text-white"
                                                fill="none"
                                                viewBox="0 0 24 24"
                                                stroke="currentColor"
                                                strokeWidth={3}
                                            >
                                                <path
                                                    strokeLinecap="round"
                                                    strokeLinejoin="round"
                                                    d="M4.5 12.75l6 6 9-13.5"
                                                />
                                            </svg>
                                        </div>
                                    )}
                                    {!similar && search && searchMarkOf(file.id) === "yes" && (
                                        <div
                                            className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-full bg-emerald-600/90 px-1.5 text-[10px] text-white"
                                            title="Marked: more like this"
                                        >
                                            +
                                        </div>
                                    )}
                                </div>
                                );
                            })}
                        </div>
                            )}
                            </Fragment>
                        ))}
                    </div>
                ) : (
                    <div
                        ref={restoreScroll}
                        onScroll={saveScroll}
                        className="overflow-y-auto flex-1 select-none"
                    >
                        {sortedFiles.map((file, index) => (
                            <Fragment key={file.id}>
                            {sureEnd != null && index === sureEnd && (
                                <SureLine sure={sureEnd} guesses={pillMode ? guessFiles.length : null} />
                            )}
                            <div data-browse-index={index} onContextMenu={(e) => openFileMenu(e, file)}>
                            <BrowseRow
                                file={file}
                                rank={sortMode === "rank" ? index + 1 : null}
                                rootPath={rootPath!}
                                onClick={(e) => handleTileClick(file, index, e)}
                                onDragOut={() => handleDragOut(file)}
                                previewOff={fileView != null}
                                isSelected={
                                    draftProfileImage === file.content_hash || isSelected(file)
                                }
                            />
                            </div>
                            </Fragment>
                        ))}
                    </div>
                )}
            </div>

            {/* Tag Panel */}
            {showTagPanel && (
                <div className="w-72 border-l border-neutral-800 flex-shrink-0">
                    <FolderTagPanel
                        folderTags={folderTags}
                        onAddFolderTag={handleAddFolderTag}
                        onRemoveFolderTag={handleRemoveFolderTag}
                        onFolderTagsChanged={reloadFolderTags}
                        selectedFiles={selectedFiles}
                        shownFiles={sortedFiles}
                        onAfterBatch={handleAfterBatch}
                    />
                </div>
            )}
            {moveDialog}
            {folderDelete?.step === "choose" && (
                <ConfirmDialog
                    title={`Delete the folder "${folderDelete.folder}"?`}
                    message={
                        folderDelete.files === 0
                            ? "It has no media files in it."
                            : `What should happen to the ${plural(folderDelete.files, "media file")} in it?`
                    }
                    confirmText={folderDelete.files === 0 ? "Delete folder" : "Delete the files"}
                    secondary={
                        folderDelete.files === 0
                            ? undefined
                            : { text: "Move them to Unsorted", onClick: () => chooseFolderDelete("unsort") }
                    }
                    onConfirm={() => chooseFolderDelete("trash")}
                    onCancel={() => setFolderDelete(null)}
                />
            )}
            {folderDelete?.step === "confirm" && (
                <ConfirmDialog
                    title={
                        folderDelete.mode === "unsort"
                            ? `Move the files to Unsorted and delete "${folderDelete.folder}"?`
                            : `Delete "${folderDelete.folder}" and its files?`
                    }
                    message={<FolderDeleteEffects mode={folderDelete.mode} preview={folderDelete.preview} />}
                    confirmText={
                        folderDelete.mode === "unsort"
                            ? "Move files and delete folder"
                            : "Delete folder and files"
                    }
                    onConfirm={confirmFolderDelete}
                    onCancel={() => setFolderDelete(null)}
                />
            )}
            {fileMenu && (
                <div
                    className="fixed z-50 flex min-w-[12rem] flex-col rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                    style={{ left: Math.min(fileMenu.x, window.innerWidth - 200), top: Math.min(fileMenu.y, window.innerHeight - 170) }}
                    onMouseDown={(e) => e.stopPropagation()}
                >
                    {(["here", "library"] as const).map((scope) => (
                        <button
                            key={scope}
                            disabled={!canSearch}
                            title={canSearch ? undefined : "Needs the Model (Model view)"}
                            onClick={() => {
                                const f = fileMenu.file;
                                setFileMenu(null);
                                startSimilar(f, scope);
                            }}
                            className="px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800 disabled:cursor-not-allowed disabled:text-neutral-600 disabled:hover:bg-transparent"
                        >
                            {scope === "here" ? "Similar here" : "Similar in whole library"}
                        </button>
                    ))}
                    {!similar && search && !search.error && (
                        <>
                            <div className="my-1 border-t border-neutral-800" />
                            {(["no", "yes"] as const).map((kind) => {
                                const on = searchMarkOf(fileMenu.file.id) === kind;
                                return (
                                    <button
                                        key={kind}
                                        onClick={() => {
                                            const f = fileMenu.file;
                                            setFileMenu(null);
                                            markSearch(f, on ? null : kind);
                                        }}
                                        className="px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                                    >
                                        {on ? "✓ " : ""}
                                        {kind === "no" ? `Not this, for "${search.text}"` : "More like this"}
                                    </button>
                                );
                            })}
                        </>
                    )}
                </div>
            )}
            {deleting && (
                <ConfirmDialog
                    title={deleting.length === 1 ? "Delete File" : `Delete ${deleting.length} Files`}
                    message={
                        deleting.length === 1
                            ? `Delete "${deleting[0].filename}"? ⌘Z brings it back until the app quits; then it goes to the Trash.`
                            : `Delete these ${deleting.length} files? ⌘Z brings them back until the app quits; then they go to the Trash.`
                    }
                    confirmText="Delete"
                    onConfirm={handleDelete}
                    onCancel={() => setDeleting(null)}
                />
            )}
        </div>
    </div>
    </div>
);
}

// "1 file", "3 files"
function plural(n: number, word: string): string {
    return `${n} ${word}${n === 1 ? "" : "s"}`;
}

// Everything deleting a folder will do, for its confirm.
function FolderDeleteEffects({
    mode,
    preview,
}: {
    mode: "trash" | "unsort";
    preview: {
        files: number;
        otherFiles: number;
        subfolders: number;
        tags: string[];
        metadata: number;
        profileImage: boolean;
    };
}): JSX.Element {
    const lines: string[] = [];
    if (preview.files > 0) {
        lines.push(
            mode === "unsort"
                ? `${plural(preview.files, "media file")} will move to Unsorted. They keep their scores, tags and comparison history.`
                : `${plural(preview.files, "media file")} will be deleted with the folder, scores and tags included.`,
        );
    }
    if (preview.tags.length > 0) {
        lines.push(
            `The folder's ${preview.tags.length === 1 ? "tag" : "tags"} (${preview.tags.join(", ")}) will be removed` +
                (mode === "unsort" && preview.files > 0
                    ? ": the moved files only had them through the folder, so they lose them."
                    : "."),
        );
    }
    if (preview.metadata > 0) {
        lines.push(`Its ${plural(preview.metadata, "metadata field")} will be deleted.`);
    }
    if (preview.profileImage) lines.push("Its profile image will be removed.");
    if (preview.otherFiles > 0 || preview.subfolders > 0) {
        const parts = [
            preview.otherFiles > 0 ? `${plural(preview.otherFiles, "other file")} (not media)` : null,
            preview.subfolders > 0 ? plural(preview.subfolders, "subfolder") : null,
        ].filter(Boolean);
        lines.push(`${parts.join(" and ")} in it will be deleted with the folder.`);
    }
    lines.push("⌘Z brings it all back until the app quits; then it goes to the Trash.");
    return (
        <>
            <ul className="list-disc space-y-1 pl-4">
                {lines.map((l) => (
                    <li key={l}>{l}</li>
                ))}
            </ul>
            {(preview.tags.length > 0 || preview.metadata > 0 || preview.profileImage) && (
                <p className="mt-2 text-neutral-500">
                    The folder's tags, metadata and profile image can't be brought back.
                </p>
            )}
        </>
    );
}

/** In a search's results: where the likely matches end and the guesses
 *  begin (at the top: no clear matches, all guesses). With tag pills
 *  (`guesses`): where the tagged files end and the Model's likely matches
 *  begin. */
function SureLine({ sure, guesses = null }: { sure: number; guesses?: number | null }): JSX.Element {
    return (
        <div className="flex items-center gap-3 px-5 py-2 text-[11px] text-neutral-500">
            <span className="h-px flex-1 bg-neutral-700" />
            <span className="shrink-0">
                {guesses != null
                    ? `Not tagged · ${guesses} likely match${guesses === 1 ? "" : "es"} below`
                    : sure === 0
                      ? "No clear matches · these are guesses, best first"
                      : `${sure} likely match${sure === 1 ? "" : "es"} above · guesses below`}
            </span>
            <span className="h-px flex-1 bg-neutral-700" />
        </div>
    );
}
