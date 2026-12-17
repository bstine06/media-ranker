import React, { useEffect, useMemo, useRef } from "react";
import type { DbTag, DbTagWithCategory } from "@renderer/shared/types/types";
import {
    useTagPointer,
    type MediaFlashState,
} from "@renderer/contexts/TagPointerContext";
import { useFileTags } from "@renderer/hooks/useFileTags";
import { useFileNoes } from "@renderer/hooks/useFileNoes";

// The tag pointer's drawing: the pill with the tag, the picker's rolodex,
// lists and search results, and the triangle whose tip is
// the spot it points at. Sweep places it itself (lanes, a resting spot);
// everywhere else the cursor overlay below carries it on the cursor.

/** A tag on a file as the file's tag list reports it. */
type OnFile = DbTag & { inherited?: boolean; inheritedVia?: string };

/** The file pointed at, for marking the picker's rows: its tags and the
 *  ids of the tags it's marked no for. */
export type PointerFile = { tags: OnFile[]; noIds: Set<number> };

/** A picker row's mark: ✓ when the file has the tag (dim when it comes
 *  with the folder or another tag), a red ⊘ when it's marked no. */
function FileMark({ file, id }: { file: PointerFile | undefined; id: number }): JSX.Element | null {
    if (!file) return null;
    const on = file.tags.find((t) => t.id === id);
    if (on) return <span className={on.inherited ? "text-neutral-500" : "text-neutral-300"}>✓</span>;
    if (file.noIds.has(id)) return <span className="text-red-400" title="Marked no on this file">⊘</span>;
    return null;
}

/** How many tags show on each side of the one at the history cursor. */
const STACK_SHOWN = 2;
/** Per distance from the cursor: how far a card sits (px), its size and
 *  how visible it is. The last entry is just past what's shown. */
const STACK_RISE = [0, 22, 40, 54];
const STACK_SCALE = [1, 0.82, 0.68, 0.56];
// Fully opaque (cards behind don't show through), just gone past what's shown.
const STACK_OPACITY = [1, 1, 1, 0];
/** How long the history stack takes to slide one step (ms). */
const STACK_MS = 120;

/** Where a history card sits: slot 0 is the main pill's place, older ones
 *  rise above it smaller, newer ones (after Tab) drop below. */
function stackSlotStyle(slot: number): React.CSSProperties {
    const d = Math.min(Math.abs(slot), STACK_RISE.length - 1);
    const dir = Math.sign(slot); // 1 above, -1 below
    return {
        transform: `translateX(-50%) translateY(${-dir * STACK_RISE[d]}px) scale(${STACK_SCALE[d]})`,
        opacity: STACK_OPACITY[d],
        zIndex: 10 - d,
        transition: `transform ${STACK_MS}ms ease-out, opacity ${STACK_MS}ms ease-out, background-color ${STACK_MS}ms`,
    };
}

/**
 * A toggle's feedback over a piece of media, the same as Sweep's tiles: a
 * thin bar along the top and bottom. White: added. Amber, blinking twice:
 * it was already on (press again to take it off). Violet: it can't be changed
 * here (inherited). Blue: skipped (a pass's 2, across its lane).
 */
export function MediaFlash({
    flash,
    edges = "both",
}: {
    flash: MediaFlashState;
    /** A pass pair: the upper tag flashes the top edge, the lower the bottom. */
    edges?: "both" | "top" | "bottom";
}): JSX.Element | null {
    if (!flash) return null;
    const list = edges === "top" ? ["top-0"] : edges === "bottom" ? ["bottom-0"] : ["top-0", "bottom-0"];
    return (
        <React.Fragment key={flash.n}>
            {list.map((edge) => (
                <div
                    key={edge}
                    className={`pointer-events-none absolute inset-x-0 z-30 ${edge} h-[3px] ${
                        flash.kind === "on"
                            ? "bg-white/80"
                            : flash.kind === "already"
                              ? "bg-amber-300/90"
                              : flash.kind === "skip"
                                ? "bg-sky-400/90"
                                : "bg-violet-400/85"
                    }`}
                    style={{
                        animation:
                            flash.kind === "already"
                                ? "sweep-flash-twice 900ms ease-out forwards"
                                : "sweep-flash 900ms ease-out forwards",
                    }}
                />
            ))}
        </React.Fragment>
    );
}

/**
 * The pointer's contents, for a positioned parent (its tip is the bottom
 * centre, unless `originTop`: resting with nothing pointed at).
 * `onFile`: the tag as it is on the file pointed at (✓ when it's there).
 * `file`: that file's tags and noes, marked on the picker's rows.
 */
export function PointerLabel({
    onFile,
    file,
    originTop = false,
    upper,
}: {
    onFile: OnFile | undefined;
    file?: PointerFile;
    originTop?: boolean;
    /** A pass pair: the upper tag (V), drawn over the carried one (Space),
     *  each white when the file has it, dark when it doesn't. */
    upper?: { tag: DbTagWithCategory; onFile: OnFile | undefined };
}): JSX.Element {
    const {
        tag,
        rolling,
        picking,
        closePicker,
        query,
        searchMode,
        highlight,
        setHighlight,
        matches,
        makeName,
        pickHighlighted,
        stack,
        cursor,
        listMode,
        listItems,
        listIndex,
        related,
        resultsAbove,
    } = useTagPointer();

    return (
        <>
            {/* Enlarged while picking, growing away from the tip. */}
            <div
                className={`flex flex-col items-center transition-transform duration-150 ${
                    picking ? "scale-[1.25]" : ""
                } ${originTop ? "origin-top" : "origin-bottom"}`}
            >
                {/* A pair's upper tag (V), over the carried one. */}
                {upper && !picking && (
                    <div
                        className={`mt-2 flex min-w-[5rem] items-center justify-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium shadow-lg backdrop-blur ${
                            upper.onFile ? "bg-neutral-100 text-neutral-900" : "bg-black/70 text-neutral-200"
                        } ${upper.onFile?.inherited ? "opacity-60" : ""}`}
                    >
                        <KeyChip k="V" light={!!upper.onFile} />
                        {upper.tag.category && (
                            <span
                                className="rounded-full bg-neutral-900 px-1 py-0.5 text-[10px] leading-none"
                                style={{ color: upper.tag.category.color }}
                            >
                                {upper.tag.category.icon}
                            </span>
                        )}
                        <span>{upper.onFile ? `✓ ${upper.tag.name}` : upper.tag.name}</span>
                    </div>
                )}
                <div className={`relative flex flex-col items-stretch ${upper && !picking ? "mt-1" : "mt-2"}`}>
                    {/* Held + 1 / 2: which list is showing. */}
                    {picking && listMode && (
                        <div className="pointer-events-none absolute bottom-full left-1/2 mb-[62px] flex -translate-x-1/2 gap-1 whitespace-nowrap rounded-full bg-black/80 px-2 py-0.5 text-[10px] shadow">
                            {(
                                [
                                    ["category", "1 same category"],
                                    ["related", "2 related"],
                                ] as const
                            ).map(([m, label]) => (
                                <span
                                    key={m}
                                    className={`rounded-full px-1.5 ${
                                        listMode === m ? "bg-neutral-200 text-neutral-900" : "text-neutral-400"
                                    }`}
                                >
                                    {label}
                                </span>
                            ))}
                        </div>
                    )}
                    {/* A list with nothing in it says so. */}
                    {picking && listMode && !searchMode && listItems.length <= 1 && (
                        <div
                            className="pointer-events-none absolute left-1/2 top-0 min-w-[5rem] whitespace-nowrap rounded-full bg-neutral-900 px-3 py-1 text-xs text-neutral-400 shadow-lg"
                            style={stackSlotStyle(1)}
                        >
                            {listMode === "category"
                                  ? "No other tags in this category"
                                  : related === null
                                    ? "Finding related tags…"
                                    : "No related tags yet"}
                        </div>
                    )}
                    {/* The history stack (or a list), a rolodex over the main
                        pill. Each keeps its element, so moving rolls them. */}
                    {picking &&
                        !searchMode &&
                        (listMode ? listItems : stack).map((t, i) => {
                            const inList = listMode != null;
                            const slot = i - (inList ? listIndex : cursor);
                            if (slot < -STACK_SHOWN - 1 || slot > STACK_SHOWN + 1) return null;
                            const isCurrent =
                                i === 0 && tag != null && t.id === tag.id;
                            return (
                                <div
                                    key={t.id}
                                    onMouseDown={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        // The current one just lets go.
                                        closePicker(isCurrent ? undefined : t);
                                    }}
                                    title={
                                        isCurrent
                                              ? "Keep this tag"
                                              : inList
                                                ? "Use this tag"
                                                : "Back to this tag (Space)"
                                    }
                                    className={`pointer-events-auto absolute left-1/2 top-0 flex min-w-[5rem] cursor-pointer items-center justify-center gap-1.5 overflow-hidden rounded-full px-3 py-1 text-xs font-medium shadow-lg backdrop-blur ${
                                        slot === 0
                                            ? "bg-neutral-900 text-neutral-100 ring-1 ring-white/50"
                                            : "bg-neutral-900 text-neutral-400"
                                    }`}
                                    style={stackSlotStyle(slot)}
                                >
                                    {t.category && (
                                        <span
                                            className="rounded-full bg-neutral-900 px-1 py-0.5 text-[10px] leading-none"
                                            style={{ color: t.category.color }}
                                        >
                                            {t.category.icon}
                                        </span>
                                    )}
                                    {t.name}
                                    <FileMark file={file} id={t.id} />
                                </div>
                            );
                        })}
                    <div
                        style={
                            // In the stack view the stack shows its own pill
                            // here; this one keeps the place.
                            picking && !searchMode ? { visibility: "hidden" } : undefined
                        }
                        // min-w: one typed letter mustn't shrink it to a dot.
                        className={`relative flex min-w-[5rem] items-center justify-center gap-1.5 overflow-hidden rounded-full px-3 py-1 text-xs font-medium shadow-lg backdrop-blur transition-colors ${
                            picking
                                ? "bg-neutral-900 text-neutral-100 ring-1 ring-white/50"
                                : onFile && !rolling
                                  ? "bg-neutral-100 text-neutral-900"
                                  : "bg-black/70 text-neutral-200"
                        } ${onFile?.inherited && !rolling && !picking ? "opacity-60" : ""}`}
                        title={
                            onFile?.inherited
                                ? onFile.inheritedVia
                                    ? `Comes with "${onFile.inheritedVia}"`
                                    : "From the folder's tags"
                                : undefined
                        }
                    >
                        {picking && searchMode ? (
                            // What's typed, live (the pill is the search).
                            <span className="relative flex items-center">
                                <span className="whitespace-pre">{query}</span>
                                <span className="ml-0.5 inline-block h-3.5 w-px animate-pulse bg-neutral-200" />
                            </span>
                        ) : (
                            (() => {
                                const shown = rolling ?? tag;
                                return (
                                    <>
                                        {upper && !picking && <KeyChip k="Space" light={!!onFile} />}
                                        {shown?.category && (
                                            // Dark backing: the label turns white, and so are some category colors.
                                            <span
                                                className="relative rounded-full bg-neutral-900 px-1 py-0.5 text-[10px] leading-none"
                                                style={{ color: shown.category.color }}
                                            >
                                                {shown.category.icon}
                                            </span>
                                        )}
                                        <span className="relative">
                                            {rolling
                                                ? rolling.name
                                                : tag
                                                  ? onFile
                                                      ? `✓ ${tag.name}`
                                                      : tag.name
                                                  : "pick a tag"}
                                        </span>
                                    </>
                                );
                            })()
                        )}
                    </div>
                </div>
                {/* Hidden in the hold (still taking its space, so nothing shifts). */}
                <svg width="22" height="14" viewBox="0 0 22 14" className={`drop-shadow ${picking ? "invisible" : ""}`}>
                    <path
                        d="M1 1 H21 L11 13 Z"
                        fill={onFile && !picking ? "#f5f5f5" : "rgba(0,0,0,0.7)"}
                        stroke="#f5f5f5"
                        strokeWidth="1.5"
                        strokeLinejoin="round"
                    />
                </svg>
            </div>

            {/* Suggestions, while something's typed */}
            {picking && searchMode && query && (
                <div
                    className={`pointer-events-auto absolute left-1/2 min-w-[12rem] -translate-x-1/2 overflow-hidden rounded-md border border-neutral-700 bg-neutral-950/95 text-xs shadow-xl backdrop-blur ${
                        resultsAbove ? "bottom-full mb-2" : "top-full mt-2"
                    }`}
                >
                    {matches.length > 0 &&
                        matches.map((t, i) => (
                            <button
                                key={t.id}
                                onMouseDown={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    closePicker(t);
                                }}
                                onMouseEnter={() => setHighlight(i)}
                                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${
                                    i === highlight ? "bg-neutral-800 text-white" : "text-neutral-300"
                                }`}
                            >
                                <span className="w-3 text-center text-[10px]" style={{ color: t.category?.color }}>
                                    {t.category?.icon ?? ""}
                                </span>
                                <span className="flex-1">{t.name}</span>
                                <FileMark file={file} id={t.id} />
                            </button>
                        ))}
                    {/* No tag has that name: the last row makes it. */}
                    {makeName && (
                        <button
                            onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                pickHighlighted(matches.length);
                            }}
                            onMouseEnter={() => setHighlight(matches.length)}
                            className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${
                                matches.length > 0 ? "border-t border-neutral-800" : ""
                            } ${matches.length === highlight ? "bg-neutral-800 text-white" : "text-neutral-400"}`}
                        >
                            <span className="w-3 text-center">+</span>
                            Make tag “{makeName}”
                        </button>
                    )}
                </div>
            )}
        </>
    );
}

/**
 * The pointer on the cursor, off Sweep: shown while the cursor is over a
 * piece of media (a pointer target) and the pointer isn't put away. It
 * holds still while the picker is open, so results can be clicked.
 */
export function CursorPointer(): JSX.Element | null {
    const { enabled, target, hidden, picking, pickingRef, tag } = useTagPointer();
    const ref = useRef<HTMLDivElement>(null);
    const at = useRef({ x: 0, y: 0 });
    const show = enabled && target != null && !target.ownPointer && (!hidden || picking);
    // Moved off the mouse: drawn there until the target
    // says otherwise.
    const pointAt = useRef(target?.pointAt);
    pointAt.current = target?.pointAt;

    const place = () => {
        const el = ref.current;
        if (!el) return;
        const p = pointAt.current ?? at.current;
        el.style.left = `${p.x}px`;
        // Kept low enough that the label isn't cut off at the top.
        el.style.top = `${Math.max(p.y, el.offsetHeight)}px`;
    };
    useEffect(() => {
        const onMove = (e: MouseEvent) => {
            if (pickingRef.current) return;
            at.current = { x: e.clientX, y: e.clientY };
            place();
        };
        window.addEventListener("mousemove", onMove, true);
        return () => window.removeEventListener("mousemove", onMove, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Shown, grown for the picker or moved: place it now that it has a size.
    useEffect(() => {
        if (show) place();
    });

    // Loaded for the file under the mouse even while the pointer is off or
    // put away, so turning it on shows the right colour from the first
    // frame (not "not on this file" until the tags arrive).
    const { tags } = useFileTags(target && !target.ownPointer ? target.file.id : null);
    const onFile = tag ? (tags.find((t) => t.id === tag.id) as OnFile | undefined) : undefined;
    // Noes only matter to the picker's rows: loaded while it's open.
    const noes = useFileNoes(picking && target && !target.ownPointer ? target.file.id : null, tags);
    const file = useMemo<PointerFile>(() => ({ tags, noIds: new Set(noes.map((n) => n.id)) }), [tags, noes]);

    return (
        <div
            ref={ref}
            className={`pointer-events-none fixed z-50 w-max flex-col items-center whitespace-nowrap ${
                show ? "flex" : "hidden"
            }`}
            style={{ transform: "translate(-50%, -100%)" }}
        >
            <PointerLabel onFile={onFile} file={picking ? file : undefined} />
        </div>
    );
}

/** Which key a pair's pill answers to (V over Space). */
function KeyChip({ k, light }: { k: string; light: boolean }): JSX.Element {
    return (
        <span
            className={`rounded px-1 text-[9px] font-semibold leading-tight ${
                light ? "bg-neutral-300 text-neutral-700" : "bg-neutral-800 text-neutral-400"
            }`}
        >
            {k}
        </span>
    );
}
