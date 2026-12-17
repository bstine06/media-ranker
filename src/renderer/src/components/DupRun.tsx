import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DbFile, DbTag, FileNo, View } from "@renderer/shared/types/types";
import { KEYS, isTyping } from "@renderer/lib/keys";
import { formatFileSize, toMediaUrl } from "@renderer/lib/media";
import { turnedAspect } from "@renderer/lib/turn";
import { INSPECT_MS, INSPECT_OUT_MS } from "@renderer/lib/inspect";
import { plural } from "@renderer/lib/pending";

const copies = (n: number): string => `${n} ${n === 1 ? "copy" : "copies"}`;
const noes = (n: number): string => `${n} ${n === 1 ? "no" : "noes"}`;
import {
    dupAtEnd,
    dupDrop,
    dupFinish,
    dupGoing,
    dupKeep,
    dupKeepBoth,
    dupPair,
    dupSummary,
    dupToggleSpared,
    type DupRound,
} from "@renderer/lib/dupRound";
import { MediaScope, MediaSpot, type TileShape } from "@renderer/media/MediaLayer";
import ThumbnailImage from "@renderer/shared/components/ThumbnailImage";
import { TrashIcon } from "./icons/TrashIcon";
import { PeekFile, PeekThumb } from "./FolderPeek";
import ConfirmDialog from "./ConfirmDialog";

// A duplicates round, running (see lib/dupRound): each group of near-copies
// two at a time, the copy kept staying on to meet the next.
//
//   Q / E  the lens to the left / right copy (or the mouse)
//   Space  keep the copy the lens is on: the other will go
//   W      keep both: not a copy (it stays, and isn't shown with these again)
//   G      file view    1–4  video
//
// Under each copy: its size in pixels and on disk, its date, and what it
// would get from the others if kept (their tags and noes move to it).
// Nothing is deleted until the end: Review & delete shows the copies going,
// each with the copy it leaves its answers to (a click keeps one), and one
// Delete for all (one undo step).

const STRIP_PX = 30;
/** Space on the end card waits this long after it comes up. */
const END_GUARD_MS = 500;

type Answers = { own: Set<number>; all: Set<number>; noes: Set<number> };

/** A file's own tags, all its tags and its own noes (not its folder's). */
function useAnswers(ids: number[]): Map<number, Answers> {
    const [map, setMap] = useState<Map<number, Answers>>(new Map());
    const key = ids.join(",");
    useEffect(() => {
        let live = true;
        const missing = ids.filter((id) => !map.has(id));
        if (missing.length === 0) return;
        void Promise.all(
            missing.map(async (id) => {
                const [tags, noes] = await Promise.all([
                    window.api.getTags(id) as Promise<(DbTag & { inherited?: number | boolean })[]>,
                    window.api.getFileNoes(id) as Promise<FileNo[]>,
                ]);
                const a: Answers = {
                    own: new Set(tags.filter((t) => !t.inherited).map((t) => t.id)),
                    all: new Set(tags.map((t) => t.id)),
                    noes: new Set(noes.filter((n) => n.hard || n.pass).map((n) => n.id)),
                };
                return [id, a] as const;
            }),
        ).then((got) => live && setMap((m) => new Map([...m, ...got])));
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    return map;
}

/** The file's size in pixels (as drawn: turned), once known. */
function usePixels(file: DbFile, rootPath: string): string | null {
    const [px, setPx] = useState<string | null>(null);
    useEffect(() => {
        setPx(null);
        let live = true;
        const url = toMediaUrl(rootPath, file.path);
        const done = (w: number, h: number) => {
            if (!live || !w || !h) return;
            const turned = file.rotation % 2 === 1;
            setPx(`${turned ? h : w} × ${turned ? w : h}`);
        };
        if (file.media_type === "video") {
            const v = document.createElement("video");
            v.preload = "metadata";
            v.onloadedmetadata = () => done(v.videoWidth, v.videoHeight);
            v.src = url;
            return () => {
                live = false;
                v.removeAttribute("src");
                v.load();
            };
        }
        const img = new Image();
        img.onload = () => done(img.naturalWidth, img.naturalHeight);
        img.src = url;
        return () => {
            live = false;
        };
    }, [file.id, file.path, file.rotation, file.media_type, rootPath]);
    return px;
}

export default function DupRun({
    round,
    setRound,
    active,
    rootPath,
    setView,
    onCompare,
    onPeekFile,
    onInspect,
    onExit,
}: {
    round: DupRound;
    setRound: React.Dispatch<React.SetStateAction<DupRound | null>>;
    active: boolean;
    rootPath: string;
    setView: (view: View) => void;
    onCompare: (file: DbFile) => void;
    /** A file opened over the review (and how to close it: Esc, G), or gone. */
    onPeekFile: (close: (() => void) | null) => void;
    onInspect: (file: DbFile) => void;
    /** Out to the lobby (the round is dropped: nothing deleted). */
    onExit: () => void;
}): JSX.Element {
    const update = useCallback((f: (r: DupRound) => DupRound) => setRound((r) => (r ? f(r) : r)), [setRound]);
    const pair = dupPair(round);
    const ended = dupAtEnd(round);
    const summary = dupSummary(round);
    const group = round.groups[round.pos];
    const [lens, setLens] = useState<0 | 1>(0);
    useEffect(() => setLens(0), [round.pos, group?.next]);

    // What each would get if kept: the other's answers, and (for the one
    // shown against the kept copy) those of the copies already going.
    const going = group ? group.going : [];
    const answers = useAnswers(pair ? [pair[0].id, pair[1].id, ...going] : []);
    const gains = (side: 0 | 1): { tags: number; noes: number } | null => {
        if (!pair) return null;
        const me = answers.get(pair[side].id);
        const others = [pair[1 - side].id, ...going].map((id) => answers.get(id));
        if (!me || others.some((o) => !o)) return null;
        const tags = new Set<number>();
        const noes = new Set<number>();
        for (const o of others as Answers[]) {
            o.own.forEach((t) => tags.add(t));
            o.noes.forEach((t) => noes.add(t));
        }
        // Yes beats no; what it has or already says no to isn't new.
        const newTags = [...tags].filter((t) => !me.all.has(t));
        const newNoes = [...noes].filter((t) => !tags.has(t) && !me.all.has(t) && !me.noes.has(t));
        return { tags: newTags.length, noes: newNoes.length };
    };

    // ── Review & delete ──
    const [review, setReview] = useState(false);
    const [confirmExit, setConfirmExit] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const finish = async () => {
        if (deleting) return;
        setDeleting(true);
        try {
            const { merges, apart } = dupFinish(round);
            const failed = await window.api.duplicatesFinish(merges, apart);
            if (failed.length > 0) console.error("Couldn't delete:", failed);
        } finally {
            setDeleting(false);
            setReview(false);
            onExit();
        }
    };
    const finishRef = useRef(finish);
    finishRef.current = finish;
    const decided = summary.going + summary.apart > 0;
    const exit = () => (decided ? setConfirmExit(true) : onExit());

    // Deleted or moved out elsewhere: out of its group.
    const roundRef = useRef(round);
    roundRef.current = round;
    useEffect(
        () =>
            window.api.onMediaRemoved(({ relativePath }) => {
                const gone = roundRef.current.groups.flatMap((g) => g.files).find((f) => f.path === relativePath);
                if (gone) update((r) => dupDrop(r, gone.id));
            }),
        [update],
    );

    // ── Keys ──
    const arrivedAt = useRef(0);
    useEffect(() => {
        arrivedAt.current = performance.now();
    }, [ended, active]);
    const state = useRef({ pair, lens, ended });
    state.current = { pair, lens, ended };
    useEffect(() => {
        if (!active || review || confirmExit) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
            if (document.querySelector("[data-modal]")) return;
            const { pair, lens, ended } = state.current;
            switch (e.code) {
                case KEYS.lensLeft:
                case KEYS.lensRight:
                    e.preventDefault();
                    if (!ended) setLens(e.code === KEYS.lensLeft ? 0 : 1);
                    break;
                case "Space":
                    e.preventDefault();
                    if (e.repeat) return;
                    if (ended) {
                        if (performance.now() - arrivedAt.current <= END_GUARD_MS) return;
                        const s = dupSummary(roundRef.current);
                        if (s.going > 0) setReview(true);
                        else if (s.apart > 0) void finishRef.current();
                    } else if (pair) update((r) => dupKeep(r, pair[lens].id));
                    break;
                case KEYS.middle:
                    e.preventDefault();
                    if (!e.repeat && pair) update(dupKeepBoth);
                    break;
                case "KeyG":
                    e.preventDefault();
                    if (!e.repeat && pair) onInspect(pair[lens]);
                    break;
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active, review, confirmExit, update, onInspect]);

    const groupNo = Math.min(round.pos + 1, summary.groups);
    return (
        <div className="flex flex-1 flex-col overflow-hidden bg-neutral-950">
            <div className="relative flex-1 overflow-hidden">
                <div className="absolute inset-x-0 top-0 flex" style={{ bottom: STRIP_PX }}>
                    {pair ? (
                        <>
                            {([0, 1] as const).map((side) => (
                                <Copy
                                    key={pair[side].id}
                                    file={pair[side]}
                                    rootPath={rootPath}
                                    active={active}
                                    lensed={lens === side}
                                    onHover={() => setLens(side)}
                                    onKeep={() => update((r) => dupKeep(r, pair[side].id))}
                                    gains={gains(side)}
                                    against={going.length > 0 && side === 1 ? "copies" : "copy"}
                                />
                            ))}
                            <button
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => update(dupKeepBoth)}
                                title="Not a copy: both stay (W)"
                                className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-neutral-800/90 px-4 py-1.5 text-sm text-neutral-200 hover:bg-neutral-700"
                            >
                                Keep both
                            </button>
                        </>
                    ) : (
                        <EndCard summary={summary} onReview={() => setReview(true)} onFinish={() => void finish()} />
                    )}
                </div>

                {review && (
                    <MediaScope name="dup-review">
                        <DupReview
                            round={round}
                            rootPath={rootPath}
                            active={active}
                            setView={setView}
                            onCompare={onCompare}
                            onFileView={onPeekFile}
                            deleting={deleting}
                            onToggle={(id) => update((r) => dupToggleSpared(r, id))}
                            onDelete={() => void finish()}
                            onClose={() => setReview(false)}
                        />
                    </MediaScope>
                )}
                {confirmExit && (
                    <ConfirmDialog
                        title="Leave the duplicates?"
                        message="What's marked here is forgotten. Nothing is deleted."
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
                            title="Leave (nothing is deleted)"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={exit}
                        >
                            Exit
                        </button>
                        <span className="text-neutral-300">Duplicates</span>
                        {!ended && (
                            <span className="tabular-nums text-neutral-300">
                                Group {groupNo} / {summary.groups}
                                {group && group.files.length > 2 && ` · copy ${group.next + 1} of ${group.files.length}`}
                            </span>
                        )}
                        <span className="tabular-nums">
                            {summary.going} to delete · {summary.apart} kept as not copies
                        </span>
                        <span className="ml-auto truncate">
                            {ended
                                ? summary.going > 0
                                    ? "Space review & delete"
                                    : summary.apart > 0
                                      ? "Space done"
                                      : ""
                                : "Q / E choose · Space keep it (the other goes) · W keep both · G file view"}
                        </span>
                    </div>
                    <div className="h-[3px] bg-neutral-800">
                        <div
                            className="h-full bg-neutral-400 transition-[width] duration-200"
                            style={{ width: `${summary.groups ? (Math.min(round.pos, summary.groups) / summary.groups) * 100 : 100}%` }}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
}

/** One copy: the file, the lens when it's chosen, and what decides it. */
function Copy({
    file,
    rootPath,
    active,
    lensed,
    onHover,
    onKeep,
    gains,
    against,
}: {
    file: DbFile;
    rootPath: string;
    active: boolean;
    lensed: boolean;
    onHover: () => void;
    onKeep: () => void;
    gains: { tags: number; noes: number } | null;
    against: "copy" | "copies";
}): JSX.Element {
    const px = usePixels(file, rootPath);
    const date = new Date(file.mtime).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
    const gained =
        gains && (gains.tags > 0 || gains.noes > 0)
            ? `+${[gains.tags > 0 ? plural(gains.tags, "tag") : null, gains.noes > 0 ? noes(gains.noes) : null]
                  .filter(Boolean)
                  .join(", ")} from the other ${against}`
            : gains
              ? "Nothing new from the other " + against
              : "";
    return (
        <div className="relative flex min-w-0 flex-1 flex-col" onMouseEnter={onHover}>
            <div className="relative min-h-0 flex-1 bg-black">
                <MediaSpot
                    file={file}
                    className="absolute inset-0"
                    player={{
                        disabled: !active,
                        muted: !(lensed && active),
                        focused: lensed && active,
                        clickToPauseEnabled: false,
                        keyboardEnabled: false,
                        rotation: file.rotation,
                    }}
                />
                {lensed && <div className="pointer-events-none absolute inset-0 z-20 border-2 border-white/90" />}
            </div>
            <div className="flex flex-col items-center gap-0.5 px-3 pb-14 pt-2 text-center">
                <span className="max-w-full truncate text-sm text-neutral-200" title={file.path}>
                    {file.filename}
                </span>
                <span className="text-xs tabular-nums text-neutral-400">
                    {[px, formatFileSize(file.size), date].filter(Boolean).join(" · ")}
                </span>
                <span className="text-xs text-neutral-500">{gained}</span>
                <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={onKeep}
                    className={`mt-1 rounded px-4 py-1 text-sm ${
                        lensed ? "bg-neutral-200 text-neutral-900 hover:bg-white" : "bg-neutral-800 text-neutral-200 hover:bg-neutral-700"
                    }`}
                >
                    Keep this
                </button>
            </div>
        </div>
    );
}

function EndCard({
    summary,
    onReview,
    onFinish,
}: {
    summary: { going: number; apart: number; groups: number };
    onReview: () => void;
    /** Nothing to delete, but copies kept as not copies: saved on Done. */
    onFinish: () => void;
}): JSX.Element {
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-neutral-900 p-6 text-center">
            <span className="text-2xl font-semibold text-neutral-100">Duplicates done</span>
            <span className="text-base tabular-nums text-neutral-300">
                {plural(summary.groups, "group")} · {summary.going} to delete · {summary.apart} kept as not copies
            </span>
            {summary.going > 0 ? (
                <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={onReview}
                    className="rounded bg-neutral-200 px-5 py-2 font-medium text-neutral-900 hover:bg-white"
                >
                    Review & delete
                </button>
            ) : summary.apart > 0 ? (
                <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={onFinish}
                    className="rounded bg-neutral-200 px-5 py-2 font-medium text-neutral-900 hover:bg-white"
                >
                    Done
                </button>
            ) : (
                <span className="text-sm text-neutral-500">Nothing to delete.</span>
            )}
        </div>
    );
}

/**
 * The copies going, before they go, each with the copy it leaves its tags,
 * noes and picks to (in its corner). A click keeps one (both copies stay);
 * again, and it goes again. G: the file view, Q / E through them. Delete on
 * the left: one undo step.
 */
function DupReview({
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
}: {
    round: DupRound;
    rootPath: string;
    active: boolean;
    setView: (view: View) => void;
    onCompare: (file: DbFile) => void;
    onFileView: (close: (() => void) | null) => void;
    deleting: boolean;
    onToggle: (fileId: number) => void;
    onDelete: () => void;
    onClose: () => void;
}): JSX.Element {
    const list = dupGoing(round);
    const going = list.filter((x) => !round.spared.includes(x.file.id)).length;
    const files = list.map((x) => x.file);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    // ── G: a file open over it, Q / E through the copies going (as in the
    // cull's review) ──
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
                closeRef.current();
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
            data-modal={view && !view.closing ? undefined : "dup-review"}
            className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 p-6"
            onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
            <div className="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-red-900 bg-neutral-900 shadow-2xl">
                <div className="flex items-center gap-2 px-4 py-3 text-sm text-neutral-200">
                    Delete these copies?
                    <span className="ml-auto text-xs text-neutral-400">
                        In the corner: the copy kept, which gets their tags, noes and picks · click a file to keep it
                    </span>
                </div>
                <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4" style={{ overflowAnchor: "none" }}>
                    <div className="flex flex-wrap items-start gap-1">
                        {list.map(({ file, keep }) => {
                            const spared = round.spared.includes(file.id);
                            return (
                                <div
                                    key={file.id}
                                    className="relative cursor-pointer"
                                    onClick={() => onToggle(file.id)}
                                    title={spared ? "Delete this copy after all" : "Keep this copy too"}
                                >
                                    <div className={spared ? "opacity-30" : ""}>
                                        <PeekThumb file={file} rootPath={rootPath} losing={false} previewOff={viewOpen} />
                                    </div>
                                    {!spared ? (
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
                                    {/* The copy it leaves its answers to. */}
                                    <div
                                        className="pointer-events-none absolute bottom-1.5 right-1.5 overflow-hidden rounded border-2 border-neutral-200 shadow-lg"
                                        title={`Kept: ${keep.filename}`}
                                    >
                                        <ThumbnailImage contentHash={keep.content_hash} className="h-12 w-12 object-cover" />
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
                <div className="flex items-center gap-3 px-4 py-3">
                    <button
                        onClick={onDelete}
                        disabled={going === 0 || deleting}
                        className="rounded bg-red-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-40"
                    >
                        {deleting ? "Deleting…" : `Delete ${copies(going)}`}
                    </button>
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
