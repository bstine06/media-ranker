import { useEffect, useMemo, useRef, useState } from "react";
import type { FilterNode, FolderNode, View } from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { UNSORTED, useFolders } from "@renderer/contexts/FolderContext";
import { useSimilarRequest } from "@renderer/contexts/SimilarRequestContext";
import { useModelStatus } from "@renderer/hooks/useModelStatus";
import { describeMeasure, useMeasurers } from "@renderer/lib/measurers";
import { tagStateWords } from "@renderer/lib/tagFilters";
import {
    addPiece,
    dropLastWords,
    filterPieces,
    fromPieces,
    suggest,
    summarize,
    tagPiece,
    type Candidate,
    type Suggestion,
} from "@renderer/lib/bar";
import FilterBuilder from "./FilterBuilder";
import SearchHistory from "@renderer/browse/components/SearchHistory";

// The top bar: the one place the selection is narrowed, over the media views
// (Browse, Compare, Sweep, Pass). The box holds the words (a text search,
// applied after a pause); what they name (tags, collections, measurers) is
// suggested under it: Tab moves through the suggestions, Space Space adds
// one (the keys held on the second Space pick a tag's state). What's
// applied sits in a row below, grouped by kind. Advanced opens the full
// filter builder.

type Kind = "tag" | "collection" | "measure";
const KIND_WORD: Record<Kind, string> = { tag: "Tag", collection: "Collection", measure: "Measurement" };

/** Two Spaces this close together add the suggestion picked. */
const DOUBLE_SPACE_MS = 500;
/** The words apply this long after typing stops. */
const APPLY_AFTER_MS = 500;

const tidy = (t: string) => t.trim().replace(/\s+/g, " ");

export default function TopBar({ view }: { view: View }): JSX.Element {
    const {
        allTags,
        tagMap,
        filter,
        filterBroken,
        applyFilter,
        clearFilter,
        textQuery,
        setTextQuery,
        textSearch,
        textNoes,
        showLeftOut,
        setShowLeftOut,
        canSearch,
        recordTextSearch,
        textHistoryVersion,
    } = useTags();
    const { folders, folderPrefixes, checkedFolders, toggleFolder, setAllChecked, selectAll, looking, activeFolder, showUnsorted, endLook } =
        useFolders();
    const measurers = useMeasurers()?.measurers ?? [];
    const modelStatus = useModelStatus();
    const similar = useSimilarRequest();
    const inBrowse = view === "browse";

    // ── The box: the words, applied after a pause ──
    const [text, setText] = useState(textQuery);
    // Words set from elsewhere (Similar's ✕, a library switch) show here.
    useEffect(() => setText((t) => (tidy(t) === textQuery ? t : textQuery)), [textQuery]);
    useEffect(() => {
        const t = setTimeout(() => setTextQuery(text), APPLY_AFTER_MS);
        return () => clearTimeout(t);
    }, [text, setTextQuery]);
    const pending = tidy(text) !== textQuery;
    const inputRef = useRef<HTMLInputElement>(null);
    const [boxFocused, setBoxFocused] = useState(false);

    // ── Suggestions ──
    const candidates = useMemo<Candidate<Kind>[]>(
        () => [
            ...allTags.map((t) => ({ kind: "tag" as const, key: String(t.id), name: t.name })),
            ...folders.map((f) => ({ kind: "collection" as const, key: f.relativePath, name: f.name })),
            { kind: "collection" as const, key: UNSORTED, name: "Unsorted" },
            ...measurers.filter((m) => m.on && !m.error).map((m) => ({ kind: "measure" as const, key: m.id, name: m.name })),
        ],
        [allTags, folders, measurers],
    );
    const suggestions = useMemo(() => (boxFocused ? suggest(text, candidates) : []), [text, candidates, boxFocused]);
    const suggestionsKey = suggestions.map((s) => s.kind + s.key).join("\n");
    // -1: none picked (the box's own keys); Tab moves in.
    const [at, setAt] = useState(-1);
    useEffect(() => setAt(-1), [suggestionsKey]);
    const lastSpace = useRef(0);

    const allPaths = useMemo(() => [UNSORTED, ...pathsOf(folders)], [folders]);
    // Most selected: the piece names the ones left out instead.
    const leftOutPaths = folderPrefixes === null ? [] : allPaths.filter((p) => !checkedFolders.has(p));
    const allExcept = folderPrefixes !== null && folderPrefixes.length > 0 && leftOutPaths.length < folderPrefixes.length;
    const isSelected = (path: string) => folderPrefixes === null || checkedFolders.has(path);
    const pick = (s: Suggestion<Kind>, keys: { shift: boolean; alt: boolean }) => {
        setText(dropLastWords(text, s.words));
        setAt(-1);
        if (s.kind === "tag") applyFilter(addPiece(filter, tagPiece(Number(s.key), keys)));
        else if (s.kind === "collection") {
            if (keys.shift) {
                // ⇧: all except it (from all collections, or out of the
                // selection as it is).
                if (folderPrefixes === null) setAllChecked(allPaths.filter((p) => p !== s.key));
                else if (checkedFolders.has(s.key)) toggleFolder(s.key, [s.key]);
            }
            // From "all collections", the first one picked is the selection.
            else if (folderPrefixes === null) setAllChecked([s.key]);
            else if (!checkedFolders.has(s.key)) toggleFolder(s.key, [s.key]);
        } else setRange({ measurer: s.key, min: "", max: "" });
    };

    const onBoxKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === "Tab" && suggestions.length > 0) {
            e.preventDefault();
            setAt((i) => (e.shiftKey ? Math.max(-1, i - 1) : Math.min(suggestions.length - 1, i + 1)));
            return;
        }
        if ((e.key === "ArrowDown" || e.key === "ArrowUp") && suggestions.length > 0) {
            e.preventDefault();
            setAt((i) => (e.key === "ArrowUp" ? Math.max(-1, i - 1) : Math.min(suggestions.length - 1, i + 1)));
            return;
        }
        // e.code: ⌥Space types a different character.
        if (e.code === "Space" && at >= 0 && suggestions[at]) {
            const now = Date.now();
            if (now - lastSpace.current < DOUBLE_SPACE_MS) {
                e.preventDefault();
                lastSpace.current = 0;
                pick(suggestions[at], { shift: e.shiftKey, alt: e.altKey });
                return;
            }
            lastSpace.current = now;
            return;
        }
        if (e.key === "Escape") {
            e.preventDefault();
            if (at >= 0) setAt(-1);
            else if (text) {
                setText("");
                setTextQuery("");
            } else inputRef.current?.blur();
        } else if (e.key === "Enter") {
            setTextQuery(text);
            recordTextSearch(tidy(text));
            inputRef.current?.blur();
        }
    };

    // ── A measurement's range, asked for once it's added ──
    const [range, setRange] = useState<{ measurer: string; min: string; max: string } | null>(null);
    const rangeRef = useRef<HTMLDivElement>(null);
    const rangeSpace = useRef(0);
    const closeRange = () => {
        if (!range) return;
        const num = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));
        const min = num(range.min);
        const max = num(range.max);
        setRange(null);
        // No range: nothing added.
        if (min !== null || max !== null) applyFilter(addPiece(filter, { kind: "measure", measurer: range.measurer, min, max }));
        inputRef.current?.focus();
    };
    useEffect(() => {
        if (!range) return;
        const onDown = (e: MouseEvent) => {
            if (!rangeRef.current?.contains(e.target as Node)) closeRange();
        };
        window.addEventListener("mousedown", onDown);
        return () => window.removeEventListener("mousedown", onDown);
    });
    const onRangeKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.code === "Space") {
            e.preventDefault();
            const now = Date.now();
            if (now - rangeSpace.current < DOUBLE_SPACE_MS) {
                rangeSpace.current = 0;
                closeRange();
            } else rangeSpace.current = now;
        } else if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            closeRange();
        }
    };

    // ── The pieces ──
    const [builderOpen, setBuilderOpen] = useState(false);
    const [list, setList] = useState<{ title: string; items: { label: string; remove: () => void }[] } | null>(null);
    useEffect(() => {
        if (!list) return;
        const close = () => setList(null);
        window.addEventListener("mousedown", close);
        return () => window.removeEventListener("mousedown", close);
    }, [list]);

    const items = filterPieces(filter);
    const without = (indices: number[]) => {
        const keep = (items ?? []).filter((_, i) => !indices.includes(i));
        applyFilter(fromPieces(keep));
    };
    const pieceLabel = (n: FilterNode): string => {
        const w = n.without ? "WITHOUT " : "";
        if (n.kind === "tag") return w + tagStateWords(n.state) + (tagMap.get(n.id)?.name ?? "deleted tag");
        if (n.kind === "measure") return w + describeMeasure(n, measurers.find((m) => m.id === n.measurer)?.name ?? null);
        return "";
    };
    const byKind = (kind: "tag" | "measure") =>
        (items ?? []).map((n, i) => ({ n, i })).filter(({ n }) => n.kind === kind);
    const tagPieces = byKind("tag");
    const measurePieces = byKind("measure");
    const otherPieces = (items ?? []).map((n, i) => ({ n, i })).filter(({ n }) => n.kind !== "tag" && n.kind !== "measure");
    const collectionName = (p: string) => (p === UNSORTED ? "Unsorted" : p);
    const lookShown = inBrowse && looking;

    const group = (
        kind: string,
        names: string[],
        onClear: () => void,
        removers: (() => void)[],
        opts: { dim?: boolean; title?: string } = {},
    ) => (
        <Piece
            key={kind}
            dim={opts.dim}
            title={opts.title}
            onClick={
                names.length > 2
                    ? () => setList({ title: kind, items: names.map((label, k) => ({ label, remove: removers[k] })) })
                    : undefined
            }
            onRemove={onClear}
        >
            <span className="text-neutral-500">{kind}</span> {summarize(names)}
        </Piece>
    );

    const anyPieces =
        lookShown ||
        folderPrefixes !== null ||
        !!filter ||
        (inBrowse && !!similar.current);

    return (
        <div className="relative shrink-0 border-b border-neutral-800 bg-neutral-950 px-4 py-1.5">
            <div className="flex items-center gap-2">
                <div
                    className={`relative flex min-w-0 flex-1 items-center gap-2 rounded-md bg-neutral-900 px-2.5 py-1 ring-1 ${
                        boxFocused ? "ring-neutral-600" : "ring-neutral-800"
                    }`}
                >
                    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} className="h-3.5 w-3.5 shrink-0 text-neutral-600">
                        <circle cx="8.5" cy="8.5" r="5.5" />
                        <path d="M13 13l4 4" strokeLinecap="round" />
                    </svg>
                    <input
                        ref={inputRef}
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        onFocus={() => setBoxFocused(true)}
                        onBlur={() => setBoxFocused(false)}
                        onKeyDown={onBoxKey}
                        maxLength={300}
                        placeholder={
                            canSearch
                                ? "Search by what's in it, or a tag, collection or measurement"
                                : modelStatus?.installed
                                  ? "Tags, collections, measurements (words need the Model working)"
                                  : "Tags, collections, measurements (words need the Model)"
                        }
                        className="min-w-0 flex-1 bg-transparent text-xs text-neutral-200 placeholder-neutral-600 outline-none"
                    />
                    {text && (
                        <button
                            onClick={() => {
                                setText("");
                                setTextQuery("");
                            }}
                            title="Clear the words (Esc)"
                            className="shrink-0 rounded px-1 text-xs text-neutral-500 hover:text-neutral-300"
                        >
                            ✕
                        </button>
                    )}
                    {boxFocused && suggestions.length > 0 && (
                        <div
                            className="absolute left-0 right-0 top-full z-40 mt-1 rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                            onMouseDown={(e) => e.preventDefault()}
                        >
                            {suggestions.map((s, i) => (
                                <div
                                    key={s.kind + s.key}
                                    onMouseEnter={() => setAt(i)}
                                    onClick={(e) => pick(s, { shift: e.shiftKey, alt: e.altKey })}
                                    className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 ${
                                        i === at ? "bg-neutral-800 text-neutral-100" : "text-neutral-300"
                                    }`}
                                >
                                    <span className="w-24 shrink-0 text-[11px] text-neutral-500">{KIND_WORD[s.kind]}</span>
                                    <span className="truncate">{s.name}</span>
                                    {s.kind === "collection" && isSelected(s.key) && folderPrefixes !== null && (
                                        <span className="ml-auto text-[11px] text-neutral-500">selected</span>
                                    )}
                                </div>
                            ))}
                            <p className="mt-1 border-t border-neutral-800 px-3 pt-1 text-[11px] text-neutral-500">
                                Tab picks one · Space Space adds it · tags: ⇧ without · ⌥ marked no · ⇧⌥ unanswered · collections: ⇧ all except
                            </p>
                        </div>
                    )}
                    {boxFocused && !text && canSearch && (
                        <SearchHistory
                            version={textHistoryVersion}
                            onPick={(t) => {
                                setText(t);
                                setTextQuery(t);
                                recordTextSearch(t);
                            }}
                            onClose={() => inputRef.current?.blur()}
                        />
                    )}
                </div>
                <TextStatus
                    pending={pending || !!textSearch?.busy}
                    search={textQuery ? textSearch : null}
                    leftOut={textQuery && textSearch && !textSearch.error ? textNoes.length : 0}
                    showLeftOut={showLeftOut}
                    toggleLeftOut={() => setShowLeftOut(!showLeftOut)}
                />
                <button
                    onClick={() => setBuilderOpen(true)}
                    title="Groups, AND / OR, WITHOUT, tag counts, ranges"
                    className={`shrink-0 rounded-md px-2 py-1 text-xs transition-colors ${
                        filterBroken
                            ? "bg-red-950 text-red-300"
                            : "text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                    }`}
                >
                    Advanced
                </button>
            </div>

            {range && (
                <div
                    ref={rangeRef}
                    className="absolute left-4 top-full z-40 mt-1 flex items-center gap-1.5 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs shadow-xl"
                >
                    <span className="text-neutral-300">{measurers.find((m) => m.id === range.measurer)?.name ?? range.measurer}</span>
                    <span className="text-neutral-500">between</span>
                    <input
                        autoFocus
                        inputMode="decimal"
                        value={range.min}
                        placeholder="any"
                        onChange={(e) => setRange({ ...range, min: e.target.value })}
                        onKeyDown={onRangeKey}
                        className="w-20 rounded bg-neutral-800 px-1.5 py-0.5 tabular-nums text-neutral-200 outline-none focus:ring-1 focus:ring-neutral-600"
                    />
                    <span className="text-neutral-500">and</span>
                    <input
                        inputMode="decimal"
                        value={range.max}
                        placeholder="any"
                        onChange={(e) => setRange({ ...range, max: e.target.value })}
                        onKeyDown={onRangeKey}
                        className="w-20 rounded bg-neutral-800 px-1.5 py-0.5 tabular-nums text-neutral-200 outline-none focus:ring-1 focus:ring-neutral-600"
                    />
                    <span className="text-[11px] text-neutral-500">Space Space or Enter</span>
                </div>
            )}

            {anyPieces && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {inBrowse && similar.current && (
                        <Piece onRemove={() => similar.endRef.current()} title={similar.current.file.path}>
                            <span className="text-neutral-500">Similar to</span> {similar.current.file.filename}
                            {similar.current.busy && <span className="text-neutral-500"> · finding…</span>}
                            {similar.current.error && <span className="text-red-400"> · {similar.current.error}</span>}
                        </Piece>
                    )}
                    {lookShown && (
                        <Piece onRemove={endLook} title="× goes back to the selection">
                            <span className="text-neutral-500">Looking at</span>{" "}
                            {showUnsorted ? "Unsorted" : (activeFolder ?? "all files")}
                        </Piece>
                    )}
                    {folderPrefixes !== null &&
                        (folderPrefixes.length === 0 ? (
                            <Piece dim={lookShown} onRemove={selectAll}>
                                <span className="text-amber-300/80">No collections selected</span>
                            </Piece>
                        ) : allExcept ? (
                            group(
                                "Collection: all except",
                                leftOutPaths.map(collectionName),
                                selectAll,
                                leftOutPaths.map((p) => () => toggleFolder(p, [p])),
                                { dim: lookShown, title: lookShown ? "The selection (the look shows instead, here)" : undefined },
                            )
                        ) : (
                            group(
                                "Collection",
                                folderPrefixes.map(collectionName),
                                selectAll,
                                folderPrefixes.map((p) => () => toggleFolder(p, [p])),
                                { dim: lookShown, title: lookShown ? "The selection (the look shows instead, here)" : undefined },
                            )
                        ))}
                    {items === null ? (
                        <Piece onClick={() => setBuilderOpen(true)} onRemove={clearFilter} broken={filterBroken}>
                            Advanced filter
                        </Piece>
                    ) : (
                        <>
                            {tagPieces.length > 0 &&
                                group(
                                    "Tag",
                                    tagPieces.map(({ n }) => pieceLabel(n)),
                                    () => without(tagPieces.map(({ i }) => i)),
                                    tagPieces.map(({ i }) => () => without([i])),
                                )}
                            {measurePieces.length > 0 &&
                                group(
                                    "Measurement",
                                    measurePieces.map(({ n }) => pieceLabel(n)),
                                    () => without(measurePieces.map(({ i }) => i)),
                                    measurePieces.map(({ i }) => () => without([i])),
                                )}
                            {otherPieces.length > 0 && (
                                <Piece
                                    onClick={() => setBuilderOpen(true)}
                                    onRemove={() => without(otherPieces.map(({ i }) => i))}
                                    broken={filterBroken}
                                >
                                    Advanced filter
                                </Piece>
                            )}
                        </>
                    )}
                    {filterBroken && items !== null && otherPieces.length === 0 && (
                        <button onClick={() => setBuilderOpen(true)} className="text-[11px] text-red-300 hover:text-red-200">
                            Filter needs fixing
                        </button>
                    )}
                </div>
            )}

            {list && (
                <div
                    className="absolute left-4 top-full z-40 mt-1 max-h-80 w-72 overflow-y-auto rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                    onMouseDown={(e) => e.stopPropagation()}
                >
                    <p className="border-b border-neutral-800 px-3 pb-1 text-neutral-400">{list.title}</p>
                    {list.items.map((it) => (
                        <div key={it.label} className="flex items-center gap-2 px-3 py-1.5 text-neutral-200 hover:bg-neutral-800">
                            <span className="min-w-0 flex-1 truncate">{it.label}</span>
                            <button
                                onClick={() => {
                                    it.remove();
                                    setList((l) => (l ? { ...l, items: l.items.filter((x) => x !== it) } : l));
                                }}
                                title="Remove"
                                className="shrink-0 px-1 text-neutral-500 hover:text-neutral-200"
                            >
                                ×
                            </button>
                        </div>
                    ))}
                </div>
            )}

            {builderOpen && <FilterBuilder onClose={() => setBuilderOpen(false)} />}
        </div>
    );
}

/** Every collection's path, subfolders included (as the selection keeps them). */
function pathsOf(nodes: FolderNode[]): string[] {
    return nodes.flatMap((n) => [n.relativePath, ...pathsOf(n.children)]);
}

/** One applied piece (or group of them): a click opens it, × takes it off. */
function Piece({
    children,
    onClick,
    onRemove,
    dim,
    broken,
    title,
}: {
    children: React.ReactNode;
    onClick?: () => void;
    onRemove: () => void;
    dim?: boolean;
    broken?: boolean;
    title?: string;
}): JSX.Element {
    return (
        <span
            title={title}
            className={`flex max-w-xs items-center rounded-full text-xs ${
                broken ? "bg-red-950 text-red-300 ring-1 ring-red-500" : "bg-neutral-800 text-neutral-200"
            } ${dim ? "opacity-40" : ""}`}
        >
            <button
                onClick={onClick}
                disabled={!onClick}
                className="min-w-0 truncate py-0.5 pl-2.5 text-left disabled:cursor-default"
            >
                {children}
            </button>
            <button onClick={onRemove} title="Remove" className="shrink-0 px-1.5 py-0.5 text-neutral-500 hover:text-neutral-100">
                ×
            </button>
        </span>
    );
}

/** After the box: how the words went (matches, files not read yet, ones
 *  left out as "not this"). */
function TextStatus({
    pending,
    search,
    leftOut,
    showLeftOut,
    toggleLeftOut,
}: {
    pending: boolean;
    search: ReturnType<typeof useTags>["textSearch"];
    leftOut: number;
    showLeftOut: boolean;
    toggleLeftOut: () => void;
}): JSX.Element | null {
    if (pending) return <span className="shrink-0 text-[11px] text-neutral-600">Searching…</span>;
    if (!search) return null;
    if (search.error)
        return (
            <span className="shrink-0 text-[11px] text-red-400" title={search.error}>
                Search failed
            </span>
        );
    const n = search.matches.length - (showLeftOut ? leftOut : 0);
    return (
        <span className="shrink-0 text-[11px] text-neutral-600">
            {n === 0 ? "No clear matches" : `${n} match${n === 1 ? "" : "es"}`}
            {search.unread > 0 && ` · ${search.unread} not read yet`}
            {leftOut > 0 && (
                <>
                    {` · ${leftOut} left out as "not this" · `}
                    <button
                        onClick={toggleLeftOut}
                        title={showLeftOut ? "Leave them out again" : "Put them back in, at the end, marked (N takes a mark off)"}
                        className="text-neutral-300 hover:text-neutral-100"
                    >
                        {showLeftOut ? "Hide" : "Show"}
                    </button>
                </>
            )}
        </span>
    );
}
