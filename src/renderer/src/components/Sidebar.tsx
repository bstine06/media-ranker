import { useSubfolders } from "@renderer/contexts/SubfolderContext";
import { useEffect, useRef, useState } from "react";
import { useHistoryVersion } from "@renderer/hooks/useHistoryVersion";
import { createPortal } from "react-dom";
import type { DbFile, DbTag, FolderNode, View } from "../shared/types/types";
import NavItem from "./NavItem";
import { useExports } from "@renderer/contexts/ExportsContext";
import { SweepIcon } from "./icons/SweepIcon";
import { useSettings } from "../contexts/SettingsContext";
import { useStatus } from "../contexts/StatusContext";
import ThumbnailImage from "@renderer/shared/components/ThumbnailImage";
import { FolderIcon } from "./icons/FolderIcon";
import { UNSORTED, useFolders } from "@renderer/contexts/FolderContext";
import { usePass } from "@renderer/contexts/PassContext";
import { PassIcon } from "./icons/PassIcon";
import { CompareIcon } from "./icons/CompareIcon";
import { TagIcon } from "./icons/TagIcon";
import { StatsIcon } from "./icons/StatsIcon";
import { KnifeIcon } from "./icons/KnifeIcon";
import { openSettingsTab } from "./SettingsView";
import { useModelStatus } from "@renderer/hooks/useModelStatus";
import { useModelSkills } from "@renderer/hooks/useModelSkills";
import { usePreparing } from "@renderer/hooks/usePreparing";
import { useTasteStatus } from "@renderer/hooks/useTasteStatus";
import { useGuardedMove } from "@renderer/hooks/useGuardedMove";
import { useEdgeResize } from "@renderer/hooks/useEdgeResize";
import { usePendingChange } from "@renderer/contexts/PendingChangeContext";
import { useMeasurers } from "@renderer/lib/measurers";
import { searchTags } from "@renderer/lib/tagSearch";
import { useCollections } from "@renderer/contexts/CollectionsContext";
import { sortValue } from "@renderer/lib/collectionSort";

/** The sidebar's widest (px), dragging its right edge. */
const SIDEBAR_MAX = 400;

// Makes an element a drop target for files dragged from Browse / the media
// player / Finder. dragenter/leave also fire for child elements, so track
// depth rather than a boolean.
function useFileDropTarget(onDropFiles: (absPaths: string[]) => void) {
    const [dragDepth, setDragDepth] = useState(0);
    const hasFiles = (e: React.DragEvent) =>
        Array.from(e.dataTransfer.types).includes("Files");
    return {
        isDropTarget: dragDepth > 0,
        dropHandlers: {
            onDragEnter: (e: React.DragEvent) => {
                if (!hasFiles(e)) return;
                e.preventDefault();
                setDragDepth((d) => d + 1);
            },
            onDragOver: (e: React.DragEvent) => {
                if (!hasFiles(e)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
            },
            onDragLeave: () => setDragDepth((d) => Math.max(0, d - 1)),
            onDrop: (e: React.DragEvent) => {
                if (!hasFiles(e)) return;
                e.preventDefault();
                e.stopPropagation();
                setDragDepth(0);
                const paths = Array.from(e.dataTransfer.files)
                    .map((f) => window.api.getPathForFile(f))
                    .filter(Boolean);
                if (paths.length > 0) onDropFiles(paths);
            },
        },
    };
}

/** A row's left edge: a thin accent line while its collection is in the
 *  selection (not while everything is: that's no limit). */
const selectionEdge = (on: boolean) => `border-l-2 pl-3 ${on ? "border-sky-400" : "border-transparent"}`;

function FolderItem({
    node,
    isActive,
    isSelected,
    inSelection,
    onOpen,
    onToggle,
    folderMetaVersion,
    onDropFiles,
}: {
    node: FolderNode;
    /** Looked at in Browse right now. */
    isActive: boolean;
    /** Shows as in the selection (a line on the left edge; none while
     *  everything is selected). */
    isSelected: boolean;
    /** In the selection (everything selected included). */
    inSelection: boolean;
    onOpen: () => void;
    onToggle: () => void;
    folderMetaVersion: number;
    onDropFiles: (absPaths: string[]) => void;
}): JSX.Element {
    const { isDropTarget, dropHandlers } = useFileDropTarget(onDropFiles);
    // Files in subfolders: a quiet marker that opens Flatten.
    const { reports, openFor } = useSubfolders();
    const subfolders = reports.get(node.relativePath);
    // Right-click: whether new files from outside arrive held (cull first).
    const [holdNew, setHoldNew] = useState(false);
    useEffect(() => {
        let alive = true;
        window.api.getFolderHoldNew(node.relativePath).then((on) => alive && setHoldNew(on), () => {});
        return () => {
            alive = false;
        };
    }, [node.relativePath, folderMetaVersion]);
    const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
    useEffect(() => {
        if (!menu) return;
        const close = () => setMenu(null);
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
        window.addEventListener("mousedown", close);
        window.addEventListener("keydown", onKey);
        window.addEventListener("blur", close);
        return () => {
            window.removeEventListener("mousedown", close);
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("blur", close);
        };
    }, [menu]);
    const toggleHoldNew = () => {
        const on = !holdNew;
        setHoldNew(on);
        setMenu(null);
        window.api.setFolderHoldNew(node.relativePath, on).catch(() => setHoldNew(!on));
    };

    return (
        <div
            data-folder={node.relativePath}
            onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY });
            }}
            className={`flex items-center pr-2 transition-colors ${selectionEdge(isSelected)} ${
                isDropTarget
                    ? "bg-neutral-700 ring-1 ring-inset ring-neutral-400"
                    : isActive
                      ? "bg-neutral-800"
                      : "hover:bg-neutral-800"
            }`}
            {...dropHandlers}
        >
            <button
                onClick={(e) => (e.metaKey ? onToggle() : onOpen())}
                title={`Look at ${node.name} in Browse · ⌘-click: ${inSelection ? "take it out of" : "add it to"} the selection`}
                className={`flex min-w-0 flex-1 items-center rounded-md py-1 pr-1 text-left text-sm transition-colors ${
                    isActive ? "font-medium text-white" : "text-neutral-300 hover:text-white"
                }`}
            >
                <FolderPicture relativePath={node.relativePath} folderMetaVersion={folderMetaVersion} />
                <span className="truncate">{node.name}</span>
                {holdNew && (
                    <span
                        className="ml-1.5 shrink-0 rounded bg-neutral-800 px-1 text-[10px] text-neutral-400"
                        title="New files from outside arrive held for a cull (right-click to change)"
                    >
                        cull first
                    </span>
                )}
            </button>
            {subfolders && (
                <button
                    onClick={() => openFor(node.relativePath)}
                    title={`Has files in subfolders (${subfolders.files}) · Flatten…`}
                    className="shrink-0 rounded p-0.5 text-neutral-600 hover:bg-neutral-700 hover:text-neutral-200"
                >
                    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} className="h-3.5 w-3.5">
                        <path d="M3 6.5h4l1.5 1.5H17v7.5H3z" strokeLinejoin="round" />
                        <path d="M6 11h8M8 13.5h6" strokeLinecap="round" />
                    </svg>
                </button>
            )}
            {menu &&
                createPortal(
                    <div
                        className="fixed z-50 min-w-[14rem] rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                        style={{ left: menu.x, top: menu.y }}
                        onMouseDown={(e) => e.stopPropagation()}
                    >
                        <button
                            onClick={toggleHoldNew}
                            title="Files added from outside wait unread (no Model, no measuring) until a cull decides which stay"
                            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                        >
                            <span className="w-3 text-neutral-400">{holdNew ? "✓" : ""}</span>
                            Cull new files first
                        </button>
                    </div>,
                    document.body,
                )}
        </div>
    );
}

// A row that accepts dropped files (highlights while a file is over it).
function FileDropRow({
    onDropFiles,
    children,
}: {
    onDropFiles: (absPaths: string[]) => void;
    children: React.ReactNode;
}): JSX.Element {
    const { isDropTarget, dropHandlers } = useFileDropTarget(onDropFiles);
    return (
        <div
            className={`flex items-center transition-colors ${
                isDropTarget
                    ? "bg-neutral-700 ring-1 ring-inset ring-neutral-400"
                    : ""
            }`}
            {...dropHandlers}
        >
            {children}
        </div>
    );
}

function UnsortedItem({
    active,
    count,
    selected,
    onToggle,
    onSelect,
    onDropFiles,
}: {
    active: boolean;
    count: number;
    /** In the selection, like a collection. */
    selected: boolean;
    onToggle: () => void;
    onSelect: () => void;
    onDropFiles: (absPaths: string[]) => void;
}): JSX.Element {
    const { isDropTarget, dropHandlers } = useFileDropTarget(onDropFiles);
    return (
        <div
            className={`flex items-center pr-2 transition-colors ${selectionEdge(selected)} ${
                isDropTarget
                    ? "bg-neutral-700 ring-1 ring-inset ring-neutral-400"
                    : active
                      ? "bg-neutral-800"
                      : "hover:bg-neutral-800"
            }`}
            {...dropHandlers}
        >
            <button
                onClick={(e) => (e.metaKey ? onToggle() : onSelect())}
                title="Files sitting directly in the library folder · ⌘-click: in or out of the selection"
                className={`flex min-w-0 flex-1 items-center justify-between rounded-md py-1.5 pr-1 text-left text-sm transition-colors ${
                    active
                        ? "text-white font-medium"
                        : "text-neutral-400 hover:text-white"
                }`}
            >
                <span className="truncate">Unsorted</span>
                <span className="text-xs tabular-nums text-neutral-500">
                    {count}
                </span>
            </button>
        </div>
    );
}

// Exports: edited copies, apart from the library (not a collection: no
// selecting, nothing dropped in or out). Shown once there's one, or one
// on its way.
function ExportsItem({ active, onSelect }: { active: boolean; onSelect: () => void }): JSX.Element | null {
    const { exports, jobs } = useExports();
    if (exports.length === 0 && jobs.length === 0) return null;
    const busy = jobs.some((j) => j.state !== "failed");
    return (
        <div className={`flex items-center pr-2 hover:bg-neutral-800 transition-colors ${selectionEdge(false)}`}>
            <button
                onClick={onSelect}
                title="Edited copies made with Export"
                className={`flex min-w-0 flex-1 items-center justify-between rounded-md py-1.5 pr-1 text-left text-sm transition-colors ${
                    active ? "text-white font-medium" : "text-neutral-400 hover:text-white"
                }`}
            >
                <span className="flex items-center gap-1.5 truncate">
                    Exports
                    {busy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />}
                </span>
                <span className="text-xs tabular-nums text-neutral-500">{exports.length}</span>
            </button>
        </div>
    );
}

// The status row: the library's own message (scans and the like) and the
// work under way in the background, each on its own line with a bar:
// exports, the Model (download, reading, tag checks), measurers and copies
// being made. A finished export says so for a few seconds; a failed one
// stays until clicked away. New background work gets a line here.
function StatusRow({
    status,
    resetStatus,
    openModel,
}: {
    status: string;
    resetStatus: () => void;
    openModel: () => void;
}): JSX.Element | null {
    const { jobs, doneNote, clearDoneNote, cancelJob } = useExports();
    const model = useModelStatus();
    const skills = useModelSkills();
    const measurers = useMeasurers();
    const preparing = usePreparing();
    const taste = useTasteStatus();
    // Copies are often done in a blink (Sweep asks for many): a line only
    // for ones that take a moment, so it doesn't flicker.
    const [showPreparing, setShowPreparing] = useState(false);
    const preparingBusy = preparing.total > 0;
    useEffect(() => {
        if (!preparingBusy) {
            setShowPreparing(false);
            return;
        }
        const t = setTimeout(() => setShowPreparing(true), 600);
        return () => clearTimeout(t);
    }, [preparingBusy]);
    const running = jobs.find((j) => j.state === "running");
    const queued = jobs.filter((j) => j.state === "queued").length;
    const failed = jobs.filter((j) => j.state === "failed");
    const lines: JSX.Element[] = [];
    if (status !== "Ready") {
        lines.push(
            <p
                key="status"
                title={`${status}\n(click to hide)`}
                onClick={resetStatus}
                className="cursor-default line-clamp-3 text-neutral-300"
            >
                {status}
            </p>,
        );
    }
    if (running || queued > 0) {
        const pct = running?.progress != null ? Math.round(running.progress * 100) : null;
        const more = running ? queued : queued - 1;
        lines.push(
            <div key="export" className="min-w-0">
                <p className="truncate text-neutral-300" title={running?.name}>
                    {running ? `Exporting ${running.name}` : "Exporting…"}
                    {pct != null && <span className="text-neutral-500"> · {pct}%</span>}
                    {more > 0 && <span className="text-neutral-500"> · {more} more queued</span>}
                </p>
                <div className="mt-1 h-0.5 overflow-hidden rounded bg-neutral-700">
                    <div
                        className={`h-full bg-neutral-300 ${pct == null ? "w-1/3 animate-pulse" : "transition-[width] duration-150"}`}
                        style={pct != null ? { width: `${pct}%` } : undefined}
                    />
                </div>
            </div>,
        );
    } else if (doneNote) {
        lines.push(
            <p key="done" onClick={clearDoneNote} className="cursor-default truncate text-neutral-300" title={doneNote}>
                {doneNote}
            </p>,
        );
    }
    for (const j of failed) {
        lines.push(
            <p
                key={`f${j.id}`}
                onClick={() => cancelJob(j.id)}
                title={`${j.error ?? ""}\n(click to hide)`}
                className="cursor-default line-clamp-2 text-red-300"
            >
                Couldn't export {j.name}
                {j.error ? `: ${j.error}` : ""}
            </p>,
        );
    }
    // A line with a bar (value 0–1).
    const barLine = (key: string, text: string, value: number, note?: string) => (
        <div key={key} className="min-w-0">
            <p className="truncate text-neutral-300">
                {text}
                {note && <span className="text-neutral-500"> · {note}</span>}
            </p>
            <div className="mt-1 h-0.5 overflow-hidden rounded bg-neutral-700">
                <div className="h-full bg-neutral-300 transition-[width] duration-300" style={{ width: `${value * 100}%` }} />
            </div>
        </div>
    );
    // The Model: downloading, reading the library, checking tags (the view
    // has the rest).
    const modelLine = (text: string, value: number, note?: string, warn?: string, key = "model") => (
        <div key={key} className="min-w-0 cursor-pointer" onClick={openModel} title={warn ? `${warn}\n(click to open Settings → Model)` : "Open Settings → Model"}>
            <p className="truncate text-neutral-300">
                {warn && <span className="mr-1 font-bold text-amber-300">!</span>}
                {text}
                {note && <span className="text-neutral-500"> · {note}</span>}
            </p>
            <div className="mt-1 h-0.5 overflow-hidden rounded bg-neutral-700">
                <div className="h-full bg-neutral-300 transition-[width] duration-300" style={{ width: `${value * 100}%` }} />
            </div>
        </div>
    );
    if (model?.installed && model.library && (model.indexError || model.pausedBy === "error")) {
        lines.push(
            <p
                key="model"
                onClick={openModel}
                title={`${model.indexError ?? model.error ?? ""}\n(click to open Settings → Model)`}
                className="cursor-pointer truncate text-red-300"
            >
                {model.indexError ? "Model: couldn't open the embeddings" : "Model: couldn't load"}
            </p>,
        );
    } else if (model?.download) {
        const { received, total } = model.download;
        lines.push(modelLine("Downloading Model", received / total, `${Math.floor((received / total) * 100)}%`));
    } else if (model?.installed && model.library && model.pending > 0) {
        const read = model.done + model.failed;
        lines.push(
            modelLine(
                `Indexing for Model · ${read.toLocaleString()} of ${model.total.toLocaleString()}`,
                model.total ? read / model.total : 0,
                model.running ? undefined : "paused",
                model.running && model.onBattery ? "On battery: indexing drains it faster" : undefined,
            ),
        );
    }
    if (skills?.checking) {
        const { done, total } = skills.checking;
        lines.push(
            modelLine(
                `Model: checking tags · ${done.toLocaleString()} of ${total.toLocaleString()}`,
                total ? done / total : 0,
                undefined,
                undefined,
                "model-check",
            ),
        );
    }
    if (taste.running) {
        const p = taste.progress;
        lines.push(
            modelLine(
                "Model: learning your taste",
                p && p.total ? p.done / p.total : 0,
                p ? `${p.done} of ${p.total}` : undefined,
                undefined,
                "model-taste",
            ),
        );
    }
    for (const m of measurers?.measurers ?? []) {
        if (!m.on || m.error || m.done >= m.total) continue;
        lines.push(
            barLine(
                `measure-${m.id}`,
                `Measuring ${m.id === "loudness" && m.builtin ? "loudness" : m.name} · ${m.done.toLocaleString()} of ${m.total.toLocaleString()}`,
                m.done / m.total,
            ),
        );
    }
    if (showPreparing && preparingBusy) {
        const { done, total } = preparing;
        lines.push(
            barLine(
                "preparing",
                `Preparing ${total === 1 ? "a file" : `files · ${done.toLocaleString()} of ${total.toLocaleString()}`}`,
                total ? done / total : 0,
            ),
        );
    }
    if (lines.length === 0) return null;
    return (
        <div className="mx-2 mb-2 flex shrink-0 flex-col gap-1.5 rounded-lg border border-neutral-800 bg-neutral-800/60 px-3 py-2 text-[11px]">
            {lines}
        </div>
    );
}

// A choice in the filing panel's list.
// A folder's picture, or the folder icon if it has none (the folder list,
// the filing list).
function FolderPicture({
    relativePath,
    folderMetaVersion,
    small = false,
}: {
    relativePath: string;
    folderMetaVersion: number;
    small?: boolean;
}): JSX.Element {
    const [profileImageHash, setProfileImageHash] = useState<string | null>();
    const historyVersion = useHistoryVersion();
    useEffect(() => {
        const load = async () => {
            try {
                const folder = await window.api.getFolder(relativePath);
                setProfileImageHash(folder?.profile_image_hash ?? null);
            } catch {
                setProfileImageHash(null);
            }
        };
        load();
    }, [relativePath, folderMetaVersion, historyVersion]);
    return profileImageHash ? (
        <ThumbnailImage
            contentHash={profileImageHash}
            className={`${small ? "mr-1.5 h-5 w-5" : "mr-2 h-6 w-6"} shrink-0 rounded-full`}
        />
    ) : (
        <div className={`${small ? "mr-1.5" : "mr-2"} shrink-0 rounded-full bg-neutral-700`}>
            <FolderIcon className={`${small ? "m-0.5" : "m-1"} h-4 w-4 text-neutral-500`} />
        </div>
    );
}

function FilingRow({
    selected,
    onClick,
    children,
}: {
    selected: boolean;
    onClick: () => void;
    children: React.ReactNode;
}): JSX.Element {
    return (
        <button
            onClick={onClick}
            className={`flex w-full items-center gap-1 truncate rounded px-2 py-1.5 text-left text-xs transition-colors ${
                selected ? "bg-neutral-200 text-neutral-900" : "text-neutral-300 hover:bg-neutral-800"
            }`}
        >
            {children}
        </button>
    );
}

export default function Sidebar({
    view,
    setView,
    onChangeLibrary,
    onRescanLibrary,
    isFullscreen,
}: {
    view: View;
    setView: (v: View) => void;
    onChangeLibrary: () => void;
    onRescanLibrary: () => void;
    isFullscreen: boolean;
}): JSX.Element {
    const [search, setSearch] = useState("");
    const { status, setStatus, resetStatus } = useStatus();

    const { guardedMove, moveDialog } = useGuardedMove();
    const handleDropOnFolder = async (folder: string, absPaths: string[]) => {
        const result = await guardedMove(absPaths, folder);
        if (!result) return;
        const { moved, errors } = result;
        if (errors.length > 0) {
            setStatus(errors.join(" · "));
        } else if (moved > 0) {
            setStatus(
                `Moved ${moved} file${moved === 1 ? "" : "s"} to ${folder || "the library folder"}`,
            );
            setTimeout(resetStatus, 2500);
        }
    };
    const { rootPath, folders, checkedFolders, toggleFolder, activeFolder, setActiveFolder, folderMetaVersion, refreshFolders, looking, endLook } = useFolders();
    const { enterPass } = usePass();
    const { showUnsorted, setShowUnsorted } = useFolders();
    const { alwaysShowUnsorted } = useSettings();

    // Count of files sitting directly in the library folder; refreshed when
    // files are added, removed, or moved.
    const [unsortedCount, setUnsortedCount] = useState(0);
    useEffect(() => {
        if (!rootPath) return;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const refresh = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                window.api.countRootFiles().then(setUnsortedCount).catch(() => {});
            }, 150);
        };
        refresh();
        const unsubs = [
            window.api.onMediaAdded(refresh),
            window.api.onMediaRemoved(refresh),
            window.api.onMediaRenamed(refresh),
            window.api.onLibraryScanned(refresh),
            window.api.onHistoryApplied(refresh),
        ];
        return () => {
            if (timer) clearTimeout(timer);
            unsubs.forEach((u) => u());
        };
    }, [rootPath]);

    // Last unsorted file got filed away while looking at Unsorted: back to
    // the selection.
    useEffect(() => {
        if (showUnsorted && unsortedCount === 0 && !alwaysShowUnsorted) endLook();
    }, [showUnsorted, unsortedCount, alwaysShowUnsorted, endLook]);

    // New folder
    const [creatingFolder, setCreatingFolder] = useState(false);
    const [newFolderName, setNewFolderName] = useState("");
    const [createFolderError, setCreateFolderError] = useState<string | null>(null);

    const newFolderInputRef = useRef<HTMLInputElement>(null);

    const cancelCreateFolder = () => {
        setCreatingFolder(false);
        setNewFolderName("");
        setCreateFolderError(null);
    };

    // Opening it puts the cursor in the name box (after the click that
    // opened it has finished, so nothing takes focus back), and Esc leaves
    // it from anywhere, not only from inside the box.
    useEffect(() => {
        if (!creatingFolder) return;
        const raf = requestAnimationFrame(() => newFolderInputRef.current?.focus());
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            cancelCreateFolder();
        };
        window.addEventListener("keydown", onKey, true);
        return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener("keydown", onKey, true);
        };
    }, [creatingFolder]);

    // Makes a folder (the + box, the search's "Create folder" row, filing
    // dropped files). Returns its path, or the error.
    const makeFolder = async (name: string): Promise<{ relativePath: string } | { error: string }> => {
        // (A new folder joins the selection if everything was selected:
        // FolderContext.)
        const result = await window.api.createFolder(name);
        if ("error" in result) return result;
        await refreshFolders();
        return result;
    };
    // The same, with a failure shown under the search box.
    const createFolderNamed = async (name: string): Promise<boolean> => {
        const result = await makeFolder(name);
        if ("error" in result) {
            setCreateFolderError(result.error);
            return false;
        }
        revealNewFolder(result.relativePath);
        return true;
    };

    // A folder just made in the app: open it in Browse and scroll the list
    // to it, with no search hiding it.
    const [scrollTo, setScrollTo] = useState<string | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const revealNewFolder = (path: string) => {
        setSearch("");
        openInBrowse(path);
        setScrollTo(path);
    };
    useEffect(() => {
        if (!scrollTo) return;
        const row = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-folder]") ?? [])].find(
            (el) => el.dataset.folder === scrollTo,
        );
        if (!row) return; // not listed yet: tries again when folders update
        row.scrollIntoView({ block: "center" });
        setScrollTo(null);
    }, [scrollTo, folders, search]);

    // ── Filing dropped files ─────────────────────────────────────────────
    // Files dropped on the folder search start filing them: the rest of the
    // app is covered (unusable) while you search for a folder, pick one (or
    // Unsorted, or "Create folder" with the typed name) and confirm. Nothing
    // moves, and no folder is made, until Confirm; Undo (or Esc) leaves the
    // files where they were.
    type FilingTarget =
        | { kind: "folder"; path: string }
        | { kind: "unsorted" }
        | { kind: "new"; name: string };
    const [filing, setFiling] = useState<string[] | null>(null);
    const [filingQuery, setFilingQuery] = useState("");
    const [filingTarget, setFilingTarget] = useState<FilingTarget | null>(null);
    const [filingError, setFilingError] = useState<string | null>(null);
    const [filingBusy, setFilingBusy] = useState(false);
    // Cull first: the files arrive held (main/held.ts). Off for every drop.
    const [filingHold, setFilingHold] = useState(false);
    const searchDrop = useFileDropTarget((paths) => {
        setFiling(paths);
        setFilingQuery(search);
        setFilingTarget(null);
        setFilingError(null);
        setFilingHold(false);
    });
    const endFiling = () => {
        setFiling(null);
        setFilingQuery("");
        setFilingTarget(null);
        setFilingError(null);
        setFilingBusy(false);
        setFilingHold(false);
    };

    const filingQ = filingQuery.trim();
    const filingFolders = filingQ
        ? searchTags(filingQ, folders, folders.length)
        : [...folders].sort((a, b) => a.name.localeCompare(b.name));
    const filingOfferUnsorted = !filingQ || searchTags(filingQ, [{ name: "Unsorted" }]).length > 0;
    const filingOfferCreate =
        filingQ !== "" && !folders.some((n) => n.name.toLowerCase() === filingQ.toLowerCase());
    // Picking a different name (typing on after choosing "Create folder")
    // keeps the choice in step with what's typed.
    useEffect(() => {
        setFilingTarget((t) => (t?.kind === "new" ? (filingOfferCreate ? { kind: "new", name: filingQ } : null) : t));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [filingQ]);

    const filingTargetLabel = (t: FilingTarget) =>
        t.kind === "unsorted" ? "Unsorted" : t.kind === "new" ? `new folder "${t.name}"` : t.path;

    const confirmFiling = async () => {
        if (!filing || !filingTarget || filingBusy) return;
        setFilingBusy(true);
        setFilingError(null);
        let target = "";
        if (filingTarget.kind === "folder") target = filingTarget.path;
        let result: { moved: number; errors: string[] } | null;
        if (filingTarget.kind === "new") {
            // A new folder has no noes, so no confirm; made and filled in
            // one step, so one undo takes back both.
            const made = await window.api.moveIntoNewFolder(filing, filingTarget.name, filingHold);
            if ("error" in made) {
                setFilingError(made.error);
                setFilingBusy(false);
                return;
            }
            await refreshFolders();
            target = made.relativePath;
            result = made;
        } else {
            result = await guardedMove(filing, target, filingHold);
        }
        if (!result) {
            setFilingBusy(false);
            return;
        }
        const { moved, errors } = result;
        const where = target || "Unsorted";
        const madeNew = filingTarget.kind === "new";
        const held = filingHold ? " · held for a cull" : "";
        endFiling();
        setSearch("");
        if (madeNew) revealNewFolder(target);
        if (errors.length > 0) {
            setStatus(`Moved ${moved} of ${filing.length} to ${where}${held} · ${errors.join(" · ")}`);
        } else {
            setStatus(`Moved ${moved} file${moved === 1 ? "" : "s"} to ${where}${held}`);
            setTimeout(resetStatus, 2500);
        }
    };

    // While filing, keys belong to it: Esc undoes, Enter confirms (or picks
    // the first result), and nothing reaches the views behind the cover.
    // Typing still goes into the search box (only the event's travel is
    // stopped, not the typing).
    const filingKeys = useRef({ confirmFiling, endFiling, filingTarget, filingFolders, filingOfferUnsorted, filingOfferCreate, filingQ });
    filingKeys.current = { confirmFiling, endFiling, filingTarget, filingFolders, filingOfferUnsorted, filingOfferCreate, filingQ };
    useEffect(() => {
        if (!filing) return;
        const onKey = (e: KeyboardEvent) => {
            // The move confirm (folder noes) has the keys while it's open.
            if (document.querySelector("[data-modal]")) return;
            e.stopPropagation();
            const k = filingKeys.current;
            if (e.key === "Escape") {
                e.preventDefault();
                k.endFiling();
            } else if (e.key === "Enter") {
                e.preventDefault();
                if (k.filingTarget) k.confirmFiling();
                else if (k.filingFolders[0]) setFilingTarget({ kind: "folder", path: k.filingFolders[0].relativePath });
                else if (k.filingOfferCreate) setFilingTarget({ kind: "new", name: k.filingQ });
                else if (k.filingOfferUnsorted) setFilingTarget({ kind: "unsorted" });
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [filing]);

    const submitCreateFolder = async () => {
        if (!newFolderName.trim()) {
            cancelCreateFolder();
            return;
        }
        if (await createFolderNamed(newFolderName)) cancelCreateFolder();
    };

    const isSearching = search.trim().length > 0;

    // The collections in name order, or by a date field (selecting one
    // doesn't move it). By a date: those with none go last, by name.
    const nameOrder = [...folders].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    );
    const { fields: collectionFields, valuesOf } = useCollections();
    const dateFields = collectionFields.filter((f) => f.type === "date");
    const [listSort, setListSortState] = useState<{ field: number; dir: 1 | -1 } | null>(() => {
        try {
            return JSON.parse(localStorage.getItem("collections.sidebarSort") ?? "null");
        } catch {
            return null;
        }
    });
    const setListSort = (v: typeof listSort) => {
        setListSortState(v);
        localStorage.setItem("collections.sidebarSort", JSON.stringify(v));
    };
    const sortField = listSort ? dateFields.find((f) => f.id === listSort.field) : undefined;
    const byName = sortField
        ? nameOrder
              .map((n, i) => ({ n, i, k: sortValue(sortField, valuesOf(n.relativePath, sortField.id)) }))
              .sort((a, b) => {
                  if (a.k === null || b.k === null) return a.k === b.k ? a.i - b.i : a.k === null ? 1 : -1;
                  return (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i) * listSort!.dir;
              })
              .map((x) => x.n)
        : nameOrder;
    const [sortMenu, setSortMenu] = useState(false);
    useEffect(() => {
        if (!sortMenu) return;
        const close = () => setSortMenu(false);
        window.addEventListener("mousedown", close);
        return () => window.removeEventListener("mousedown", close);
    }, [sortMenu]);
    // Unsorted is selected like a collection; it counts while its row shows.
    const unsortedShown = unsortedCount > 0 || alwaysShowUnsorted;
    const unsortedChecked = checkedFolders.has(UNSORTED);
    // Everything selected = all collections (Unsorted too); none = no files.
    const allSelected =
        folders.every((n) => checkedFolders.has(n.relativePath)) && (unsortedChecked || !unsortedShown);

    const visibleFolders = isSearching
        ? searchTags(search.trim(), byName, byName.length)
        : byName;

    // Searching for a name no folder has exactly (ignoring case): offer to
    // make it, at the end of the results.
    const searchName = search.trim();
    const offerCreate =
        isSearching && !folders.some((n) => n.name.toLowerCase() === searchName.toLowerCase());

    // A collection's name (or All files, Unsorted) is a look in Browse, from
    // any view; the selection stays. ⌘-click adds or takes it out of the
    // selection (from everything: all except it).
    const { setOpenFile } = usePendingChange();
    const openInBrowse = (folder: string | null, unsorted = false) => {
        setOpenFile(null);
        if (view !== "browse") setView("browse");
        setActiveFolder(folder);
        setShowUnsorted(unsorted);
    };
    const inBrowse = view === "browse";
    const lookingAt = inBrowse && looking;
    const toggleInSelection = (path: string) => toggleFolder(path, [path]);

    // Settings, the sidebar's width (drag its right edge; remembered).
    const { sidebarWidth, setSidebarWidth } = useSettings();
    const resize = useEdgeResize({
        width: sidebarWidth,
        save: setSidebarWidth,
        min: 208,
        max: SIDEBAR_MAX,
        edge: "right",
    });
    // The view icons (8, Settings included): two rows of 4 once the sidebar
    // is narrower than 80% of its widest, so they don't get cramped.
    const iconRows = resize.width < SIDEBAR_MAX * 0.8 ? 2 : 1;

    const handleShowInFolder = (e: React.MouseEvent) => {
        e.stopPropagation();
        // file.path is relative, so reconstruct the absolute path
        window.api.showInFolder(`${rootPath}`);
    };

    return (
        <aside
            style={{ width: resize.width }}
            className={`relative flex shrink-0 flex-col border-r border-neutral-800 bg-neutral-900 h-full ${isFullscreen ? "pt-3" : ""}`}
        >
            {/* Drag to resize. */}
            <div
                onMouseDown={resize.onMouseDown}
                title="Drag to resize"
                className={`absolute inset-y-0 -right-1 z-30 w-2 cursor-ew-resize transition-colors ${
                    resize.dragging ? "bg-neutral-600" : "hover:bg-neutral-600/70"
                }`}
            />
            {/* Shown as soon as a library is open, folders or not: a new
                library with only loose files still needs its name, Unsorted
                and a way to make the first folder. */}
            {rootPath && (
                <div className="flex flex-col flex-1 pb-3 min-h-0">
                    <h1
                        className="cursor-pointer text-lg px-3 font-semibold tracking-wide text-neutral-300"
                        onClick={handleShowInFolder}
                        title={"Show in Finder"}
                    >
                        {rootPath!.split("/").pop()}
                    </h1>

                    {filing && (
                        <>
                            {/* Covers the whole app while filing. */}
                            {createPortal(
                                <div data-modal className="fixed inset-0 z-40 bg-black/60" />,
                                document.body,
                            )}
                            {/* The filing panel, above the cover. */}
                            <div className="relative z-50 mx-2 my-2 flex flex-col gap-2 rounded-lg border border-neutral-600 bg-neutral-900 p-2 shadow-2xl">
                                <p className="px-1 text-[11px] text-neutral-400">
                                    Add{" "}
                                    <span className="text-neutral-200">
                                        {filing.length === 1
                                            ? filing[0].split("/").pop()
                                            : `${filing.length} files`}
                                    </span>{" "}
                                    to…
                                </p>
                                <input
                                    type="text"
                                    autoFocus
                                    value={filingQuery}
                                    onChange={(e) => {
                                        setFilingQuery(e.target.value);
                                        setFilingError(null);
                                    }}
                                    placeholder="Search folders, or type a new name…"
                                    className="w-full rounded-md bg-neutral-800 px-2 py-1 text-xs text-neutral-300 placeholder-neutral-600 outline-none ring-1 ring-neutral-600"
                                />
                                <div className="max-h-64 overflow-y-auto">
                                    {filingOfferUnsorted && (
                                        <FilingRow
                                            selected={filingTarget?.kind === "unsorted"}
                                            onClick={() => setFilingTarget({ kind: "unsorted" })}
                                        >
                                            <span className="italic">Unsorted</span>
                                        </FilingRow>
                                    )}
                                    {filingFolders.map((n) => (
                                        <FilingRow
                                            key={n.relativePath}
                                            selected={filingTarget?.kind === "folder" && filingTarget.path === n.relativePath}
                                            onClick={() => setFilingTarget({ kind: "folder", path: n.relativePath })}
                                        >
                                            <FolderPicture
                                                relativePath={n.relativePath}
                                                folderMetaVersion={folderMetaVersion}
                                                small
                                            />
                                            <span className="truncate">{n.name}</span>
                                        </FilingRow>
                                    ))}
                                    {filingOfferCreate && (
                                        <FilingRow
                                            selected={filingTarget?.kind === "new"}
                                            onClick={() => setFilingTarget({ kind: "new", name: filingQ })}
                                        >
                                            <span className="text-sm leading-none">+</span> Create folder "
                                            <span className="text-neutral-200">{filingQ}</span>"
                                        </FilingRow>
                                    )}
                                    {!filingOfferUnsorted && filingFolders.length === 0 && !filingOfferCreate && (
                                        <p className="px-2 py-1.5 text-xs text-neutral-600">No folders match</p>
                                    )}
                                </div>
                                {filingError && <p className="px-1 text-[11px] text-red-400">{filingError}</p>}
                                <label
                                    className="flex cursor-pointer items-center gap-1.5 px-1 text-xs text-neutral-300"
                                    title="The new files wait unread (no Model, no measuring) until a cull decides which stay"
                                >
                                    <input
                                        type="checkbox"
                                        checked={filingHold}
                                        onChange={(e) => setFilingHold(e.target.checked)}
                                        className="accent-neutral-300"
                                    />
                                    Cull first
                                </label>
                                <div className="flex items-center gap-2">
                                    <button
                                        onClick={endFiling}
                                        title="Leave the files where they were (Esc)"
                                        className="rounded px-2.5 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 transition-colors"
                                    >
                                        Undo
                                    </button>
                                    <button
                                        onClick={confirmFiling}
                                        disabled={!filingTarget || filingBusy}
                                        title="Enter"
                                        className="ml-auto truncate rounded bg-neutral-200 px-2.5 py-1 text-xs font-medium text-neutral-900 hover:bg-white transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                                    >
                                        {filingBusy
                                            ? "Moving…"
                                            : filingTarget
                                              ? `Confirm: ${filingTargetLabel(filingTarget)}`
                                              : "Pick a folder"}
                                    </button>
                                </div>
                            </div>
                        </>
                    )}
                    <div className={`px-2 my-2 flex items-center gap-1.5 ${filing ? "hidden" : ""}`}>
                        {creatingFolder ? (
                            <>
                            <input
                                ref={newFolderInputRef}
                                type="text"
                                autoFocus
                                value={newFolderName}
                                onChange={(e) => {
                                    setNewFolderName(e.target.value);
                                    setCreateFolderError(null);
                                }}
                                onKeyDown={(e) => {
                                    e.stopPropagation();
                                    if (e.key === "Enter") submitCreateFolder();
                                    if (e.key === "Escape") cancelCreateFolder();
                                }}
                                onBlur={cancelCreateFolder}
                                placeholder="New folder name…"
                                className="flex-1 min-w-0 rounded-md bg-neutral-800 px-2 py-1 text-xs text-neutral-300 placeholder-neutral-600 outline-none ring-1 ring-neutral-600 transition-colors"
                            />
                            <button
                                // mousedown, before the box loses focus.
                                onMouseDown={(e) => {
                                    e.preventDefault();
                                    cancelCreateFolder();
                                }}
                                title="Cancel (Esc)"
                                className="flex-shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 transition-colors"
                            >
                                Cancel
                            </button>
                            </>
                        ) : (
                            <>
                                <input
                                    type="text"
                                    // Drop files here to file them into a folder.
                                    {...searchDrop.dropHandlers}
                                    title="Search folders, or drop files here to add them to one"
                                    value={search}
                                    onChange={(e) => {
                                        setSearch(e.target.value);
                                        setCreateFolderError(null);
                                    }}
                                    placeholder={
                                        searchDrop.isDropTarget
                                            ? "Drop to add to a folder…"
                                            : `Search ${folders.length} folders…`
                                    }
                                    className={`flex-1 min-w-0 rounded-md bg-neutral-800 px-2 py-1 text-xs text-neutral-300 placeholder-neutral-600 outline-none focus:ring-1 focus:ring-neutral-600 transition-colors ${
                                        searchDrop.isDropTarget ? "ring-2 ring-neutral-300" : ""
                                    }`}
                                />
                                {search && (
                                    <button
                                        onClick={() => setSearch("")}
                                        className="flex-shrink-0 flex items-center justify-center w-4 h-4 rounded-full bg-neutral-600 text-neutral-300 hover:bg-neutral-500 transition-colors text-xs leading-none"
                                    >
                                        ✕
                                    </button>
                                )}
                                {dateFields.length > 0 && (
                                    <div className="relative flex-shrink-0">
                                        <button
                                            onMouseDown={(e) => {
                                                e.preventDefault();
                                                e.stopPropagation();
                                            }}
                                            onClick={() => setSortMenu(!sortMenu)}
                                            title={sortField ? `Sorted by ${sortField.name}` : "Sort the collections by a date field"}
                                            className={`flex h-6 items-center justify-center rounded-md px-1 text-xs transition-colors hover:bg-neutral-800 hover:text-neutral-200 ${
                                                sortField ? "text-neutral-200" : "text-neutral-500"
                                            }`}
                                        >
                                            ⇅
                                        </button>
                                        {sortMenu && (
                                            <div
                                                className="absolute left-0 top-full z-40 mt-1 w-56 rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                                                onMouseDown={(e) => e.stopPropagation()}
                                            >
                                                {[null, ...dateFields.flatMap((f) => [{ field: f.id, dir: 1 as const }, { field: f.id, dir: -1 as const }])].map(
                                                    (opt) => {
                                                        const f = opt && dateFields.find((d) => d.id === opt.field);
                                                        const on =
                                                            opt === null
                                                                ? !sortField
                                                                : !!sortField && listSort?.field === opt.field && listSort.dir === opt.dir;
                                                        return (
                                                            <button
                                                                key={opt ? `${opt.field}:${opt.dir}` : "name"}
                                                                onClick={() => {
                                                                    setListSort(opt);
                                                                    setSortMenu(false);
                                                                }}
                                                                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                                                            >
                                                                <span className="w-3 text-neutral-400">{on ? "✓" : ""}</span>
                                                                {f ? (
                                                                    <span className="truncate">
                                                                        {f.name}{" "}
                                                                        <span className="text-neutral-500">
                                                                            {opt!.dir === 1 ? "oldest first" : "newest first"}
                                                                        </span>
                                                                    </span>
                                                                ) : (
                                                                    "Name"
                                                                )}
                                                            </button>
                                                        );
                                                    },
                                                )}
                                            </div>
                                        )}
                                    </div>
                                )}
                                <button
                                    // Keep focus off the button, so the name
                                    // box gets it.
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => setCreatingFolder(true)}
                                    title="New folder"
                                    className="flex-shrink-0 flex items-center justify-center w-6 h-6 rounded-md text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200 transition-colors text-base leading-none"
                                >
                                    +
                                </button>
                            </>
                        )}
                    </div>
                    {createFolderError && (
                        <p className="px-3 -mt-1 mb-2 text-[11px] text-red-400">
                            {createFolderError}
                        </p>
                    )}

                    {!isSearching && (
                        <FileDropRow onDropFiles={(paths) => handleDropOnFolder("", paths)}>
                            <button
                                onClick={() => openInBrowse(null)}
                                title="Look at every file in the library, in Browse"
                                className={`flex-1 truncate rounded-md py-1.5 pr-2 text-left text-sm transition-colors ${selectionEdge(false)} ${
                                    lookingAt && activeFolder === null && !showUnsorted
                                        ? "text-white font-medium"
                                        : "text-neutral-400 hover:text-white"
                                }`}
                            >
                                All files
                            </button>
                        </FileDropRow>
                    )}

                    {!isSearching && unsortedShown && (
                        <UnsortedItem
                            active={lookingAt && showUnsorted}
                            count={unsortedCount}
                            selected={unsortedChecked && !allSelected}
                            onToggle={() => toggleInSelection(UNSORTED)}
                            onSelect={() => openInBrowse(null, true)}
                            onDropFiles={(paths) => handleDropOnFolder("", paths)}
                        />
                    )}

                    {!isSearching && (
                        <ExportsItem active={view === "exports"} onSelect={() => setView("exports")} />
                    )}

                    <div ref={listRef} className="overflow-y-auto flex-1 min-h-0">
                        {visibleFolders.length > 0 ? (
                            visibleFolders.map((node) => (
                                <FolderItem
                                    key={node.relativePath}
                                    node={node}
                                    isActive={lookingAt && !showUnsorted && activeFolder === node.relativePath}
                                    isSelected={!allSelected && checkedFolders.has(node.relativePath)}
                                    inSelection={checkedFolders.has(node.relativePath)}
                                    onOpen={() => openInBrowse(node.relativePath)}
                                    onToggle={() => toggleInSelection(node.relativePath)}
                                    folderMetaVersion={folderMetaVersion}
                                    onDropFiles={(paths) =>
                                        handleDropOnFolder(node.relativePath, paths)
                                    }
                                />
                            ))
                        ) : (
                            !offerCreate && (
                                <p className="px-5 py-2 text-xs text-neutral-600">
                                    {folders.length === 0 ? "No folders yet" : "No folders match"}
                                </p>
                            )
                        )}
                        {offerCreate && (
                            <button
                                onClick={async () => {
                                    if (await createFolderNamed(searchName)) setSearch("");
                                }}
                                title={`Create a folder named "${searchName}"`}
                                className="flex w-full items-center gap-2 px-5 py-1.5 text-left text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 transition-colors"
                            >
                                <span className="text-sm leading-none">+</span>
                                <span className="truncate">
                                    Create folder "<span className="text-neutral-200">{searchName}</span>"
                                </span>
                            </button>
                        )}
                    </div>
                </div>
            )}

            


            <div className="relative shrink-0">
            {/* The status: a row of its own just above the buttons, shown
                only while something is happening. The collections list
                gives up the room. */}
            <StatusRow status={status} resetStatus={resetStatus} openModel={() => {
                setView("settings");
                openSettingsTab("model");
            }} />
            <div
                className={`grid gap-1 p-3 bg-neutral-950/40 rounded-2xl ${iconRows === 2 ? "grid-cols-4" : "grid-cols-8"}`}
            >
                <NavItem
                    title={"Browse"}
                    icon={<FolderIcon className="w-5"/>}
                    active={view === "browse"}
                    onClick={() => setView("browse")}
                />
                <NavItem
                    title={"Compare and Rate"}
                    icon={<CompareIcon className="w-5"/>}
                    active={view === "compare"}
                    onClick={() => setView("compare")}
                />
                <NavItem
                    title={"Sweep (files stream past; click one to queue it for Compare)"}
                    icon={<SweepIcon className="w-5" />}
                    active={view === "sweep"}
                    onClick={() => setView("sweep")}
                />
                <NavItem
                    title={"Pass (go through a set of files, one tag at a time)"}
                    icon={<PassIcon className="w-5" />}
                    active={view === "pass"}
                    onClick={() => {
                        setView("pass");
                        enterPass();
                    }}
                />
                <NavItem
                    title={"Manage (tags, coverage, collections)"}
                    icon={<TagIcon className="w-5"/>}
                    active={view === "tag-manager"}
                    onClick={() => setView("tag-manager")}
                />
                <NavItem
                    title={"Stats"}
                    icon={<StatsIcon className="w-5" />}
                    active={view === "stats"}
                    onClick={() => setView("stats")}
                />
                <NavItem
                    title={"Cull (duplicates, new files waiting, the lowest-ranked)"}
                    icon={<KnifeIcon className="w-5" />}
                    active={view === "cull"}
                    onClick={() => setView("cull")}
                />
                <NavItem
                    title={"Settings"}
                    icon={<span className="text-base leading-5">⚙</span>}
                    active={view === "settings"}
                    onClick={() => setView("settings")}
                />
            </div>
            </div>
            {moveDialog}
        </aside>
    );
}
