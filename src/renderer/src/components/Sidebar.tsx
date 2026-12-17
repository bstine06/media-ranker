import { useSubfolders } from "@renderer/contexts/SubfolderContext";
import { useEffect, useRef, useState } from "react";
import { useHistoryVersion } from "@renderer/hooks/useHistoryVersion";
import { createPortal } from "react-dom";
import type { DbFile, DbTag, FolderNode, TierSize, View } from "../shared/types/types";
import { fmtPercent, tierView, typedTier } from "@renderer/lib/tierSize";
import NavItem from "./NavItem";
import { useExports } from "@renderer/contexts/ExportsContext";
import { SweepIcon } from "./icons/SweepIcon";
import ConfirmDialog from "./ConfirmDialog";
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
import { ModelIcon } from "./icons/ModelIcon";
import { useModelStatus } from "@renderer/hooks/useModelStatus";
import { useModelSkills } from "@renderer/hooks/useModelSkills";
import { usePreparing } from "@renderer/hooks/usePreparing";
import { useTasteStatus } from "@renderer/hooks/useTasteStatus";
import { useGuardedMove } from "@renderer/hooks/useGuardedMove";
import { useEdgeResize } from "@renderer/hooks/useEdgeResize";
import { usePendingChange } from "@renderer/contexts/PendingChangeContext";
import { useLoudnessStatus } from "@renderer/lib/loudness";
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
        <div key={key} className="min-w-0 cursor-pointer" onClick={openModel} title={warn ? `${warn}\n(click to open Model)` : "Open Model"}>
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
                title={`${model.indexError ?? model.error ?? ""}\n(click to open Model)`}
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

function SettingsModal({
    onClose,
    onRescanLibrary,
    onChangeLibrary,
}: {
    onClose: () => void;
    onRescanLibrary: () => void;
    onChangeLibrary: () => void;
}): JSX.Element {
    const {
        hoverPreviewEnabled,
        toggleHoverPreview,
        volume,
        handleVolumeChange,
        tileSize,
        handleTileSizeChange,
        showTagCategoryNames,
        toggleShowTagCategoryNames,
        pauseWhenUnfocused,
        togglePauseWhenUnfocused,
        normalizeLoudness,
        toggleNormalizeLoudness,
        alwaysShowUnsorted,
        toggleAlwaysShowUnsorted,
        showHistory,
        toggleShowHistory,
        compareBothAudio,
        toggleCompareBothAudio,
        showLibraryRank,
        toggleShowLibraryRank,
        sweepVarispeed,
        toggleSweepVarispeed,
        sweepScrubHold,
        toggleSweepScrubHold,
        sweepAllLanes,
        toggleSweepAllLanes,
        passFfFactor,
        setPassFfFactor,
        compareTransition,
        toggleCompareTransition,
        compareTopSize,
        setCompareTopSize,
        compareBottomSize,
        setCompareBottomSize,
    } = useSettings();
    // What the top / bottom sizes are a share of.
    const [librarySize, setLibrarySize] = useState<number | null>(null);
    useEffect(() => {
        window.api.getLibrarySize().then(setLibrarySize).catch(() => {});
    }, []);
    // A confirm opened from inside handles its own Escape.
    const confirmOpen = useRef(false);

    // While open, keys belong to the modal: Escape closes it, and nothing
    // reaches Browse/Compare shortcuts behind it (picks, Z, arrows).
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            e.stopPropagation();
            if (e.key === "Escape" && !confirmOpen.current) onClose();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [onClose]);

    return createPortal(
        <div
            data-modal
            className="fixed inset-0 z-40 flex items-center justify-center bg-black/60"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div className="w-[46rem] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-4rem)] overflow-y-auto rounded-lg border border-neutral-700 bg-neutral-900 p-5 shadow-2xl">
                <div className="mb-3 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-neutral-200">Settings</h2>
                    <button
                        onClick={onClose}
                        title="Close (Esc)"
                        className="rounded px-2 py-0.5 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200 transition-colors"
                    >
                        ✕
                    </button>
                </div>

                {/* By where each setting applies; the rows that delete things
                    are on their own, last. */}
                <div className="grid grid-cols-1 gap-x-10 gap-y-5 md:grid-cols-2">
                    <div>
                        <SettingsGroup title="General">
                            <SliderInput
                                name="Volume"
                                min={0}
                                max={100}
                                value={volume}
                                onChange={handleVolumeChange}
                            />
                            <ToggleRow
                                label="Even out loudness between videos"
                                on={normalizeLoudness}
                                onToggle={toggleNormalizeLoudness}
                            />
                            {normalizeLoudness && <LoudnessProgress />}
                            <ToggleRow
                                label="Pause videos when the app isn't focused"
                                on={pauseWhenUnfocused}
                                onToggle={togglePauseWhenUnfocused}
                            />
                            <ToggleRow
                                label="Library ranks"
                                on={showLibraryRank}
                                onToggle={toggleShowLibraryRank}
                            />
                            <ToggleRow
                                label="Tag category names"
                                on={showTagCategoryNames}
                                onToggle={toggleShowTagCategoryNames}
                            />
                            <ToggleRow
                                label="Unsorted in the sidebar when empty"
                                on={alwaysShowUnsorted}
                                onToggle={toggleAlwaysShowUnsorted}
                            />
                            <ToggleRow
                                label="Undo history panel"
                                on={showHistory}
                                onToggle={toggleShowHistory}
                            />
                        </SettingsGroup>
                        <SettingsGroup title="Browse">
                            <ToggleRow
                                label="Hover preview"
                                on={hoverPreviewEnabled}
                                onToggle={toggleHoverPreview}
                            />
                            <SliderInput
                                name="Tile size"
                                min={100}
                                max={300}
                                value={tileSize}
                                onChange={handleTileSizeChange}
                            />
                        </SettingsGroup>
                    </div>
                    <div>
                        <SettingsGroup title="Compare">
                            <ToggleRow
                                label="Animate picks"
                                on={compareTransition > 0}
                                onToggle={toggleCompareTransition}
                            />
                            <ToggleRow
                                label="Both sides' audio"
                                on={compareBothAudio}
                                onToggle={toggleCompareBothAudio}
                            />
                            <TierSizeRow
                                label="Top"
                                size={compareTopSize}
                                librarySize={librarySize}
                                onChange={setCompareTopSize}
                            />
                            <TierSizeRow
                                label="Bottom"
                                size={compareBottomSize}
                                librarySize={librarySize}
                                onChange={setCompareBottomSize}
                            />
                        </SettingsGroup>
                        <SettingsGroup title="Sweep">
                            <ToggleRow
                                label="Extra lanes vary in speed"
                                on={sweepVarispeed}
                                onToggle={toggleSweepVarispeed}
                            />
                            <ToggleRow
                                label="Q / W / E move all lanes"
                                on={sweepAllLanes}
                                onToggle={toggleSweepAllLanes}
                            />
                            <ToggleRow
                                label="Scrubbing stops lanes until W, Q or E"
                                on={sweepScrubHold}
                                onToggle={toggleSweepScrubHold}
                            />
                        </SettingsGroup>
                        <SettingsGroup title="Pass">
                            <SliderInput
                                name="Hold 4 to fast-forward at"
                                min={2}
                                max={10}
                                value={passFfFactor}
                                unit="×"
                                onChange={setPassFfFactor}
                            />
                        </SettingsGroup>
                        <SettingsGroup title="Measurers">
                            <MeasurersRows />
                        </SettingsGroup>
                    </div>
                    <div className="border-t border-neutral-800 pt-4">
                        <SettingsGroup title="Library">
                            <ActionRow
                                label="Look for files added, moved or removed outside the app"
                                button="Rescan"
                                onClick={() => {
                                    onClose();
                                    onRescanLibrary();
                                }}
                            />
                            <ActionRow
                                label="Open a different library folder"
                                button="Change library…"
                                onClick={() => {
                                    onClose();
                                    onChangeLibrary();
                                }}
                            />
                        </SettingsGroup>
                    </div>
                    <div className="border-t border-neutral-800 pt-4">
                        <SettingsGroup title="Delete records">
                            <ResetScoresRow
                                onConfirmingChange={(c) => {
                                    confirmOpen.current = c;
                                }}
                            />
                            <MissingRecordsRow
                                onConfirmingChange={(c) => {
                                    confirmOpen.current = c;
                                }}
                            />
                        </SettingsGroup>
                    </div>
                </div>
            </div>
        </div>,
        document.body,
    );
}

/**
 * How big the top or bottom group is (Compare's Top / Bottom toggles): a %
 * of the library or a number of files. Either box can be typed in; the one
 * typed in last is kept as the library grows (white, with "Kept as …"), and
 * the other follows it (grey). Each is at most half the library.
 */
function TierSizeRow({
    label,
    size,
    librarySize,
    onChange,
}: {
    label: string;
    size: TierSize;
    librarySize: number | null;
    onChange: (size: TierSize) => void;
}): JSX.Element {
    const half = librarySize == null ? null : Math.floor(librarySize / 2);
    const { percent, files } = tierView(size, librarySize);
    // What's being typed, until the box loses focus (so "1." or "" can be on
    // the way to a number).
    const [draft, setDraft] = useState<{ unit: TierSize["unit"]; text: string } | null>(null);

    const type = (unit: TierSize["unit"], text: string) => {
        setDraft({ unit, text });
        const next = typedTier(unit, text, librarySize);
        if (next) onChange(next);
    };
    const box = (unit: TierSize["unit"], shown: string, suffix: string) => {
        const kept = size.unit === unit;
        return (
            <label className="flex items-center gap-1">
                <input
                    type="number"
                    inputMode="decimal"
                    min={unit === "percent" ? 0.1 : 1}
                    max={unit === "percent" ? 50 : (half ?? undefined)}
                    step={unit === "percent" ? 0.1 : 1}
                    value={draft?.unit === unit ? draft.text : shown}
                    onChange={(e) => type(unit, e.target.value)}
                    onBlur={() => setDraft(null)}
                    className={`w-16 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-right text-xs tabular-nums outline-none focus:border-neutral-500 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${
                        kept ? "text-neutral-100" : "text-neutral-500"
                    }`}
                />
                <span className={kept ? "text-neutral-300" : "text-neutral-500"}>{suffix}</span>
            </label>
        );
    };
    return (
        <div className="py-2">
            <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-neutral-400">{label}</p>
                <div className="flex items-center gap-2 text-[11px]">
                    {box("percent", percent == null ? "" : fmtPercent(percent), "%")}
                    {box("files", files == null ? "" : String(files), "files")}
                </div>
            </div>
            <p className="mt-1 text-right text-[10px] text-neutral-500">
                Kept as {size.unit === "percent" ? "%" : "file count"}
            </p>
        </div>
    );
}

function SettingsGroup({
    title,
    children,
}: {
    title: string;
    children: React.ReactNode;
}): JSX.Element {
    return (
        <section className="mt-4 first-of-type:mt-0">
            <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                {title}
            </h3>
            <div className="divide-y divide-neutral-800">{children}</div>
        </section>
    );
}

function ActionRow({
    label,
    button,
    onClick,
}: {
    label: string;
    button: string;
    onClick: () => void;
}): JSX.Element {
    return (
        <div className="flex items-center justify-between gap-3 py-2">
            <p className="text-xs text-neutral-400">{label}</p>
            <button
                onClick={onClick}
                className="shrink-0 rounded bg-neutral-800 px-2 py-0.5 text-[10px] font-medium text-neutral-300 transition-colors hover:bg-neutral-700 hover:text-white"
            >
                {button}
            </button>
        </div>
    );
}

/** Settings → Measurers: each measurer's switch, progress, error and
 *  "Measure again"; folders that couldn't be read; the folder itself. */
function MeasurersRows(): JSX.Element {
    const state = useMeasurers();
    const { measurersOn, setMeasurerOn } = useSettings();
    // (Built-ins have their own settings: Loudness under General.)
    const list = (state?.measurers ?? []).filter((m) => !m.builtin);
    // Installing: a measurer of that name there already asks first.
    const [install, setInstall] = useState<
        | { kind: "replace"; src: string; name: string }
        | { kind: "done"; name: string }
        | { kind: "problem"; text: string }
        | null
    >(null);
    const runInstall = async (src: string, replace: boolean) => {
        const r = await window.api.measurersInstall(src, replace);
        if (r.ok) setInstall({ kind: "done", name: r.name });
        else if ("exists" in r) setInstall({ kind: "replace", src, name: r.exists.name });
        else setInstall({ kind: "problem", text: r.problem });
    };
    const pickInstall = async () => {
        setInstall(null);
        const src = await window.api.measurersInstallPick();
        if (src) await runInstall(src, false);
    };
    return (
        <div className="flex flex-col">
            {state && list.length === 0 && (
                <p className="py-2 text-[11px] leading-relaxed text-neutral-500">
                    None yet. A measurer is a folder with a measurer.json (name, command, types) and a command
                    that prints a number for the file it's given. Filters can then search by it.
                </p>
            )}
            {list.map((m) => {
                const on = measurersOn.includes(m.id);
                return (
                    <div key={m.id} className="py-1.5">
                        <div className="flex items-center justify-between gap-3">
                            <p className="text-xs text-neutral-400">
                                {m.name} <span className="text-neutral-600">· {m.types.join(", ")}</span>
                            </p>
                            <div className="flex shrink-0 items-center gap-1.5">
                                {m.done > 0 && (
                                    <button
                                        onClick={() => void window.api.measurersMeasureAgain(m.id)}
                                        title="Forget every number it gave and measure all files again"
                                        className="rounded px-1.5 py-0.5 text-[10px] text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
                                    >
                                        Measure again
                                    </button>
                                )}
                                <button
                                    onClick={() => setMeasurerOn(m.id, !on)}
                                    className={`w-9 rounded py-0.5 text-center text-[10px] font-medium transition-colors ${
                                        on
                                            ? "bg-neutral-200 text-neutral-900 hover:bg-neutral-400"
                                            : "bg-neutral-800 text-neutral-400 hover:text-neutral-200"
                                    }`}
                                >
                                    {on ? "on" : "off"}
                                </button>
                            </div>
                        </div>
                        {m.error ? (
                            <p className="mt-0.5 break-words text-[11px] text-red-400">
                                Stopped: {m.error}. Fix it, then switch it off and on.
                            </p>
                        ) : (
                            on &&
                            m.done < m.total && (
                                <p className="mt-0.5 text-[11px] text-neutral-500">
                                    Measuring: {m.done.toLocaleString()} of {m.total.toLocaleString()} files
                                </p>
                            )
                        )}
                    </div>
                );
            })}
            {state?.problems.map((p) => (
                <p key={p.folder} className="py-1 text-[11px] text-amber-400/90">
                    {p.folder}: {p.problem}
                </p>
            ))}
            <ActionRow label="Add a measurer (a zip or folder)" button="Install…" onClick={() => void pickInstall()} />
            {install?.kind === "replace" && (
                <div className="-mt-1 flex items-center justify-between gap-3 pb-2">
                    <p className="text-[11px] text-amber-400/90">
                        {install.name} is installed already. Replace it? (Its numbers stay until Measure again.)
                    </p>
                    <div className="flex shrink-0 gap-1">
                        <button
                            onClick={() => void runInstall(install.src, true)}
                            className="rounded bg-neutral-200 px-2 py-0.5 text-[10px] font-medium text-neutral-900 hover:bg-neutral-400"
                        >
                            Replace
                        </button>
                        <button
                            onClick={() => setInstall(null)}
                            className="rounded px-2 py-0.5 text-[10px] text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}
            {install?.kind === "done" && (
                <p className="-mt-1 pb-2 text-[11px] text-neutral-400">Installed {install.name}: switch it on above.</p>
            )}
            {install?.kind === "problem" && (
                <p className="-mt-1 pb-2 text-[11px] text-red-400">Couldn't install: {install.text}</p>
            )}
            <ActionRow
                label="Measurers folder"
                button="Open"
                onClick={() => void window.api.measurersOpenFolder()}
            />
        </div>
    );
}

/** Under the loudness setting while videos are still being measured. */
function LoudnessProgress(): JSX.Element | null {
    const status = useLoudnessStatus();
    if (!status || status.done >= status.total) return null;
    return (
        <p className="-mt-1 pb-2 text-[11px] text-neutral-500">
            Measuring loudness: {status.done.toLocaleString()} of {status.total.toLocaleString()} videos
        </p>
    );
}

function ToggleRow({
    label,
    on,
    onToggle,
}: {
    label: string;
    on: boolean;
    onToggle: () => void;
}): JSX.Element {
    return (
        <div className="flex items-center justify-between gap-3 py-2">
            <p className="text-xs text-neutral-400">{label}</p>
            <button
                onClick={onToggle}
                className={`w-9 shrink-0 text-center text-[10px] rounded py-0.5 transition-colors font-medium ${
                    on
                        ? "bg-neutral-200 text-neutral-900 hover:bg-neutral-400"
                        : "bg-neutral-800 text-neutral-400 hover:text-neutral-200"
                }`}
            >
                {on ? "on" : "off"}
            </button>
        </div>
    );
}

/**
 * Deleted or moved-out files keep their record (rank, tags, history) so
 * they're restored if they come back. This forgets them for good.
 */
function MissingRecordsRow({
    onConfirmingChange,
}: {
    onConfirmingChange: (confirming: boolean) => void;
}): JSX.Element {
    const { setStatus } = useStatus();
    const [count, setCount] = useState<number | null>(null);
    const [confirming, setConfirming] = useState(false);

    useEffect(() => {
        onConfirmingChange(confirming);
    }, [confirming, onConfirmingChange]);

    const historyVersion = useHistoryVersion();
    useEffect(() => {
        window.api.countMissingFiles().then(setCount);
    }, [historyVersion]);

    const clear = async () => {
        setConfirming(false);
        const n = await window.api.deleteMissingFiles();
        setCount(0);
        setStatus(`Cleared ${n} missing file record${n === 1 ? "" : "s"}`);
    };

    const files = (n: number) => `${n} missing file${n === 1 ? "" : "s"}`;

    return (
        <div className="flex items-center justify-between py-2">
            <p
                className="text-xs text-neutral-400"
                title="Files deleted or moved out of the library keep their rank and tags, so they come back if the file is returned."
            >
                Missing file records
                {count !== null && (
                    <span className="ml-1 tabular-nums text-neutral-400">{count}</span>
                )}
            </p>
            <button
                onClick={() => setConfirming(true)}
                disabled={!count}
                className="text-[10px] rounded px-2 py-0.5 transition-colors font-medium bg-neutral-800 text-neutral-400 hover:bg-red-950 hover:text-red-300 disabled:opacity-40 disabled:hover:bg-neutral-800 disabled:hover:text-neutral-400"
            >
                clear
            </button>
            {confirming && count !== null && (
                <ConfirmDialog
                    title="Clear Missing File Records"
                    message={`Delete the records for ${files(count)}? Their ranks, tags and comparison history will be erased. If any of them are put back in the library, they'll come back as new, unranked files. Files still in the library keep their scores, and their picks against these files still count.`}
                    confirmText="Clear"
                    onConfirm={clear}
                    onCancel={() => setConfirming(false)}
                />
            )}
        </div>
    );
}

/** Every pick and score in the library back to nothing. */
function ResetScoresRow({
    onConfirmingChange,
}: {
    onConfirmingChange: (confirming: boolean) => void;
}): JSX.Element {
    const { setStatus, resetStatus } = useStatus();
    const [count, setCount] = useState<number | null>(null);
    const [confirming, setConfirming] = useState(false);

    useEffect(() => {
        onConfirmingChange(confirming);
    }, [confirming, onConfirmingChange]);

    const historyVersion = useHistoryVersion();
    useEffect(() => {
        window.api.countPicks().then(setCount).catch(() => {});
    }, [historyVersion]);

    const reset = async () => {
        setConfirming(false);
        const ok = await window.api.resetAllScores().catch(() => false);
        setCount(await window.api.countPicks().catch(() => null));
        setStatus(ok ? "All scores reset" : "Scores not reset: the backup couldn't be made");
        setTimeout(resetStatus, 4000);
    };

    return (
        <div className="flex items-center justify-between py-2">
            <p className="text-xs text-neutral-400">
                Picks made in Compare
                {count !== null && <span className="ml-1 tabular-nums">{count.toLocaleString()}</span>}
            </p>
            <button
                onClick={() => setConfirming(true)}
                disabled={!count}
                className="text-[10px] rounded px-2 py-0.5 transition-colors font-medium bg-neutral-800 text-neutral-400 hover:bg-red-950 hover:text-red-300 disabled:opacity-40 disabled:hover:bg-neutral-800 disabled:hover:text-neutral-400"
            >
                reset all scores
            </button>
            {confirming && count !== null && (
                <ConfirmDialog
                    title="Reset all scores?"
                    message={`Deletes every pick in this library (${count.toLocaleString()}) and puts every file back to never compared. Tags, noes and collections aren't touched. A backup of the database is saved in the library folder first. ⌘Z brings everything back until the app is closed.`}
                    confirmText="Reset all scores"
                    onConfirm={() => void reset()}
                    onCancel={() => setConfirming(false)}
                />
            )}
        </div>
    );
}

export function SliderInput({
    name, min, max, value, unit, onChange,
}: {
    name: string;
    min: number;
    max: number;
    value: number;
    unit?: string;
    onChange: (newValue: number) => void;
}): JSX.Element {
    const factor = 100 / (max - min);

    return (
        <div className="flex items-center justify-between py-2">
            <p className="text-xs text-neutral-400">{name}</p>
            <div className="flex items-center gap-2">
                <div
                    className="relative w-24 h-1 bg-neutral-700 rounded cursor-pointer"
                    onMouseDown={(e) => {
                        e.preventDefault();
                        const el = e.currentTarget;
                        const calc = (clientX: number) => {
                            const rect = el.getBoundingClientRect();
                            const val = Math.min(
                                max,
                                Math.max(
                                    min,
                                    Math.round(
                                        ((clientX - rect.left) / rect.width) * (max - min) + min
                                    ),
                                ),
                            );
                            onChange(val);
                        };
                        calc(e.clientX);
                        const onMove = (e: MouseEvent) => calc(e.clientX);
                        const onUp = () => {
                            document.removeEventListener("mousemove", onMove);
                            document.removeEventListener("mouseup", onUp);
                        };
                        document.addEventListener("mousemove", onMove);
                        document.addEventListener("mouseup", onUp);
                    }}
                >
                    <div
                        className="absolute inset-y-0 left-0 bg-neutral-300 rounded"
                        style={{ width: `${(value - min) * factor}%` }}
                    />
                </div>
                <span className="text-xs text-neutral-500 w-7 text-right tabular-nums">
                    {value}{unit ?? ""}
                </span>
            </div>
        </div>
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
    const [settingsOpen, setSettingsOpen] = useState(false);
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
            <StatusRow status={status} resetStatus={resetStatus} openModel={() => setView("model")} />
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
                    title={"Model"}
                    icon={<ModelIcon className="w-5" />}
                    active={view === "model"}
                    onClick={() => setView("model")}
                />
                <NavItem
                    title={"Settings"}
                    icon={<span className="text-base leading-5">⚙</span>}
                    active={settingsOpen}
                    onClick={() => setSettingsOpen(true)}
                />
            </div>
            </div>
            {settingsOpen && (
                <SettingsModal
                    onClose={() => setSettingsOpen(false)}
                    onRescanLibrary={onRescanLibrary}
                    onChangeLibrary={onChangeLibrary}
                />
            )}
            {moveDialog}
        </aside>
    );
}
