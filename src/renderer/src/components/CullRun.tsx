import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DbFile, View } from "@renderer/shared/types/types";
import { KEYS, isTyping } from "@renderer/lib/keys";
import { heartFile } from "@renderer/lib/heart";
import { turnedAspect } from "@renderer/lib/turn";
import { INSPECT_MS, INSPECT_OUT_MS } from "@renderer/lib/inspect";
import { plural } from "@renderer/lib/pending";
import {
    atEnd,
    cullBack,
    cullCompare,
    cullDrop,
    cullGoing,
    cullKeepAll,
    cullNext,
    cullReplace,
    cullReviewToggle,
    cullSummary,
    cullToggleKeep,
    type CullMark,
    type CullRound,
} from "@renderer/lib/cull";
import { MediaScope, MediaSpot, type TileShape } from "@renderer/media/MediaLayer";
import { Liftable } from "@renderer/media/Liftable";
import { laneSlot, layoutRow, useAspects, useBoxSize, useRowGlide } from "./lane";
import { CollectionChip } from "./ScopeSummary";
import { TrashIcon } from "./icons/TrashIcon";
import { PeekFile, PeekThumb } from "./FolderPeek";
import ConfirmDialog from "./ConfirmDialog";

// A cull round, running (see lib/cull): the scope's lowest-ranked files,
// worst first, in a stepped lane like a tag pass's.
//
//   E  next (the file left behind will be deleted, unless kept)
//   Q  back       Space  keep / not      S  keep, and rank it in Compare
//   G  file view  R  rotate  F  focus  1–4  video
//
// The end card: the counts and Review & delete, which opens the files
// going (a click keeps one) and one Delete for all of them (one undo step).
//
// A folder's held files (cull first, `held`): the same, but S does nothing
// (held files aren't in Compare), Exit keeps the place (saved per folder),
// Finish early opens the review at any point, and finishing deletes the
// files marked and releases the rest (files not reached are kept).

/** Spots drawn on each side of the current one. */
const NEIGHBOURS = 4;
const STRIP_PX = 30;
/** Space on the end card waits this long after it comes up. */
const END_GUARD_MS = 500;

export default function CullRun({
    round,
    setRound,
    active,
    rootPath,
    setView,
    onCompare,
    onPeekFile,
    onInspect,
    onExit,
    liftFade,
    held,
}: {
    round: CullRound;
    setRound: React.Dispatch<React.SetStateAction<CullRound | null>>;
    active: boolean;
    rootPath: string;
    setView: (view: View) => void;
    onCompare: (file: DbFile) => void;
    /** A file opened over the review (and how to close it: Esc, G), or gone. */
    onPeekFile: (close: (() => void) | null) => void;
    onInspect: (file: DbFile) => void;
    /** Out to the lobby (the round is dropped: nothing deleted). For held
     *  files: out, the place kept. */
    onExit: () => void;
    liftFade: { opacity: number; ms: number } | null;
    /** A folder's held files: finishing deletes `deleteIds` and releases
     *  the rest. */
    held?: { folder: string; onFinish: (deleteIds: number[]) => Promise<void> };
}): JSX.Element {
    const update = useCallback(
        (f: (r: CullRound) => CullRound) => setRound((r) => (r ? f(r) : r)),
        [setRound],
    );

    // ── Size ──
    const boxRef = useRef<HTMLDivElement>(null);
    const box = useBoxSize(boxRef);
    const W = box.width;
    const laneH = Math.max(0, box.height - STRIP_PX);

    // ── Spots: files by index, the end card at files.length ──
    const n = round.files.length;
    const ended = atEnd(round);
    const spots: number[] = [];
    for (let i = Math.max(0, round.pos - NEIGHBOURS); i <= Math.min(n, round.pos + NEIGHBOURS); i++) spots.push(i);
    const keyOf = (i: number) => (i < n ? `file-${round.files[i].id}` : "end");

    const { aspectOf, onShape } = useAspects(spots.filter((i) => i < n).map((i) => round.files[i]));
    const slotOf = (i: number) => laneSlot(i < n ? aspectOf(round.files[i]) : 1, laneH, W);
    const placed = layoutRow(
        spots.filter((i) => i < round.pos).reverse(),
        round.pos,
        spots.filter((i) => i > round.pos),
        slotOf,
        W,
    );

    // A step: the row slides from where it was to rest (as in a tag pass).
    const rowRef = useRef<HTMLDivElement>(null);
    const currentKey = keyOf(round.pos);
    useRowGlide(rowRef, currentKey, new Map(placed.map((p) => [keyOf(p.item), { x: p.x, w: p.w }])), W);

    // ── Review & delete ──
    const [review, setReview] = useState<number[] | null>(null);
    const [confirmExit, setConfirmExit] = useState(false);
    const summary = cullSummary(round);
    // The files shown stay put while clicks keep or un-keep them.
    const roundRef = useRef(round);
    roundRef.current = round;
    const openReview = useCallback(() => setReview(cullGoing(roundRef.current).map((f) => f.id)), []);
    const [deleting, setDeleting] = useState(false);
    const deleteGoing = async () => {
        const ids = cullGoing(round).map((f) => f.id);
        if (deleting || (ids.length === 0 && !held)) return;
        setDeleting(true);
        try {
            if (held) {
                await held.onFinish(ids);
                return;
            }
            const failed = await window.api.deleteFiles(ids);
            if (failed.length > 0) console.error("Couldn't delete:", failed);
        } finally {
            setDeleting(false);
            setReview(null);
            if (!held) onExit();
        }
    };
    const exit = () => (summary.delete > 0 && !held ? setConfirmExit(true) : onExit());

    // Turned here or elsewhere: the fresh record.
    useEffect(() => window.api.onMediaUpdated(({ file }) => file && update((r) => cullReplace(r, file))), [update]);
    // Deleted or moved out elsewhere: out of the round.
    useEffect(
        () =>
            window.api.onMediaRemoved(({ relativePath }) =>
                update((r) => cullDrop(r, new Set(r.files.filter((f) => f.path === relativePath).map((f) => f.id)))),
            ),
        [update],
    );

    // ── Keys ──
    const current = round.files[round.pos] ?? null;
    const arrivedAt = useRef(0);
    useEffect(() => {
        arrivedAt.current = performance.now();
    }, [currentKey, active]);
    // A Live Photo plays its clip each time it becomes the current file,
    // and again with L.
    const [liveAgain, setLiveAgain] = useState(0);
    const state = useRef({ current, ended });
    state.current = { current, ended };
    const heldRef = useRef(held);
    heldRef.current = held;
    useEffect(() => {
        if (!active || review || confirmExit) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
            if (document.querySelector("[data-modal]")) return;
            const { current: file, ended } = state.current;
            switch (e.code) {
                case KEYS.next:
                    e.preventDefault();
                    if (!e.repeat) update(cullNext);
                    break;
                case KEYS.back:
                    e.preventDefault();
                    if (!e.repeat) update(cullBack);
                    break;
                case "Space":
                    e.preventDefault();
                    if (e.repeat) return;
                    if (ended) {
                        if (performance.now() - arrivedAt.current > END_GUARD_MS) openReview();
                    } else if (file) update((r) => cullToggleKeep(r, file.id));
                    break;
                case KEYS.heart:
                    e.preventDefault();
                    // Held files aren't in Compare.
                    if (e.repeat || !file || heldRef.current) return;
                    update((r) => cullCompare(r, file.id));
                    heartFile(file, boxRef.current);
                    break;
                case KEYS.rotate:
                    e.preventDefault();
                    if (!e.repeat && file) {
                        window.api.turnFile(file.id).catch((err: unknown) => console.error("Rotate failed:", err));
                    }
                    break;
                case "KeyG":
                    e.preventDefault();
                    if (!e.repeat && file) onInspect(file);
                    break;
                case KEYS.live:
                    if (!file?.live_ext) return;
                    e.preventDefault();
                    if (!e.repeat) setLiveAgain((n) => n + 1);
                    break;
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active, review, confirmExit, update, openReview, onInspect]);

    const curMediaRef = useRef<HTMLDivElement>(null);
    const done = Math.min(round.pos, n);
    return (
        <div className="flex flex-1 flex-col overflow-hidden bg-neutral-950">
            <div ref={boxRef} className="relative flex-1 overflow-hidden">
                <div ref={rowRef} className="absolute inset-x-0 top-0" style={{ height: laneH, willChange: "transform" }}>
                    <div className="absolute top-0 flex" style={{ left: placed[0]?.x ?? 0, height: laneH }}>
                        {placed.map(({ item: i, w, h, top }) => {
                            const isCurrent = i === round.pos;
                            const file = round.files[i];
                            return (
                                <div
                                    key={keyOf(i)}
                                    className="relative shrink-0 overflow-hidden bg-black"
                                    style={{ width: w, height: laneH }}
                                >
                                    {file ? (
                                        <div
                                            ref={isCurrent ? curMediaRef : undefined}
                                            className="absolute inset-x-0 overflow-hidden"
                                            style={{
                                                top,
                                                height: h,
                                                filter: isCurrent ? "none" : "brightness(0.85)",
                                                transition: "filter 200ms ease-out",
                                            }}
                                        >
                                            <MediaSpot
                                                file={file}
                                                className="absolute inset-0"
                                                arriveMs={liftFade && isCurrent ? INSPECT_OUT_MS : 0}
                                                player={{
                                                    disabled: !active,
                                                    muted: !(isCurrent && active),
                                                    focused: isCurrent && active,
                                                    clickToPauseEnabled: false,
                                                    keyboardEnabled: false,
                                                    rotation: file.rotation,
                                                    onAspect: (a) => onShape(file.id, a),
                                                    livePlay:
                                                        file.live_ext && isCurrent && active
                                                            ? `${file.id}:${liveAgain}`
                                                            : null,
                                                }}
                                            />
                                            <Over current={isCurrent} over={curMediaRef} fade={liftFade}>
                                                <TileMarks file={file} mark={round.marks[file.id]} />
                                            </Over>
                                        </div>
                                    ) : (
                                        <EndCard
                                            summary={summary}
                                            total={n}
                                            onReview={openReview}
                                            held={!!held}
                                        />
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>

                {review && (
                    <MediaScope name="cull-review">
                        <CullReview
                            files={round.files.filter((f) => review.includes(f.id))}
                            round={round}
                            rootPath={rootPath}
                            active={active}
                            setView={setView}
                            onCompare={onCompare}
                            onFileView={onPeekFile}
                            deleting={deleting}
                            onToggle={(id) => update((r) => cullReviewToggle(r, id))}
                            onDelete={() => void deleteGoing()}
                            onClose={() => setReview(null)}
                            held={held ? { total: n, onKeepAll: () => update(cullKeepAll) } : undefined}
                        />
                    </MediaScope>
                )}
                {confirmExit && (
                    <ConfirmDialog
                        title="Leave this cull?"
                        message={`${plural(summary.delete, "file")} marked to delete will stay. Nothing is deleted.`}
                        confirmText="Leave"
                        danger={false}
                        onConfirm={() => {
                            setConfirmExit(false);
                            onExit();
                        }}
                        onCancel={() => setConfirmExit(false)}
                    />
                )}

                <div
                    className="absolute inset-x-0 bottom-0 flex flex-col justify-end border-t border-neutral-800 bg-neutral-950"
                    style={{ height: STRIP_PX }}
                >
                    <div className="flex items-center gap-3 px-3 pb-1 text-[11px] text-neutral-500">
                        <button
                            className="shrink-0 cursor-pointer rounded px-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
                            title={held ? "Leave this cull for now (the place is kept)" : "Leave this cull (nothing is deleted)"}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={exit}
                        >
                            Exit
                        </button>
                        {held && !ended && (
                            <button
                                className="shrink-0 cursor-pointer rounded px-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
                                title="Review what's marked now; files not reached yet are kept"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={openReview}
                            >
                                Finish early
                            </button>
                        )}
                        <span className="text-neutral-300">
                            {held ? `Cull first · ${held.folder || "Unsorted"}` : "Cull"}
                        </span>
                        {!ended && (
                            <span className="tabular-nums text-neutral-300">
                                {round.pos + 1} / {n}
                            </span>
                        )}
                        <span className="tabular-nums">
                            {held
                                ? `${summary.delete} to delete · ${summary.keep + summary.compare} kept`
                                : `${summary.delete} to delete · ${summary.keep} kept · ${summary.compare} to Compare`}
                        </span>
                        <span className="ml-auto truncate">
                            {ended
                                ? held
                                    ? "Q back · Space review & finish"
                                    : "Q back · Space review & delete"
                                : `Q back · E next (deletes the one left, unless kept) · Space keep${held ? "" : " · S keep + Compare"} · G file view${current?.live_ext ? " · L live" : ""}`}
                        </span>
                    </div>
                    <div className="h-[3px] bg-neutral-800">
                        <div
                            className="h-full bg-neutral-400 transition-[width] duration-200"
                            style={{ width: `${n > 0 ? (done / n) * 100 : 100}%` }}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
}

/** The current tile's marks sit above a player flying past (file view). */
function Over({
    current,
    over,
    fade,
    children,
}: {
    current: boolean;
    over: React.RefObject<HTMLDivElement>;
    fade: { opacity: number; ms: number } | null;
    children: React.ReactNode;
}): JSX.Element {
    return current ? (
        <Liftable over={over} fade={fade}>
            {children}
        </Liftable>
    ) : (
        <>{children}</>
    );
}

/** The file's collection (top right), and, marked to delete, the red bars
 *  of a tag pass's no with a delete badge. */
function TileMarks({ file, mark }: { file: DbFile; mark: CullMark | undefined }): JSX.Element {
    const i = file.path.indexOf("/");
    const collection = i > 0 ? file.path.slice(0, i) : null;
    return (
        <>
            {collection && (
                <div className="pointer-events-none absolute right-2 top-2 z-[2]">
                    <CollectionChip path={collection} />
                </div>
            )}
            {mark === "delete" && (
                <>
                    <div className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-red-500" />
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-red-500" />
                    <span className="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-red-300">
                        <TrashIcon className="h-3 w-3" /> delete
                    </span>
                </>
            )}
            {mark === "compare" && (
                <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-neutral-200">
                    to Compare
                </span>
            )}
        </>
    );
}

function EndCard({
    summary,
    total,
    onReview,
    held,
}: {
    summary: { delete: number; keep: number; compare: number };
    total: number;
    onReview: () => void;
    /** A folder's held files: finishing also keeps the rest. */
    held: boolean;
}): JSX.Element {
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-neutral-900 p-6 text-center">
            <span className="text-2xl font-semibold text-neutral-100">Cull done</span>
            <span className="text-base tabular-nums text-neutral-300">
                {held
                    ? `${plural(total, "file")} · ${summary.delete} to delete · ${total - summary.delete} kept`
                    : `${plural(total, "file")} · ${summary.delete} to delete · ${summary.keep} kept · ${summary.compare} to Compare`}
            </span>
            {held ? (
                <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={onReview}
                    className="rounded bg-neutral-200 px-5 py-2 font-medium text-neutral-900 hover:bg-white"
                >
                    Review & finish
                </button>
            ) : summary.delete > 0 ? (
                <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={onReview}
                    className="rounded bg-neutral-200 px-5 py-2 font-medium text-neutral-900 hover:bg-white"
                >
                    Review & delete
                </button>
            ) : (
                <span className="text-sm text-neutral-500">Nothing to delete.</span>
            )}
        </div>
    );
}

/**
 * The files going, before they go: whole thumbnails with hover zoom, G for
 * the file view (Q / E through them). A click keeps one (its red frame goes;
 * again, and it's going again). Delete on the left: one undo step. Esc goes
 * back to the round.
 */
function CullReview({
    files,
    round,
    rootPath,
    active,
    setView,
    onCompare,
    onFileView,
    deleting,
    onToggle,
    onDelete,
    onClose,
    held,
}: {
    files: DbFile[];
    round: CullRound;
    rootPath: string;
    active: boolean;
    setView: (view: View) => void;
    onCompare: (file: DbFile) => void;
    onFileView: (close: (() => void) | null) => void;
    deleting: boolean;
    onToggle: (fileId: number) => void;
    onDelete: () => void;
    onClose: () => void;
    /** A folder's held files: finishing keeps the rest of the round (also
     *  files not reached); Keep all takes every delete mark off. */
    held?: { total: number; onKeepAll: () => void };
}): JSX.Element {
    const going = files.filter((f) => round.marks[f.id] === "delete").length;
    const actions = useRef({ onClose });
    actions.current = { onClose };

    // ── G: a file open over it, Q / E through the grid's files (as in a tag
    // pass's look at a collection) ──
    const [view, setOpened] = useState<{
        file: DbFile;
        arrive: TileShape | null;
        poster?: string;
        shown: boolean;
        closing: boolean;
    } | null>(null);
    const viewRef = useRef(view);
    viewRef.current = view;
    const filesRef = useRef(files);
    filesRef.current = files;
    const scrollRef = useRef<HTMLDivElement>(null);
    const tileOf = (file: DbFile): { shape: TileShape; poster: string } | null => {
        const box = scrollRef.current;
        const el = box?.querySelector<HTMLElement>(`[data-peek-id="${file.id}"]`);
        const img = el?.querySelector<HTMLImageElement>("img");
        if (!box || !el || !img?.naturalWidth || !img.naturalHeight) return null;
        const rect = el.getBoundingClientRect();
        const b = box.getBoundingClientRect();
        if (rect.width === 0 || rect.bottom <= b.top || rect.top >= b.bottom) return null;
        return { shape: { rect, aspect: turnedAspect(file, img.naturalWidth / img.naturalHeight) }, poster: img.src };
    };
    const openFile = (file: DbFile): void => {
        const t = tileOf(file);
        setOpened({ file, arrive: t?.shape ?? null, poster: t?.poster, shown: false, closing: false });
    };
    const openRef = useRef(openFile);
    openRef.current = openFile;
    const closeFile = useCallback(() => {
        if (!viewRef.current || viewRef.current.closing) return;
        requestAnimationFrame(() => requestAnimationFrame(() => setOpened((v) => v && { ...v, closing: true })));
    }, []);
    const viewOpen = view != null;
    useLayoutEffect(() => {
        if (!viewOpen) return;
        onFileView(closeFile);
        return () => onFileView(null);
    }, [viewOpen, closeFile, onFileView]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            // A file open: its keys.
            if (viewRef.current) return;
            if (e.code === "Escape") {
                e.preventDefault();
                e.stopImmediatePropagation();
                actions.current.onClose();
            } else if (e.code === "KeyG") {
                e.preventDefault();
                e.stopImmediatePropagation();
                const el = e.repeat ? null : scrollRef.current?.querySelector<HTMLElement>("[data-peek-id]:hover");
                const file = el && filesRef.current.find((f) => f.id === Number(el.dataset.peekId));
                if (file) openRef.current(file);
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, []);

    const dimmed = !!view?.shown && !view.closing;
    return (
        <>
        <div
            data-modal={view && !view.closing ? undefined : "cull-review"}
            className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 p-6"
            onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
            <div className="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-red-900 bg-neutral-900 shadow-2xl">
                <div className="flex items-center gap-2 px-4 py-3 text-sm text-neutral-200">
                    {held ? "Delete these files and keep the rest?" : "Delete these files?"}
                    <span className="ml-auto text-xs text-neutral-400">
                        {files.length > 0 ? "Click a file to keep it" : "Nothing is marked to delete"}
                    </span>
                </div>
                <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4" style={{ overflowAnchor: "none" }}>
                    <div className="flex flex-wrap items-start gap-1">
                        {files.map((f) => (
                            <div
                                key={f.id}
                                className="relative cursor-pointer"
                                onClick={() => onToggle(f.id)}
                                title={round.marks[f.id] === "delete" ? "Keep this one" : "Delete this one after all"}
                            >
                                <div className={round.marks[f.id] === "delete" ? "" : "opacity-30"}>
                                    <PeekThumb file={f} rootPath={rootPath} losing={false} previewOff={viewOpen} />
                                </div>
                                {round.marks[f.id] === "delete" ? (
                                    <>
                                        <div className="pointer-events-none absolute inset-0 border-4 border-red-500" />
                                        <span className="pointer-events-none absolute left-1.5 top-1.5 flex items-center gap-1 rounded-full bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-red-300">
                                            <TrashIcon className="h-2.5 w-2.5" /> delete
                                        </span>
                                    </>
                                ) : (
                                    <span className="pointer-events-none absolute left-1.5 top-1.5 rounded-full bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-neutral-200">
                                        kept
                                    </span>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
                <div className="flex items-center gap-3 px-4 py-3">
                    {held ? (
                        <button
                            onClick={onDelete}
                            disabled={deleting}
                            className={`rounded px-4 py-1.5 text-sm font-medium disabled:opacity-40 ${
                                going > 0
                                    ? "bg-red-600 text-white hover:bg-red-500"
                                    : "bg-neutral-200 text-neutral-900 hover:bg-white"
                            }`}
                        >
                            {deleting
                                ? "Finishing…"
                                : going > 0
                                  ? `Delete ${plural(going, "file")} · keep ${held.total - going}`
                                  : `Keep all ${held.total}`}
                        </button>
                    ) : (
                        <button
                            onClick={onDelete}
                            disabled={going === 0 || deleting}
                            className="rounded bg-red-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-40"
                        >
                            {deleting ? "Deleting…" : `Delete ${plural(going, "file")}`}
                        </button>
                    )}
                    {held && going > 0 && (
                        <button
                            onClick={held.onKeepAll}
                            disabled={deleting}
                            title="Take every delete mark off: all of them are kept"
                            className="text-sm text-neutral-400 hover:text-neutral-100"
                        >
                            Keep all
                        </button>
                    )}
                    <button onClick={onClose} className="text-sm text-neutral-400 hover:text-neutral-100">
                        Back
                    </button>
                    <span className="ml-auto text-[11px] text-neutral-500">
                        Esc back · G file view · ⌘Z undoes the delete
                    </span>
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
                    files={files}
                    first={view.file}
                    active={active}
                    rootPath={rootPath}
                    setView={setView}
                    onCompare={onCompare}
                    onClose={closeFile}
                    inspect={{
                        closing: view.closing,
                        onShown: () => setOpened((v) => (v && !v.shown ? { ...v, shown: true } : v)),
                        onClosed: () => setOpened(null),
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
