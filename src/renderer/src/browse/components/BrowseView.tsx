import { startHeldCull } from "@renderer/lib/heldCull";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDataVersion, useHistoryVersion } from "@renderer/hooks/useHistoryVersion";
import type {
    DbFile,
    FilterNode,
    DbTag,
    View,
} from "../../shared/types/types";
import MediaTile from "./MediaTile";
import { useStatus } from "../../contexts/StatusContext";
import { SortMode } from "../types/browserTypes";
import { SORTS, sortFiles } from "@renderer/lib/sorts";
import { inSelection } from "@renderer/lib/selection";
import BrowseRow from "./BrowseRow";
import CollectionPanel from "./CollectionPanel";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useTags } from "@renderer/contexts/TagsContext";
import { toMediaUrl } from "@renderer/lib/media";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { SlotResolver } from "@renderer/hooks/useScrollSlots";
import ScrollView from "@renderer/components/ScrollView";
import type { TileShape } from "@renderer/media/MediaLayer";
import { turnedAspect } from "@renderer/lib/turn";
import { INSPECT_MS, INSPECT_OUT_MS } from "@renderer/lib/inspect";
import { showInFolder } from "@renderer/lib/filesystem";
import { TagIcon } from "@renderer/components/icons/TagIcon";
import { usePreloadNext } from "@renderer/hooks/usePreloadNext";
import FolderTagPanel from "./FolderTagPanel";
import { useGuardedMove } from "@renderer/hooks/useGuardedMove";
import { heartFile } from "@renderer/lib/heart";
import { KEYS, isTyping } from "@renderer/lib/keys";
import ConfirmDialog from "@renderer/components/ConfirmDialog";
import { usePin } from "@renderer/contexts/PinContext";
import { useSimilarRequest, type SimilarMode } from "@renderer/contexts/SimilarRequestContext";
import { Frozen } from "@renderer/lib/Frozen";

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
    const [folderProfileHash, setFolderProfileHash] = useState<string | null>(
        null,
    );
    const [folderProfileMap, setFolderProfileMap] = useState<
        Record<string, string | null>
    >({});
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
        folderMetaVersion,
        showUnsorted,
        setShowUnsorted,
        looking,
        endLook,
        folderPrefixes,
        checkedFolders,
        setAllChecked,
        selectAll,
    } = useFolders();
    // Not looking at a collection, Browse shows the selection.
    const prefixKey = folderPrefixes === null ? "*" : JSON.stringify(folderPrefixes);
    useEffect(() => {
        listScroll.current = 0;
    }, [activeFolder, showUnsorted]);
    const { refreshTags, activeFilter, filter, applyFilter, clearFilter } = useTags();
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
        reload();
        setFileView(null);
        setBrowseScrollIndex(null);
    }, [rootPath, activeFolder, activeFilter, showUnsorted, looking, prefixKey]);

    // The launch-time catch-up scan can add, move or drop files in bulk
    // without per-file events: reload the list once it's done.
    useEffect(() => {
        return window.api.onLibraryScanned((result) => {
            if (result)
                reload();
        });
    }, [activeFolder, activeFilter, showUnsorted]);

    // G: the tile (or row) under the mouse in the file view, as in Sweep,
    // Pass and Compare; G again, or Esc, closes it. R: turns the tile (or
    // row) under the mouse, zoomed or not (one undo step per press). S:
    // hearts it (a stamp on it). Not while picking a folder picture. (An open tag picker keeps Esc for
    // itself.)
    useEffect(() => {
        if (!active) return;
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
    }, [active, browseScrollIndex]);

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
        if (historyVersion > 0) reload();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [historyVersion]);
    // A cull of held files finished (their held marks went).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => window.api.onHeldChanged(() => reload()), []);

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

    // Loads what Browse shows: the look (a collection, Unsorted or all
    // files) or else the selection, then the filter (tags, text) on it.
    // Reads the latest state, so callbacks can call it any time.
    const scope = useRef({ activeFolder, activeFilter, showUnsorted, looking, folderPrefixes });
    scope.current = { activeFolder, activeFilter, showUnsorted, looking, folderPrefixes };
    const loadSeq = useRef(0);
    const reload = useCallback(async () => {
        const { activeFolder: folder, activeFilter: filter, showUnsorted: unsorted, looking: look, folderPrefixes: prefixes } =
            scope.current;
        const seq = ++loadSeq.current;
        const [result, matching] = await Promise.all([
            !look
                ? window.api.getAllActiveFiles().then((all) => all.filter((f) => inSelection(f.path, prefixes)))
                : unsorted
                  ? window.api.getRootFiles()
                  : folder
                    ? window.api.getFilesInFolder(folder)
                    : window.api.getAllActiveFiles(),
            filter ? window.api.getFileIdsByFilter(filter) : Promise.resolve(null),
        ]);
        if (seq !== loadSeq.current) return;
        if (matching) {
            const set = new Set(matching);
            setFiles(result.filter((f) => set.has(f.id)));
        } else {
            setFiles(result);
        }
    }, []);

    //load folder metadata on folder change
    useEffect(() => {
        if (!activeFolder) {
            setFolderProfileHash(null);
            setFolderTags([]);
            return;
        }

        const load = async () => {
            try {
                const [dbFolder, tags] = await Promise.all([
                    window.api.getFolder(activeFolder),
                    window.api.getFolderTags(activeFolder),
                ]);
                setFolderTags(tags);
                setFolderProfileHash(dbFolder?.profile_image_hash ?? null);
            } catch {
                setFolderProfileHash(null);
                setFolderTags([]);
            }
        };

        load();
        // historyVersion: an undo/redo may have changed the folder's tags
        // or picture.
    }, [rootPath, activeFolder, historyVersion, folderMetaVersion]);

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
    // Nor while Browse is hidden (each no in a pass): that waits until
    // it shows again.
    const staleFilterList = useRef(false);
    useEffect(() => {
        if (dataVersion === 0 || !activeFilter) return;
        if (browseScrollIndex !== null || !active) {
            staleFilterList.current = true;
            return;
        }
        reload();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dataVersion]);
    useEffect(() => {
        if (!active || browseScrollIndex !== null || !staleFilterList.current) return;
        staleFilterList.current = false;
        if (activeFilter) reload();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [browseScrollIndex === null, active]);
    // A fresh load (other folder or filter) makes any pending reload moot.
    useEffect(() => {
        staleFilterList.current = false;
    }, [rootPath, activeFolder, activeFilter, showUnsorted, looking, prefixKey]);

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
        if (selectMode || e?.metaKey || e?.ctrlKey) {
            toggleSelected(file);
        } else {
            if (search && !similar) recordTextSearch(search.words);
            openFileView(index);
        }
    };

    // After a batch (Batch Tag): the selection is kept so the same files
    // can be dragged/moved next.
    const handleAfterBatch = () => {
        refreshTags();
    };

    // ── Search (the Model) ──
    // The words are the app's (the top bar, TagsContext): they only order
    // Browse, best match first (files marked "not this" stay out unless
    // shown), with a line where the likely matches end.
    const {
        textQuery,
        setTextQuery,
        textSearch: search,
        textNoes,
        setTextNo,
        showLeftOut,
        canSearch,
        recordTextSearch,
    } = useTags();
    const noeSet = useMemo(() => new Set(textNoes), [textNoes]);
    const setSearchNo = (file: DbFile, on: boolean) => setTextNo(file.id, on);

    // ── Find similar: a file's lookalikes in the whole library, best first ──
    const [similar, setSimilar] = useState<{
        file: DbFile;
        mode: SimilarMode;
        /** Where Browse was, to go back to on ✕ (null: it didn't move). */
        back: {
            look: { folder: string | null; unsorted: boolean } | null;
            selected: string[] | null;
            filter: typeof filter;
            text: string;
        } | null;
    } | null>(null);
    const [similarResult, setSimilarResult] = useState<{
        order: number[];
        moments: Record<number, number>;
        unread?: number;
        error?: string;
    } | null>(null);
    // The way last picked: the next Find similar starts with it (Looks
    // only while the Model is ready).
    const lastSimilarMode = useRef<SimilarMode>("looks");
    const [similarBusy, setSimilarBusy] = useState(false);
    // Going somewhere else ends it (but not our own switch to the library).
    const ownSwitch = useRef(false);
    useEffect(() => {
        if (ownSwitch.current) {
            ownSwitch.current = false;
            return;
        }
        setSimilar(null);
    }, [rootPath, activeFolder, filter, showUnsorted, looking, prefixKey]);
    useEffect(() => {
        setSimilarResult(null);
        if (!similar) {
            setSimilarBusy(false);
            return;
        }
        let stale = false;
        setSimilarBusy(true);
        void (similar.mode === "looks"
            ? window.api.modelSimilar(similar.file.id, null)
            : window.api.colorSimilar(similar.file.id, similar.mode, null)
        )
            .then((r) => {
                if (stale) return;
                setSimilarBusy(false);
                setSimilarResult(r);
            });
        return () => {
            stale = true;
        };
    }, [similar]);
    // The whole library: the look, the selection, the filter and the words
    // step aside meanwhile (✕ puts them back). `keep`: they stay, and only
    // the order changes.
    const startSimilar = (file: DbFile, keep = false) => {
        const moves = !keep && (looking || folderPrefixes !== null || filter !== null || textQuery !== "");
        if (moves) {
            ownSwitch.current = true;
            if (looking) endLook();
            if (folderPrefixes !== null) selectAll();
            if (filter) clearFilter();
            setTextQuery("");
        }
        const mode = lastSimilarMode.current === "looks" && !canSearch ? "palette" : lastSimilarMode.current;
        setSimilar({
            file,
            mode,
            back: moves
                ? {
                      look: looking ? { folder: activeFolder, unsorted: showUnsorted } : null,
                      selected: folderPrefixes !== null ? [...checkedFolders] : null,
                      filter,
                      text: textQuery,
                  }
                : null,
        });
    };
    // Asked for from a file view elsewhere.
    const { request: similarRequest } = useSimilarRequest();
    useEffect(() => {
        if (similarRequest) startSimilar(similarRequest.file, similarRequest.keep);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [similarRequest?.n]);
    const endSimilar = () => {
        const back = similar?.back;
        setSimilar(null);
        // Back where it was (going anywhere else meanwhile ended it already).
        if (back) {
            if (back.look) {
                setActiveFolder(back.look.folder);
                setShowUnsorted(back.look.unsorted);
            }
            if (back.selected) setAllChecked(back.selected);
            if (back.filter) applyFilter(back.filter);
            if (back.text) setTextQuery(back.text);
        }
    };
    // The top bar shows it and its ✕.
    const { setCurrent: setSimilarShown, endRef: similarEndRef, modeRef: similarModeRef } = useSimilarRequest();
    similarEndRef.current = endSimilar;
    similarModeRef.current = (mode: SimilarMode) => {
        if (mode === "looks" && !canSearch) return;
        lastSimilarMode.current = mode;
        setSimilar((s) => (s && s.mode !== mode ? { ...s, mode } : s));
    };
    useEffect(
        () =>
            setSimilarShown(
                similar
                    ? {
                          file: similar.file,
                          mode: similar.mode,
                          canLooks: canSearch,
                          busy: similarBusy,
                          unread: similarResult?.unread,
                          error: similarResult?.error,
                      }
                    : null,
            ),
        [similar, similarBusy, similarResult, setSimilarShown, canSearch],
    );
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
    // A file in a collection as its picture (one undo step).
    const useAsPicture = async (file: DbFile) => {
        if (!file.path.includes("/")) return;
        const folder = file.path.slice(0, file.path.indexOf("/"));
        await window.api.setFolderProfileImage(folder, file.content_hash);
        if (folder === activeFolder) setFolderProfileHash(file.content_hash);
        setFolderProfileMap((m) => ({ ...m, [folder]: file.content_hash }));
        handleFolderMetadataChanged();
    };

    const openFileMenu = (e: React.MouseEvent, file: DbFile) => {
        e.preventDefault();
        setFileMenu({ x: e.clientX, y: e.clientY, file });
    };

    // The files come narrowed by the collections and the filter; this is
    // the order: Similar's, else the words' (best match first; files the
    // Model hasn't read at the end), else the sort.
    const byWords = !similar && !!search && !search.error;
    const order = similar ? (similarResult && !similarResult.error ? similarResult.order : null) : byWords ? search!.matches : null;
    const moments = similar ? similarResult?.moments : search?.moments;
    const sortedFiles = useMemo(() => {
        const shown = byWords && !showLeftOut && noeSet.size > 0 ? files.filter((f) => !noeSet.has(f.id)) : files;
        const plain = sortFiles(shown, sortMode, sortDirection);
        if (!order) return plain;
        const at = new Map(order.map((id, i) => [id, i]));
        return plain.sort((a, b) => (at.get(a.id) ?? Infinity) - (at.get(b.id) ?? Infinity));
    }, [files, sortMode, sortDirection, order, byWords, showLeftOut, noeSet]);
    // Cull first: the held files in the collection looked at (main/held.ts).
    const heldHere = looking ? (showUnsorted ? "" : activeFolder) : null;
    const heldCount = useMemo(() => files.reduce((n, f) => n + (f.held ? 1 : 0), 0), [files]);

    // Where the likely matches end (they come first): the line's place.
    const likelyCount = useMemo(() => {
        if (!byWords) return null;
        const likely = new Set(search!.matches.slice(0, search!.likely));
        let n = 0;
        while (n < sortedFiles.length && likely.has(sortedFiles[n].id)) n++;
        return n;
    }, [byWords, search, sortedFiles]);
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
                reload();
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
    }, [rootPath, activeFolder, showUnsorted, activeFilter, looking, prefixKey, reload]);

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
                onUseAsPicture={(file) => void useAsPicture(file)}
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
                moments={moments}
                onSimilar={(file, keep) => {
                    dropFileView();
                    startSimilar(file, keep);
                }}
                onPin={pinAndCompare}
                searchRefine={
                    !similar && search && !search.error
                        ? { words: search.words, isNo: (id: number) => noeSet.has(id), setNo: setSearchNo }
                        : undefined
                }
                progress={{
                    index: browseScrollIndex + 1,
                    total: sortedFiles.length,
                    sure: likelyCount ?? undefined,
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
                {looking ? (
                    <h2 className="flex min-w-0 items-center gap-1 text-sm font-medium text-neutral-300">
                        <span className="shrink-0 font-normal text-neutral-500">Looking at</span>
                        <span className="truncate">{showUnsorted ? "Unsorted" : (activeFolder ?? "all files")}</span>
                        <button
                            onClick={endLook}
                            title="Back to the selection"
                            className="shrink-0 rounded px-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
                        >
                            ×
                        </button>
                    </h2>
                ) : (
                    <h2 className="truncate text-sm font-medium text-neutral-300">
                        {folderPrefixes === null
                            ? "All files"
                            : folderPrefixes.length === 0
                              ? "No collections selected"
                              : folderPrefixes.length === 1
                                ? folderPrefixes[0] === ""
                                    ? "Unsorted"
                                    : folderPrefixes[0]
                                : `${folderPrefixes.length} collections`}
                    </h2>
                )}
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
                    {byWords && (
                        <span
                            title={`Best match for "${search!.words}" first (clear the words for the sort again)`}
                            className="flex items-center rounded bg-neutral-700 px-2 py-1 text-xs text-neutral-200"
                        >
                            Match
                        </span>
                    )}
                    {(Object.keys(SORTS) as SortMode[]).map((mode) => (
                        <button
                            key={mode}
                            onClick={() => setSortMode(mode)}
                            title={byWords ? `${SORTS[mode].title} (once the words are cleared)` : SORTS[mode].title}
                            className={`flex items-center gap-1 text-xs rounded px-2 py-1 transition-colors ${
                                sortMode === mode && !byWords
                                    ? "bg-neutral-700 text-neutral-200"
                                    : sortMode === mode
                                      ? "text-neutral-400 hover:text-neutral-300"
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
                        title="Batch tag"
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

        {/* Body */}
        <div className="flex flex-1 overflow-hidden">
            <div className="flex flex-1 flex-col overflow-hidden">
                {heldHere !== null && heldCount > 0 && (
                    <div className="flex items-center gap-3 border-b border-neutral-800 bg-neutral-900 px-4 py-2 text-xs text-neutral-300">
                        <span>
                            {heldCount === 1 ? "1 file held" : `${heldCount} files held`}: not read by the Model or
                            measured until culled
                        </span>
                        <button
                            onClick={() => {
                                setView("pass");
                                startHeldCull(heldHere);
                            }}
                            className="rounded bg-neutral-200 px-2.5 py-1 font-medium text-neutral-900 hover:bg-white"
                        >
                            Cull them
                        </button>
                    </div>
                )}
                {files.length > 0 && addingNote && (
                    <div className="flex items-center gap-2 px-4 py-1.5 text-xs text-neutral-400">
                        <span className="h-3 w-3 animate-spin rounded-full border-2 border-neutral-600 border-t-neutral-300" />
                        {addingNote}
                    </div>
                )}
                {/* Hidden: the grid isn't redrawn for changes made elsewhere
                    (a pass's auto-scroll stalled on it at every file). */}
                <Frozen frozen={!active} render={() => (files.length === 0 ? (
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
                        {[
                            { from: 0, to: likelyCount ?? sortedFiles.length },
                            ...(likelyCount !== null ? [{ from: likelyCount, to: sortedFiles.length }] : []),
                        ].map((part, p) => (
                        <Fragment key={p}>
                        {p === 1 && part.to > part.from && <LikelyLine likely={likelyCount!} />}
                        {part.to > part.from && (
                        <div
                            className={`grid-media px-4 ${p === 0 ? "pt-4" : ""} ${
                                p === 0 && likelyCount !== null ? "pb-2" : "pb-4"
                            }`}
                            style={
                                {
                                    "--grid-tile-size": `${tileSize}px`,
                                } as React.CSSProperties
                            }
                        >
                            {sortedFiles.slice(part.from, part.to).map((file, k) => {
                                const i = part.from + k;
                                return (
                                <div
                                    key={file.id}
                                    data-browse-index={i}
                                    className={`relative cursor-pointer overflow-hidden transition-all ${
                                        isSelected(file)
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

                                    {!!file.held && (
                                        <div
                                            className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-full bg-black/75 px-1.5 text-[10px] text-neutral-300"
                                            title="Held for a cull: not read by the Model or measured yet"
                                        >
                                            held
                                        </div>
                                    )}
                                    {!similar && search && noeSet.has(file.id) && (
                                        <div
                                            className="pointer-events-none absolute bottom-1.5 left-1.5 rounded-full bg-red-900/90 px-1.5 text-[10px] text-red-100"
                                            title={`Marked "not this" for "${search.words}"`}
                                        >
                                            not this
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
                            {index === likelyCount && <LikelyLine likely={likelyCount} />}
                            <div data-browse-index={index} onContextMenu={(e) => openFileMenu(e, file)}>
                            <BrowseRow
                                file={file}
                                rank={sortMode === "rank" ? index + 1 : null}
                                rootPath={rootPath!}
                                onClick={(e) => handleTileClick(file, index, e)}
                                onDragOut={() => handleDragOut(file)}
                                previewOff={fileView != null}
                                isSelected={isSelected(file)}
                            />
                            </div>
                            </Fragment>
                        ))}
                    </div>
                ))} />
            </div>

            {/* The collection looked at: picture, name, fields, facts, folder tags */}
            {looking && (activeFolder || showUnsorted) && (
                <div className="w-80 flex-shrink-0 overflow-y-auto border-l border-neutral-800 bg-neutral-900">
                    <CollectionPanel
                        key={activeFolder ?? ""}
                        path={activeFolder}
                        active={active}
                        setView={setView}
                        onDelete={async () => {
                            if (!activeFolder) return;
                            const preview = await window.api.folderDeletePreview(activeFolder);
                            setFolderDelete({
                                step: "choose",
                                folder: activeFolder,
                                files: preview?.files ?? files.length,
                            });
                        }}
                        rules={
                            <FolderTagPanel
                                part="rules"
                                folderTags={folderTags}
                                onAddFolderTag={handleAddFolderTag}
                                onRemoveFolderTag={handleRemoveFolderTag}
                                onFolderTagsChanged={reloadFolderTags}
                            />
                        }
                    />
                </div>
            )}

            {/* Batch Tag */}
            {showTagPanel && (
                <div className="w-72 border-l border-neutral-800 flex-shrink-0">
                    <FolderTagPanel
                        part="batch"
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
                    style={{ left: Math.min(fileMenu.x, window.innerWidth - 200), top: Math.min(fileMenu.y, window.innerHeight - 210) }}
                    onMouseDown={(e) => e.stopPropagation()}
                >
                    <button
                        onClick={() => {
                            const f = fileMenu.file;
                            setFileMenu(null);
                            startSimilar(f);
                        }}
                        className="px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800 disabled:cursor-not-allowed disabled:text-neutral-600 disabled:hover:bg-transparent"
                    >
                        Find similar
                    </button>
                    <button
                        title="Only the order changes: the selection, filter and words stay"
                        onClick={() => {
                            const f = fileMenu.file;
                            setFileMenu(null);
                            startSimilar(f, true);
                        }}
                        className="px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800 disabled:cursor-not-allowed disabled:text-neutral-600 disabled:hover:bg-transparent"
                    >
                        Find similar, with current filters
                    </button>
                    {fileMenu.file.path.includes("/") && (
                        <>
                            <div className="my-1 border-t border-neutral-800" />
                            <button
                                onClick={() => {
                                    const f = fileMenu.file;
                                    setFileMenu(null);
                                    void useAsPicture(f);
                                }}
                                className="px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                            >
                                Use as collection picture
                            </button>
                        </>
                    )}
                    {!similar && search && !search.error && (
                        <>
                            <div className="my-1 border-t border-neutral-800" />
                            <button
                                onClick={() => {
                                    const f = fileMenu.file;
                                    setFileMenu(null);
                                    setSearchNo(f, !noeSet.has(f.id));
                                }}
                                className="px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                            >
                                {noeSet.has(fileMenu.file.id) ? "✓ " : ""}
                                {`Not this, for "${search.words}"`}
                            </button>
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
        fields: number;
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
    if (preview.fields > 0) {
        lines.push(`Its values for ${plural(preview.fields, "field")} will be deleted.`);
    }
    if (preview.profileImage) lines.push("Its picture will be removed.");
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
            {(preview.tags.length > 0 || preview.fields > 0 || preview.profileImage) && (
                <p className="mt-2 text-neutral-500">
                    The folder's tags, field values and picture can't be brought back.
                </p>
            )}
        </>
    );
}

/** Between the likely matches for the words and the weaker ones below. */
function LikelyLine({ likely }: { likely: number }): JSX.Element {
    return (
        <div className="flex items-center gap-3 px-4 py-2 text-[11px] text-neutral-500">
            <div className="h-px flex-1 bg-neutral-800" />
            {likely === 0
                ? "No likely matches · weaker matches below"
                : `${likely} likely match${likely === 1 ? "" : "es"} above · weaker matches below`}
            <div className="h-px flex-1 bg-neutral-800" />
        </div>
    );
}
