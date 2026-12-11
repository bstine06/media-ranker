import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useEdgeNear } from "@renderer/hooks/useEdgeNear";
import { INSPECT_EASE, INSPECT_MS, INSPECT_OUT_MS, LANDING_PAD_MS, pictureRect } from "@renderer/lib/inspect";
import { CropOverlay, useEditSession } from "./EditMode";
import { DbFile } from "@renderer/shared/types/types";
import { SlotResolver, useScrollSlots } from "@renderer/hooks/useScrollSlots";
import { TagPanel } from "./TagPanel";
import { heartFile } from "@renderer/lib/heart";
import { KEYS, isTyping } from "@renderer/lib/keys";
import { folderOf } from "@renderer/lib/fileView";
import { FolderIcon } from "./icons/FolderIcon";
import ThumbnailImage from "@renderer/shared/components/ThumbnailImage";
import { formatFileSize } from "@renderer/lib/media";
import { formatMeasurement, useFileMeasurements } from "@renderer/lib/measurers";
import { showInFolder } from "@renderer/lib/filesystem";
import { MediaSlide } from "./MediaSlide";
import { MediaSpot, playerSelector, useMediaScope, type TileShape } from "@renderer/media/MediaLayer";
import ConfirmDialog from "./ConfirmDialog";
import { PinIcon } from "./icons/PinIcon";
import { TrashIcon } from "./icons/TrashIcon";
import { useRotation } from "@renderer/hooks/useRotation";
import { useLibraryRank, useRankedTotal } from "@renderer/contexts/RankContext";
import { usePointerTarget, useTagPointerSurface } from "@renderer/contexts/TagPointerContext";
import { MediaFlash } from "./TagPointer";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useEdgeResize } from "@renderer/hooks/useEdgeResize";

/** Opened as an inspection: the media area is a spot of the media layer,
 *  so the very player of the view it came from flies here, and back on
 *  closing. */
export interface InspectProps {
    /** Set to close: the spot goes, so the player flies back (or, deleted,
     *  has already faded out). */
    closing: boolean;
    /** Done closing (the player has landed). */
    onClosed: () => void;
    /** It's showing: the view underneath can dim. */
    onShown?: () => void;
    /** Opened from a plain picture of the file (a Browse tile; no player
     *  for it was up): the player grows from there (see the media layer). */
    arriveFrom?: () => TileShape | null;
    /** That picture's thumbnail, the player's loading picture meanwhile. */
    posterUrl?: string;
    /** Closing: the file on screen's plain picture to shrink onto (Browse:
     *  its tile), or null to fade. Unset: back to the view it came from. */
    leaveTo?: (file: DbFile) => TileShape | null;
}

export default function ScrollView({
    initialFile,
    resolver,
    active,
    rootPath,
    folderProfileHash,
    onFolderClick,
    onFileClick,
    onClose,
    progress,
    onFileChange,
    onPin,
    jumpTo = null,
    inspect,
    moments,
    onSimilar,
    searchRefine,
    onUseAsPicture,
}: {
    /** Right-click the file's header: "Use as collection picture" (files
     *  in a collection). */
    onUseAsPicture?: (file: DbFile) => void;
    /** Find similar (with the Model): this file's lookalikes in the whole
     *  library. */
    /** Find similar: from the whole library (the selection, filter and
     *  words step aside), or with `keep` as they are (right-click). */
    onSimilar?: (file: DbFile, keep?: boolean) => void;
    /** Opened from search results (Browse): N marks the file "not this" for
     *  the words (or takes the mark off), asking first. */
    searchRefine?: {
        words: string;
        isNo: (fileId: number) => boolean;
        setNo: (file: DbFile, on: boolean) => void;
    };
    /** Search: where in each video the words match best (seconds); the
     *  video starts a moment before, with a mark there. */
    moments?: Record<number, number>;
    inspect?: InspectProps;
    initialFile: DbFile | null;
    resolver: SlotResolver;
    active: boolean;
    rootPath: string;
    folderProfileHash: string | null;
    /** A collection by name, or null for Unsorted (the file sits directly
     *  in the library folder). */
    onFolderClick: (folderName: string | null) => void;
    onFileClick: (file: DbFile) => void;
    onClose?: () => void;
    /** Place in the list. `sure`: in search results, how many at the top
     *  are likely matches (the rest are guesses). */
    progress?: { index: number; total: number; sure?: number };
    onFileChange?: (file: DbFile) => void;
    /** Pin the current file in Compare. */
    onPin?: (file: DbFile) => void;
    /** Slide this file in (each new `n` once), e.g. a file an undo just
     *  brought back. */
    jumpTo?: { file: DbFile; dir: "up" | "down"; n: number } | null;
}): JSX.Element {
    const momentOf = (f: DbFile): number | undefined =>
        f.media_type === "video" ? moments?.[f.id] : undefined;
    // Edit mode is on (mirrors the session below, which needs the file
    // these slots give).
    const [editOpen, setEditOpen] = useState(false);
    const {
        slotFiles,
        slotTransforms,
        slotTransitions,
        frontSlot,
        videoRef0,
        videoRef1,
        currentFile,
        cursor,
        navigate,
    } = useScrollSlots({ initialFile, resolver, active, locked: editOpen });

    const { rotateLeft } = useRotation(currentFile);

    // ── Edit mode ──
    // The file's edits as a draft (EditMode.tsx): the picture shows whole,
    // turned as the draft says, with the crop box over it; stepping to
    // other files, the tag pointer and K are off meanwhile.
    const edit = useEditSession(currentFile);
    const editing = !!edit.draft;
    useEffect(() => setEditOpen(editing), [editing]);
    const areaRef = useRef<HTMLDivElement>(null);
    const slotRefs = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
    // Where the picture is (inside the media area), followed every frame
    // while editing (a turn animates, the window resizes).
    const [pic, setPic] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
    const setNatural = edit.setNatural;
    useEffect(() => {
        if (!editing) {
            setPic(null);
            setNatural(null);
            return;
        }
        let raf = 0;
        let last = "";
        const frame = () => {
            const area = areaRef.current;
            const slot = slotRefs[frontSlot].current;
            const r = slot ? pictureRect(slot) : null;
            if (area && r) {
                const a = area.getBoundingClientRect();
                const next = { left: r.left - a.left, top: r.top - a.top, width: r.width, height: r.height };
                const key = [next.left, next.top, next.width, next.height].map((n) => n.toFixed(1)).join();
                if (key !== last) {
                    last = key;
                    setPic(next);
                }
                const v = slot?.querySelector<HTMLVideoElement>("video:not(.pointer-events-none)");
                const img = v ? null : slot?.querySelector<HTMLImageElement>("img:not([alt=''])");
                const nw = v ? v.videoWidth : img?.naturalWidth;
                const nh = v ? v.videoHeight : img?.naturalHeight;
                if (nw && nh) setNatural(nw / nh);
            }
            raf = requestAnimationFrame(frame);
        };
        frame();
        return () => cancelAnimationFrame(raf);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editing, frontSlot, setNatural]);
    // Keys while editing: Enter keeps, Esc throws away, R turns the draft.
    // Taken before the views' own keys (Esc would close the file view).
    const editRef = useRef(edit);
    editRef.current = edit;
    useEffect(() => {
        if (!editing || !active) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
            if (document.querySelector("[data-modal]")) return;
            const ed = editRef.current;
            if (e.code === "Escape") ed.cancel();
            else if (e.code === "Enter" || e.code === "NumpadEnter") void ed.done();
            else if (e.code === KEYS.rotate) {
                if (!e.repeat && ed.draft) ed.change({ rotation: (ed.draft.rotation + 1) % 4 });
            } else return;
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [editing, active]);

    // The tag pointer works over the file on screen.
    useTagPointerSurface(active && !editing);
    // As a spot, the player arrives under a mouse that may not move (G with
    // the mouse on the card): no mouse-enter, so whether it's over the
    // player is checked.
    const mediaScope = useMediaScope();
    const pointer = usePointerTarget(
        currentFile,
        active && !editing,
        inspect
            ? () => !!currentFile && !!document.querySelector(playerSelector(mediaScope, currentFile.id))?.matches(":hover")
            : undefined,
    );

    const libraryRank = useLibraryRank(currentFile?.id ?? -1);
    const rankedTotal = useRankedTotal();

    const videoRefs = [videoRef0, videoRef1];

    // The tag panel's width: drag its left edge; remembered (settings).
    const { tagPanelWidth, setTagPanelWidth } = useSettings();
    const panelResize = useEdgeResize({
        width: tagPanelWidth,
        save: setTagPanelWidth,
        min: 200,
        max: 600,
        edge: "left",
    });
    const sidebarWidth = panelResize.width;
    const [showConfirm, setShowConfirm] = useState(false);

    // ── Inspection ──
    // The player is the view underneath's, flown here by the media layer;
    // the buttons and panel come in alongside and go out on closing.
    const [chromeShown, setChromeShown] = useState(!inspect);
    const inspectRef = useRef(inspect);
    inspectRef.current = inspect;
    const asSpot = !!inspect;
    useLayoutEffect(() => {
        if (!inspectRef.current) return;
        setChromeShown(true);
        inspectRef.current.onShown?.();
    }, []);
    const closing = !!inspect?.closing;
    // The file it was opened on, until a step moves on (then flights in
    // are over: a stepped-to file just appears).
    const stepped = useRef(false);
    if (cursor !== 0) stepped.current = true;
    // (The file it was opened on, kept from the start: Browse passes the
    // file now on screen as initialFile, which changes the moment a step
    // begins.)
    const openedId = useRef(initialFile?.id);
    const opened = (f: DbFile) => !stepped.current && f.id === openedId.current;
    const currentFileRef = useRef(currentFile);
    currentFileRef.current = currentFile;
    // Grown from a tile: once, on opening.
    const grewFrom = useRef(false);
    const growFrom = useCallback((): TileShape | null => {
        if (grewFrom.current) return null;
        grewFrom.current = true;
        return inspectRef.current?.arriveFrom?.() ?? null;
    }, []);
    // Onto the file on screen's tile, only when closing (a step's spot going
    // isn't leaving). Undefined: not leaving that way.
    const leaveTo = useCallback((): TileShape | null | undefined => {
        const insp = inspectRef.current;
        if (!insp?.closing || !insp.leaveTo) return undefined;
        const f = currentFileRef.current;
        return f ? insp.leaveTo(f) : null;
    }, []);
    useEffect(() => {
        const insp = inspectRef.current;
        if (!insp?.closing) return;
        setChromeShown(false);
        // The spot goes (see the render), so the player flies back by
        // itself; done once it has landed.
        // Done once it's in its spot again (not when its flight's time is
        // up: it's still floating then, above Compare's pieces).
        const t = setTimeout(() => insp.onClosed(), INSPECT_OUT_MS + LANDING_PAD_MS + 20);
        return () => clearTimeout(t);
    }, [closing]);
    // In and out take different times (going back is quicker).
    const chromeMs = closing ? INSPECT_OUT_MS : INSPECT_MS;
    const chromeStyle: React.CSSProperties | undefined = inspect
        ? { opacity: chromeShown ? 1 : 0, transition: `opacity ${chromeMs}ms ease-out` }
        : undefined;
    // The tag panel (and its divider) slides in from the right edge and out
    // again, on the media's curve.
    const panelStyle: React.CSSProperties | undefined = inspect
        ? {
              transform: chromeShown ? "none" : `translateX(${sidebarWidth + 4}px)`,
              transition: `transform ${chromeMs}ms ${INSPECT_EASE}`,
          }
        : undefined;

    useEffect(() => {
        if (currentFile) onFileChange?.(currentFile);
    }, [currentFile]);

    useEffect(() => {
        if (jumpTo) navigate(jumpTo.dir, jumpTo.file);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [jumpTo?.n]);

    // A search result: N opens a box asking "not this?" (or, marked, "take
    // the mark off?"); N again does it, Esc cancels. Taken before the views'
    // own keys (Esc would close the file view).
    const [refine, setRefine] = useState(false);
    useEffect(() => setRefine(false), [currentFile?.id, searchRefine?.words]);
    const refineRef = useRef({ refine, searchRefine, currentFile });
    refineRef.current = { refine, searchRefine, currentFile };
    useEffect(() => {
        if (!active || !searchRefine || editing) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
            if (document.querySelector("[data-modal]")) return;
            const { refine: open, searchRefine: sr, currentFile: file } = refineRef.current;
            if (!sr || !file) return;
            if (e.code === KEYS.searchNo) {
                if (open) {
                    // Again: done (marked already: the mark comes off).
                    sr.setNo(file, !sr.isNo(file.id));
                    setRefine(false);
                } else setRefine(true);
            } else if (e.code === "Escape" && open) setRefine(false);
            else return;
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [active, searchRefine, editing]);

    // Search results: a note on crossing the line between likely matches
    // and guesses (stepping with Q / E).
    const zone = progress?.sure == null ? null : progress.index <= progress.sure ? "sure" : "guess";
    const lastZone = useRef<{ zone: string | null; sure?: number }>({ zone: null });
    const [zoneNote, setZoneNote] = useState<{ text: string; n: number } | null>(null);
    useEffect(() => {
        const last = lastZone.current;
        lastZone.current = { zone, sure: progress?.sure };
        if (!zone || !last.zone || last.zone === zone || last.sure !== progress?.sure) return;
        const n = progress!.sure!;
        setZoneNote((m) => ({
            text:
                zone === "guess"
                    ? `Weaker matches from here: past the ${n} likely match${n === 1 ? "" : "es"}`
                    : "Back in the likely matches",
            n: (m?.n ?? 0) + 1,
        }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [zone]);
    useEffect(() => {
        if (!zoneNote) return;
        const t = setTimeout(() => setZoneNote(null), 2500);
        return () => clearTimeout(t);
    }, [zoneNote]);

    // A Live Photo plays its clip once when it's opened (every time it comes
    // to the front), and again with L.
    const [liveAgain, setLiveAgain] = useState(0);
    const liveToken = (f: DbFile | null | undefined, front: boolean): string | null =>
        f?.live_ext && front && active ? `${f.id}:${liveAgain}` : null;

    // R: rotate the file on screen left. K: pin it in Compare. S: heart it
    // (a stamp on it). L: a Live Photo's clip again. C: to its folder (as
    // clicking it). (The rest of the keys: lib/keys.ts.)
    useEffect(() => {
        if (!active || !currentFile || editing) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
            if (e.code === KEYS.heart) {
                if (document.querySelector("[data-modal]")) return;
                e.preventDefault();
                heartFile(currentFile, document.querySelector(playerSelector(mediaScope, currentFile.id)) ?? document.body);
            } else if (e.code === KEYS.rotate) {
                e.preventDefault();
                rotateLeft();
            } else if (e.code === "KeyK" && onPin) {
                e.preventDefault();
                onPin(currentFile);
            } else if (e.code === KEYS.live && currentFile.live_ext) {
                e.preventDefault();
                setLiveAgain((n) => n + 1);
            } else if (e.code === KEYS.folder) {
                if (document.querySelector("[data-modal]")) return;
                e.preventDefault();
                onFolderClick(folderOf(currentFile.path));
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active, onPin, currentFile, rotateLeft, editing, mediaScope, onFolderClick]);

    const handleDelete = async () => {
        if (!currentFile) return;
        try {
            // Where to go next isn't decided here: every view that shows the
            // file reacts to it being removed (the same for a redo or a
            // delete in Finder).
            await window.api.deleteFile(currentFile.id);
            setShowConfirm(false);
        } catch (error) {
            console.error("Failed to delete file:", error);
            // Optionally: show error toast
        }
    };

    // The copy button shows a check for a moment after copying.
    const [copied, setCopied] = useState(false);
    // The ≈ button's right-click menu; any click elsewhere or Esc closes it.
    const [similarMenu, setSimilarMenu] = useState(false);
    // The file header's right-click menu (where it was clicked).
    const [fileMenu, setFileMenu] = useState<{ x: number; y: number } | null>(null);
    useEffect(() => {
        if (!fileMenu) return;
        const close = () => setFileMenu(null);
        window.addEventListener("mousedown", close);
        return () => window.removeEventListener("mousedown", close);
    }, [fileMenu]);
    useEffect(() => {
        if (!similarMenu) return;
        const close = () => setSimilarMenu(false);
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            e.stopImmediatePropagation();
            close();
        };
        window.addEventListener("mousedown", close);
        window.addEventListener("keydown", onKey, true);
        return () => {
            window.removeEventListener("mousedown", close);
            window.removeEventListener("keydown", onKey, true);
        };
    }, [similarMenu]);
    useEffect(() => {
        if (!copied) return;
        const t = setTimeout(() => setCopied(false), 1200);
        return () => clearTimeout(t);
    }, [copied]);
    useEffect(() => {
        setCopied(false);
    }, [currentFile?.id]);

    const handleCopyFileToClipboard = async () =>{
        if (!currentFile) return;
        try {
            await window.api.copyFileToClipboard(`${rootPath}/${currentFile.path}`);
            setCopied(true);
        } catch (error) {
            console.error("Failed to copy file:", error);
        }
    };

    // ── Stepping with the mouse ──
    // Buttons at the picture's left and right edges, shown when the mouse
    // comes near (the same steps as Q / E).
    const near = useEdgeNear(active && !editing && !closing, areaRef);
    const atFirst = !!progress && progress.index <= 1;
    const atLast = !!progress && progress.index >= progress.total;

    // Directly in the library folder: it belongs to Unsorted, not a folder.
    const unsorted = !!currentFile && !currentFile.path.includes("/");

    if (!currentFile)
        return (
            <div className="flex flex-1 items-center justify-center text-neutral-500">
                No files
            </div>
        );

    // The pieces that sit on the media (above the player, as a spot too).
    const backBar = onClose && (
        <div className="absolute top-3 left-0 right-0 z-20" style={chromeStyle}>
            <button
                onClick={onClose}
                className="pointer-events-auto absolute left-3 flex items-center gap-1.5 rounded-full bg-black/50 px-3 py-1.5 text-xs text-neutral-300 hover:bg-black/70 transition-colors"
            >
                ← Back
            </button>

            {progress && (
                <div
                    className="absolute gap-1.5 rounded-full mr-3 bg-black/50 px-3 py-1.5 text-xs text-neutral-300"
                    style={{ right: `${sidebarWidth}px` }}
                >
                    {progress.index} / {progress.total}
                    {zone && (
                        <span className={zone === "sure" ? "text-emerald-300" : "text-amber-300"}>
                            {zone === "sure" ? " · likely match" : " · guess"}
                        </span>
                    )}
                </div>
            )}
            {zoneNote && (
                <div
                    key={zoneNote.n}
                    className="pointer-events-none absolute left-1/2 top-12 -translate-x-1/2 rounded-full border border-neutral-700 bg-neutral-900/95 px-4 py-1 text-xs text-neutral-200 shadow-lg"
                >
                    {zoneNote.text}
                </div>
            )}
        </div>
    );
    const edgeButton = (dir: "up" | "down", shown: boolean) => (
        <button
            onClick={() => navigate(dir)}
            title={dir === "up" ? "Previous (Q)" : "Next (E)"}
            className="absolute top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-neutral-200 transition-opacity duration-200 hover:bg-black/70"
            style={{
                ...(dir === "up" ? { left: 12 } : { right: sidebarWidth + 4 + 12 }),
                opacity: shown ? 1 : 0,
                pointerEvents: shown ? "auto" : "none",
            }}
        >
            <svg
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
            >
                <path d={dir === "up" ? "M12.5 4.5L7 10l5.5 5.5" : "M7.5 4.5L13 10l-5.5 5.5"} />
            </svg>
        </button>
    );

    return (
        <div className="relative flex min-h-0 flex-1">
            {backBar}
            {edgeButton("up", near.left && !atFirst)}
            {edgeButton("down", near.right && !atLast)}
            <div
                className="relative flex min-h-0 flex-1 flex-col"
            >
                <div
                    ref={areaRef}
                    className={`relative min-h-0 flex-1 overflow-hidden ${editing ? "" : pointer.cursorClass}`}
                    {...(editing ? {} : pointer.handlers)}
                >
                    {editing && pic && <CropOverlay pic={pic} session={edit} />}
                    <MediaFlash flash={pointer.flash} />
                    {refine && searchRefine && currentFile && (() => {
                        const already = searchRefine.isNo(currentFile.id);
                        return (
                            <div className="pointer-events-none absolute inset-x-0 top-6 z-30 flex justify-center px-4">
                                <div className="max-w-md rounded-lg border border-red-800 bg-neutral-900/95 px-5 py-3 text-center shadow-xl">
                                    <p className="text-sm text-neutral-100">
                                        {already
                                            ? `Already marked "not this" for "${searchRefine.words}"`
                                            : `Not a result for "${searchRefine.words}"?`}
                                    </p>
                                    <p className="mt-1 text-xs text-neutral-400">
                                        {already
                                            ? "N again: take the mark off · Esc: cancel"
                                            : "N again: take it out of these results · Esc: cancel"}
                                    </p>
                                </div>
                            </div>
                        );
                    })()}
                    {([0, 1] as const).map((slot) => (
                        <div
                            key={slot}
                            ref={slotRefs[slot]}
                            className="absolute inset-0"
                            style={{
                                transform: slotTransforms[slot],
                                transition: slotTransitions[slot],
                                zIndex: slot === frontSlot ? 2 : 1,
                            }}
                        >
                            {slotFiles[slot] && asSpot ? (
                                // As an inspection every file shown is a
                                // spot (its one player). The opened one's is
                                // the very player of the view it came from
                                // (or grown from its tile), flown here by the
                                // media layer. Gone while closing, so it
                                // flies back (or onto its tile). (Its mouse
                                // handlers go on the player: it's rendered
                                // by the layer, so React events from it don't
                                // pass through this view.)
                                !closing && (
                                    <MediaSpot
                                        file={slotFiles[slot]!}
                                        className="absolute inset-0"
                                        arriveMs={opened(slotFiles[slot]!) ? INSPECT_MS : 0}
                                        arriveFrom={opened(slotFiles[slot]!) ? growFrom : undefined}
                                        // Only the file on screen lands on its tile.
                                        leaveTo={slot === frontSlot ? leaveTo : undefined}
                                        player={{
                                            disabled: !active || slot !== frontSlot,
                                            muted: slot !== frontSlot,
                                            focused: active && slot === frontSlot,
                                            seeThrough: true,
                                            startAt: momentOf(slotFiles[slot]!) != null
                                                ? Math.max(0, momentOf(slotFiles[slot]!)! - 1)
                                                : undefined,
                                            marker: momentOf(slotFiles[slot]!),
                                            livePlay: liveToken(slotFiles[slot], slot === frontSlot),
                                            // Edit mode: the draft's turn, whole.
                                            rotation:
                                                editing && slot === frontSlot
                                                    ? edit.draft!.rotation
                                                    : slotFiles[slot]!.rotation,
                                            crop: editing && slot === frontSlot ? null : undefined,
                                            posterUrl: opened(slotFiles[slot]!) ? inspect?.posterUrl : undefined,
                                            className: pointer.cursorClass,
                                            onMouseEnter: pointer.handlers.onMouseEnter,
                                            onMouseLeave: pointer.handlers.onMouseLeave,
                                            onContextMenu: pointer.handlers.onContextMenu,
                                        }}
                                    />
                                )
                            ) : slotFiles[slot] && (
                                <MediaSlide
                                    file={slotFiles[slot]!}
                                    rootPath={rootPath}
                                    ref={videoRefs[slot]}
                                    disabled={!active || slot !== frontSlot}
                                    rotation={
                                        editing && slot === frontSlot ? edit.draft!.rotation : slotFiles[slot]!.rotation
                                    }
                                    crop={editing && slot === frontSlot ? null : undefined}
                                    seeThrough={!!inspect}
                                    livePlay={liveToken(slotFiles[slot], slot === frontSlot)}
                                />
                            )}
                        </div>
                    ))}
                </div>

            </div>

            {/* Draggable divider */}
            <div
                className="pointer-events-auto relative w-1 bg-neutral-800 hover:bg-neutral-600 cursor-ew-resize group z-30"
                style={panelStyle}
                onMouseDown={panelResize.onMouseDown}
            >
                <div className="absolute inset-y-0 -left-1 -right-1" />
            </div>

            <div
                className="pointer-events-auto flex flex-col h-full overflow-hidden"
                style={{ width: `${sidebarWidth}px`, ...panelStyle }}
            >
                <div
                    className="flex flex-col gap-1 px-3 py-2 border-b border-neutral-800 text-sm"
                    onContextMenu={(e) => {
                        if (!onUseAsPicture || unsorted) return;
                        e.preventDefault();
                        setFileMenu({ x: e.clientX, y: e.clientY });
                    }}
                >
                    {fileMenu && onUseAsPicture && (
                        <div
                            className="fixed z-50 flex min-w-[12rem] flex-col rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                            style={{ left: Math.min(fileMenu.x, window.innerWidth - 200), top: fileMenu.y }}
                            onMouseDown={(e) => e.stopPropagation()}
                        >
                            <button
                                onClick={() => {
                                    setFileMenu(null);
                                    onUseAsPicture(currentFile);
                                }}
                                className="px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                            >
                                Use as collection picture
                            </button>
                        </div>
                    )}
                    <div
                        className="cursor-pointer flex items-center gap-2 px-3 py-2 border-b border-neutral-800"
                        title={onUseAsPicture && !unsorted ? "Right-click: use this file as the collection picture" : undefined}
                        onClick={() =>
                            onFolderClick(unsorted ? null : currentFile.path.split("/")[0])
                        }
                    >
                        {folderProfileHash ? (
                            <ThumbnailImage
                                contentHash={folderProfileHash}
                                className="w-6 h-6 rounded-full shrink-0"
                            />
                        ) : (
                            <div className="bg-neutral-700 rounded-full shrink-0">
                                <FolderIcon className="w-4 h-4 m-1 text-neutral-500" />
                            </div>
                        )}
                        <span className="text-neutral-400 text-sm truncate">
                            {unsorted ? "Unsorted" : currentFile.path.split("/")[0]}
                        </span>
                    </div>
                    {currentFile.path.split("/").length > 2 && (
                        // In a subfolder on disk (collections are flat here).
                        <span
                            className="truncate px-3 text-[11px] text-neutral-500"
                            title={currentFile.path}
                        >
                            in {currentFile.path.split("/").slice(0, -1).join("/")}
                        </span>
                    )}
                    <span
                        className="cursor-pointer text-neutral-200 font-medium break-all"
                        title={currentFile.filename}
                        style={{ overflowWrap: "break-word", hyphens: "none" }}
                        onClick={() => onFileClick(currentFile)}
                    >
                        {currentFile.filename ?? "—"}
                    </span>
                    <div className="flex items-center justify-between">
                        <div className="flex flex-col">
                            <span className="text-neutral-500 capitalize text-xs">
                                {`${
                                    currentFile.size != null
                                        ? formatFileSize(currentFile.size)
                                        : "—"
                                }`}
                            </span>
                            <span className="text-neutral-500 text-xs">
                                {`${Math.round(currentFile.elo_score)} pts`}
                            </span>
                            {libraryRank && (
                                <span
                                    className="text-neutral-400 text-xs tabular-nums"
                                    title="Place in the whole library"
                                >
                                    {libraryRank} of {rankedTotal}
                                </span>
                            )}
                            <FileMeasurements hash={currentFile.content_hash} />
                        </div>
                        <div className="relative flex items-center gap-0.5">
                        {onSimilar && similarMenu && (
                            <div
                                className="absolute right-0 top-full z-40 mt-1 flex w-56 flex-col rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                                onMouseDown={(e) => e.stopPropagation()}
                            >
                                <button
                                    onClick={() => {
                                        setSimilarMenu(false);
                                        onSimilar(currentFile);
                                    }}
                                    className="px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                                >
                                    Find similar in the whole library
                                </button>
                                <button
                                    onClick={() => {
                                        setSimilarMenu(false);
                                        onSimilar(currentFile, true);
                                    }}
                                    className="px-3 py-1.5 text-left text-neutral-200 hover:bg-neutral-800"
                                >
                                    Find similar, with current filters
                                </button>
                            </div>
                        )}
                        {onSimilar && (
                            <button
                                className="rounded p-1.5 text-neutral-400 transition-colors hover:bg-neutral-800 hover:text-neutral-100"
                                title="Find similar in the whole library (right-click: with current filters)"
                                onClick={() => onSimilar(currentFile)}
                                onContextMenu={(e) => {
                                    e.preventDefault();
                                    setSimilarMenu(true);
                                }}
                            >
                                {/* ≈ (overlapping tiles are Compare's). */}
                                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" className="h-4 w-4">
                                    <path d="M3.5 8c2-2.2 4.2-2.2 6.5 0s4.5 2.2 6.5 0" />
                                    <path d="M3.5 13c2-2.2 4.2-2.2 6.5 0s4.5 2.2 6.5 0" />
                                </svg>
                            </button>
                        )}
                        {onPin && (
                            <button
                                className="rounded p-1.5 text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors"
                                title="Pin in Compare (K)"
                                onClick={() => onPin(currentFile)}
                            >
                                <PinIcon className="h-4 w-4" />
                            </button>
                        )}
                        <button
                            className="rounded p-1.5 text-neutral-400 hover:text-neutral-100 hover:bg-neutral-800 transition-colors"
                            title={copied ? "Copied" : "Copy file to clipboard"}
                            onClick={() => handleCopyFileToClipboard()}
                        >
                            {copied ? (
                                <svg
                                    viewBox="0 0 20 20"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth={1.8}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    className="h-4 w-4 text-emerald-400"
                                >
                                    <path d="M4.5 10.5l3.5 3.5 7.5-8" />
                                </svg>
                            ) : (
                                <svg
                                    viewBox="0 0 20 20"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth={1.6}
                                    strokeLinejoin="round"
                                    className="h-4 w-4"
                                >
                                    <rect x="7" y="7" width="9.5" height="9.5" rx="1.5" />
                                    <path d="M13 7V4.75A1.25 1.25 0 0 0 11.75 3.5h-7A1.25 1.25 0 0 0 3.5 4.75v7A1.25 1.25 0 0 0 4.75 13H7" />
                                </svg>
                            )}
                        </button>
                        <button
                            onClick={() => setShowConfirm(true)}
                            title="Delete"
                            className="rounded p-1.5 text-neutral-400 hover:text-red-300 hover:bg-red-950 transition-colors"
                        >
                            <TrashIcon className="h-4 w-4" />
                        </button>
                        </div>
                    </div>
                </div>
                <TagPanel file={currentFile} session={edit} />
            </div>

            {showConfirm && (
                <div className="pointer-events-auto">
                <ConfirmDialog
                    title="Delete File"
                    message={`Delete "${currentFile.filename}"? ⌘Z brings it back until the app quits; then it goes to the Trash.`}
                    confirmText="Delete"
                    onConfirm={handleDelete}
                    onCancel={() => setShowConfirm(false)}
                />
                </div>
            )}
        </div>
    );
}

/** The file's numbers from the measurers (Loudness, BPM…), one per line;
 *  nothing until it has some. */
function FileMeasurements({ hash }: { hash: string }): JSX.Element | null {
    const list = useFileMeasurements(hash);
    if (list.length === 0) return null;
    return (
        <>
            {list.map((m) => (
                <span key={m.id} className="text-neutral-500 text-xs tabular-nums" title="From a measurer (Settings → Measurers)">
                    {m.name} <span className="text-neutral-400">{formatMeasurement(m.value)}</span>
                </span>
            ))}
        </>
    );
}
