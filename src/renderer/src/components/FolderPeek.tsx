import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DbFile, DbTag, FolderNoPreview, FolderTagPreview, View } from "@renderer/shared/types/types";
import { toMediaUrl, toThumbnailUrl } from "@renderer/lib/media";
import { plural } from "@renderer/lib/pending";
import { TurnedImg, turnedAspect } from "@renderer/lib/turn";
import { INSPECT_MS, INSPECT_OUT_MS } from "@renderer/lib/inspect";
import { showInFolder } from "@renderer/lib/filesystem";
import { useFolders } from "@renderer/contexts/FolderContext";
import { usePlacement } from "@renderer/contexts/PlacementContext";
import type { SlotResolver } from "@renderer/hooks/useScrollSlots";
import type { TileShape } from "@renderer/media/MediaLayer";
import HoverPreview from "@renderer/browse/components/HoverPreview";
import { useHoverPreview } from "@renderer/browse/hooks/useHoverPreview";
import { usePreloadNext } from "@renderer/hooks/usePreloadNext";
import ScrollView, { type InspectProps } from "./ScrollView";
import { FolderRef, TagRef } from "./InlineRefs";

// A look at a collection before ruling a tag out of it (N) or giving it to
// all of it (Y), over a pass's lane. The same key again applies, B answers
// only the files there now (no rule), the other
// one switches to its own look, Esc goes back. Whole thumbnails, with hover zoom,
// and G opens the one under the mouse in the full file view. Its own media
// scope (see PassRun), so its players are never the lane's. The list keeps
// its order while a file is open and is brought up to date on closing.

export type PeekMode = "no" | "yes";
export type PeekPreview =
    | { mode: "no"; preview: FolderNoPreview }
    | { mode: "yes"; preview: FolderTagPreview };

/** What applying would do, and to which files. */
export type PeekFound = PeekPreview & {
    /** Files that would lose tags (no) or noes (yes), then the ones with no
     *  answer yet. */
    losing: DbFile[];
    unanswered: DbFile[];
};

export type PeekData = PeekFound & {
    folder: string;
    tag: DbTag;
    /** Opened with Shift (a pair's upper tag): the same key applies. */
    upper: boolean;
};

/** What the folder no (or tag) would do; an error if there's nothing to add
 *  (the folder already has it) or it can't be. */
export async function loadPeek(
    folder: string,
    tag: DbTag,
    mode: PeekMode,
): Promise<PeekFound | { error: string }> {
    const has = await (mode === "no" ? window.api.getFolderNoes(folder) : window.api.getFolderTags(folder));
    if (has.some((x) => x.id === tag.id)) {
        return {
            error: mode === "no" ? `«${folder}» already has a no for "${tag.name}"` : `«${folder}» already has "${tag.name}"`,
        };
    }
    let found: PeekPreview;
    if (mode === "no") {
        const preview = await window.api.previewFolderNo(folder, tag.name);
        if ("error" in preview) return { error: preview.error };
        found = { mode, preview };
    } else {
        const preview = await window.api.previewFolderTag(folder, tag.name);
        if ("error" in preview) return { error: preview.error };
        found = { mode, preview };
    }
    const loses = new Set((found.preview.affected ?? []).map((a) => a.fileId));
    const [losing, open] = await Promise.all([
        window.api.getFilesByIds([...loses]),
        window.api.unansweredInFolder(folder, tag.id),
    ]);
    return { ...found, losing, unanswered: open.filter((f) => !loses.has(f.id)) };
}

/** Keys left to a hover zoom's player (and Z, which turns hover zoom on/off). */
const ZOOM_KEYS = ["KeyQ", "KeyE", "ArrowLeft", "ArrowRight", "KeyP", "Digit4", "KeyZ"];

/** A row's height: every picture whole, in its own shape. */
const ROW_PX = 150;

/** Thumbnails added at a time, as the grid scrolls. */
const CHUNK = 150;

export default function FolderPeek({
    data,
    active,
    rootPath,
    setView,
    onCompare,
    onRefresh,
    onFileView,
    onApply,
    onBatch,
    onSwitch,
    onClose,
}: {
    data: PeekData;
    active: boolean;
    rootPath: string;
    setView: (view: View) => void;
    onCompare: (file: DbFile) => void;
    /** Bring `data` up to date; false: there's nothing to ask any more. */
    onRefresh: () => Promise<boolean>;
    /** A file opened over it (and how to close it), or it's gone (null). */
    onFileView: (close: (() => void) | null) => void;
    onApply: () => void;
    /** B: the answer on each file now, instead of a rule. */
    onBatch: () => void;
    /** The other key: show what that would do instead. */
    onSwitch: (mode: PeekMode) => void;
    onClose: () => void;
}): JSX.Element {
    const { folder, tag, upper, mode, preview, losing, unanswered } = data;
    const takesOff = data.mode === "no" ? data.preview.removed : data.preview.cleared;
    const keyName = (k: string) => (upper ? `⇧${k}` : k);
    const actions = useRef({ onApply, onBatch, onSwitch, onClose, onRefresh });
    actions.current = { onApply, onBatch, onSwitch, onClose, onRefresh };

    // ── G: a file open over it ──
    const [view, setOpened] = useState<{
        file: DbFile;
        files: DbFile[];
        arrive: TileShape | null;
        poster?: string;
        shown: boolean;
        closing: boolean;
    } | null>(null);
    const viewRef = useRef(view);
    viewRef.current = view;
    const filesRef = useRef<DbFile[]>([]);
    filesRef.current = [...losing, ...unanswered];
    const scrollRef = useRef<HTMLDivElement>(null);
    // A thumbnail as a plain picture of its file, if it's in sight.
    const tileOf = (file: DbFile): { shape: TileShape; poster: string } | null => {
        const box = scrollRef.current;
        const el = box?.querySelector<HTMLElement>(`[data-peek-id="${file.id}"]`);
        const img = el?.querySelector<HTMLImageElement>("img");
        if (!box || !el || !img?.naturalWidth || !img.naturalHeight) return null;
        const rect = el.getBoundingClientRect();
        const b = box.getBoundingClientRect();
        if (rect.width === 0 || rect.bottom <= b.top || rect.top >= b.bottom) return null;
        return {
            shape: { rect, aspect: turnedAspect(file, img.naturalWidth / img.naturalHeight) },
            poster: img.src,
        };
    };
    const openFile = (file: DbFile): void => {
        const t = tileOf(file);
        stillAsking.current = true;
        leaving.current = false;
        setOpened({
            file,
            files: filesRef.current,
            arrive: t?.shape ?? null,
            poster: t?.poster,
            shown: false,
            closing: false,
        });
    };
    // Closing: the list first, and once it's drawn, the flight back (so it
    // lands where the thumbnail now is, or fades if it's out of the list or
    // out of sight; the scroll stays put).
    const leaving = useRef(false);
    const stillAsking = useRef(true);
    const closeFile = useCallback(() => {
        if (!viewRef.current || leaving.current) return;
        leaving.current = true;
        void actions.current.onRefresh().then((ok) => {
            stillAsking.current = ok;
            requestAnimationFrame(() =>
                requestAnimationFrame(() => setOpened((v) => v && { ...v, closing: true })),
            );
        });
    }, []);
    const onFileClosed = (): void => {
        setOpened(null);
        if (!stillAsking.current) onClose();
    };
    const viewOpen = view != null;
    useLayoutEffect(() => {
        if (!viewOpen) return;
        onFileView(closeFile);
        return () => onFileView(null);
    }, [viewOpen, closeFile, onFileView]);
    const openRef = useRef(openFile);
    openRef.current = openFile;

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            // A file open: its keys (N and Y do nothing there).
            if (viewRef.current) return;
            if (ZOOM_KEYS.includes(e.code)) return;
            e.stopImmediatePropagation();
            if (e.code === "Escape") {
                e.preventDefault();
                actions.current.onClose();
            } else if (e.code === "KeyN" || e.code === "KeyY") {
                e.preventDefault();
                if (e.repeat || e.shiftKey !== upper) return;
                const pressed: PeekMode = e.code === "KeyN" ? "no" : "yes";
                if (pressed === mode) actions.current.onApply();
                else actions.current.onSwitch(pressed);
            } else if (e.code === "KeyB") {
                e.preventDefault();
                if (!e.repeat) actions.current.onBatch();
            } else if (e.code === "KeyG") {
                e.preventDefault();
                const el = e.repeat ? null : scrollRef.current?.querySelector<HTMLElement>("[data-peek-id]:hover");
                const file = el && filesRef.current.find((f) => f.id === Number(el.dataset.peekId));
                if (file) openRef.current(file);
            } else if (e.code === "Space" || e.code === "Tab") {
                e.preventDefault();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [upper, mode]);

    const files = filesRef.current;
    const [shown, setShown] = useState(CHUNK);
    const endRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = endRef.current;
        if (!el) return;
        const io = new IntersectionObserver(
            (entries) => entries[0].isIntersecting && setShown((n) => n + CHUNK),
            { rootMargin: "400px" },
        );
        io.observe(el);
        return () => io.disconnect();
        // Watched afresh after each chunk: one that doesn't fill the panel
        // leaves the end in view, and no change would be reported.
    }, [shown, files.length]);

    const dimmed = !!view?.shown && !view.closing;
    return (
        <>
        <div
            // ("peek": the hover zoom's own playback keys still work.)
            data-modal={view && !view.closing ? undefined : "peek"}
            className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 p-6"
            onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
            <div className="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-lg border bg-neutral-900 shadow-2xl"
                style={{ borderColor: mode === "no" ? "#7f1d1d" : "#166534" }}
            >
                <div className="flex flex-wrap items-center gap-1.5 px-4 py-3 text-sm text-neutral-200">
                    {mode === "no" ? (
                        <>
                            <TagRef name={tag.name} no /> in <FolderRef path={folder} />?
                        </>
                    ) : (
                        <>
                            Add <TagRef name={tag.name} /> to <FolderRef path={folder} />?
                        </>
                    )}
                    <span className="ml-auto text-xs tabular-nums text-neutral-400">
                        {plural(unanswered.length, "file")} with no answer
                    </span>
                </div>
                {(takesOff.length > 0 || preview.swap) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-3 text-xs text-red-200">
                        {preview.swap && (
                            <span className="flex items-center gap-1.5">
                                Replaces the folder's {mode === "no" ? "tag" : "no for"}{" "}
                                <TagRef name={tag.name} no={mode === "yes"} />
                            </span>
                        )}
                        {takesOff.map((r) => (
                            <span key={r.name} className="flex items-center gap-1.5">
                                {mode === "no" ? "Will remove" : "Will remove 'no' for"}{" "}
                                <TagRef name={r.name} no={mode === "yes"} /> from {plural(r.files, "file")}
                            </span>
                        ))}
                    </div>
                )}
                <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4" style={{ overflowAnchor: "none" }}>
                    <div className="flex flex-wrap items-start gap-1">
                        {files.slice(0, shown).map((f, i) => (
                            <PeekThumb
                                key={f.id}
                                file={f}
                                rootPath={rootPath}
                                losing={i < losing.length}
                                previewOff={viewOpen}
                            />
                        ))}
                    </div>
                    {shown < files.length && <div ref={endRef} className="h-4" />}
                </div>
                <div className="px-4 py-2 text-right text-[11px] text-neutral-500">
                    Esc back · G file view · {mode === "no"
                        ? `${keyName("Y")} switch to yes · B no on these files only · ${keyName("N")} no for the collection, later files too`
                        : `${keyName("N")} switch to no · B tag these files only · ${keyName("Y")} tag the collection, later files too`}
                </div>
            </div>
        </div>
        {view && (
            <div className="absolute inset-0 z-[31] flex flex-col">
                <div
                    className="absolute inset-0 bg-neutral-950"
                    style={{
                        opacity: dimmed ? 0.94 : 0,
                        transition: `opacity ${view.closing ? INSPECT_OUT_MS : INSPECT_MS}ms ease-out`,
                    }}
                />
                <PeekFile
                    files={view.files}
                    first={view.file}
                    active={active}
                    rootPath={rootPath}
                    setView={setView}
                    onCompare={onCompare}
                    onClose={closeFile}
                    inspect={{
                        closing: view.closing,
                        onShown: () => setOpened((v) => (v && !v.shown ? { ...v, shown: true } : v)),
                        onClosed: onFileClosed,
                        arriveFrom: () => viewRef.current?.arrive ?? null,
                        posterUrl: view.poster,
                        leaveTo: (f) => tileOf(f)?.shape ?? null,
                    }}
                />
            </div>
        )}
        </>
    );
}

function PeekThumb({
    file,
    rootPath,
    losing,
    previewOff,
}: {
    file: DbFile;
    rootPath: string;
    losing: boolean;
    previewOff: boolean;
}): JSX.Element {
    const [url, setUrl] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        window.api
            .getThumbnailPath(file.content_hash)
            .then((p) => live && p && setUrl(toThumbnailUrl(p)))
            .catch(() => {});
        return () => {
            live = false;
        };
    }, [file.content_hash]);
    // The picture's own shape, once its thumbnail is in.
    const [natural, setNatural] = useState(file.media_type === "video" ? 16 / 9 : 1);
    const aspect = turnedAspect(file, natural);
    const { elementRef, layout, preview, handleMouseEnter, handleMouseLeave, handleNaturalSize } = useHoverPreview(
        200,
        previewOff,
        file,
    );
    return (
        <>
            <div
                ref={elementRef as React.RefObject<HTMLDivElement>}
                data-peek-id={file.id}
                className="relative overflow-hidden bg-neutral-800"
                style={{ width: aspect * ROW_PX, maxWidth: "100%", aspectRatio: String(aspect) }}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
            >
                {url && (
                    <TurnedImg
                        rotation={file.rotation}
                        crop={file.crop}
                        src={url}
                        alt={file.filename}
                        className="h-full w-full object-cover"
                        draggable={false}
                        onLoad={(e) => {
                            const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
                            if (w && h) setNatural(w / h);
                        }}
                    />
                )}
                {losing && <div className="pointer-events-none absolute inset-0 border-2 border-red-500" />}
            </div>
            {preview && layout && !previewOff && (
                <HoverPreview
                    file={file}
                    fullUrl={toMediaUrl(rootPath, file.path, file.content_hash)}
                    x={layout.x}
                    y={layout.y}
                    width={layout.width}
                    height={layout.height}
                    onNaturalSize={handleNaturalSize}
                />
            )}
        </>
    );
}

/**
 * A file of the list in the full file view. 1 / 3 step through the list as
 * it was on opening, whatever is done to its files meanwhile (a deleted one
 * leaves it, and the next takes its place).
 */
function PeekFile({
    files,
    first,
    active,
    rootPath,
    setView,
    onCompare,
    onClose,
    inspect,
}: {
    files: DbFile[];
    first: DbFile;
    active: boolean;
    rootPath: string;
    setView: (view: View) => void;
    onCompare: (file: DbFile) => void;
    onClose: () => void;
    inspect: InspectProps;
}): JSX.Element {
    const { setActiveFolder, setShowUnsorted, folderMetaVersion } = useFolders();
    const { startSession } = usePlacement();
    const list = useRef(files);
    const at = useRef(Math.max(0, files.findIndex((f) => f.id === first.id)));
    const [progress, setProgress] = useState({ index: at.current + 1, total: files.length });
    usePreloadNext(list.current, progress.index - 1, rootPath);
    const [jumpTo, setJumpTo] = useState<{ file: DbFile; dir: "up" | "down"; n: number } | null>(null);
    const [path, setPath] = useState(first.path);
    const showAt = useCallback((i: number) => {
        at.current = i;
        setProgress({ index: i + 1, total: list.current.length });
        setPath(list.current[i].path);
    }, []);
    const resolver: SlotResolver = useCallback(
        async (dir) => {
            const next = at.current + (dir === "down" ? 1 : -1);
            const file = list.current[next];
            if (!file) return null;
            showAt(next);
            // The record as it is now (a turn, a rename).
            return (await window.api.getFilesByIds([file.id]))[0] ?? file;
        },
        [showAt],
    );

    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    useEffect(() => {
        const offRenamed = window.api.onMediaRenamed(({ oldRelativePath, relativePath }) => {
            list.current = list.current.map((f) =>
                f.path === oldRelativePath
                    ? { ...f, path: relativePath, filename: relativePath.split("/").pop() ?? relativePath }
                    : f,
            );
            setPath((p) => (p === oldRelativePath ? relativePath : p));
        });
        const offRemoved = window.api.onMediaRemoved(({ relativePath }) => {
            const i = list.current.findIndex((f) => f.path === relativePath);
            if (i < 0) return;
            const shown = i === at.current;
            list.current = list.current.filter((_, j) => j !== i);
            if (list.current.length === 0) return onCloseRef.current();
            const last = i >= list.current.length;
            showAt(i < at.current || (shown && last) ? at.current - 1 : at.current);
            if (shown) {
                const file = list.current[at.current];
                setJumpTo((j) => ({ file, dir: last ? "up" : "down", n: (j?.n ?? 0) + 1 }));
            }
        });
        return () => {
            offRenamed();
            offRemoved();
        };
    }, [showAt]);

    const folder = path.includes("/") ? path.split("/")[0] : null;
    const [profileHash, setProfileHash] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        setProfileHash(null);
        if (folder)
            window.api
                .getFolder(folder)
                .then((f) => live && setProfileHash(f?.profile_image_hash ?? null))
                .catch(() => {});
        return () => {
            live = false;
        };
    }, [folder, folderMetaVersion]);

    return (
        <ScrollView
            initialFile={first}
            resolver={resolver}
            active={active}
            rootPath={rootPath}
            folderProfileHash={profileHash}
            onFolderClick={(name) => {
                setActiveFolder(name);
                setShowUnsorted(name === null);
                setView("browse");
            }}
            onFileClick={(f) => showInFolder(rootPath, f.path)}
            onClose={onClose}
            onCrown={onCompare}
            onPlace={(f) => {
                startSession({ kind: "file", file: f, returnTo: "compare" });
                setView("compare");
            }}
            jumpTo={jumpTo}
            progress={progress}
            inspect={inspect}
        />
    );
}
