import { useEffect, useMemo, useRef, useState } from "react";
import type { CountFrom, FilterNode, FolderNode, RecentFilter, View } from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { UNSORTED, useFolders } from "@renderer/contexts/FolderContext";
import { useSimilarRequest } from "@renderer/contexts/SimilarRequestContext";
import { useModelStatus } from "@renderer/hooks/useModelStatus";
import { describeMeasure, useMeasurers } from "@renderer/lib/measurers";
import { notePick, pickWeights } from "@renderer/lib/pickWeights";
import {
    dropLastWords,
    filterRows,
    fromRows,
    setRow,
    suggest,
    summarize,
    tagPiece,
    withPiece,
    type Candidate,
    type Suggestion,
} from "@renderer/lib/bar";
import ThumbnailImage from "@renderer/shared/components/ThumbnailImage";
import SearchHistory from "@renderer/browse/components/SearchHistory";
import { FolderIcon } from "./icons/FolderIcon";
import { TagChip, chipStateOf, type ChipState } from "./TagChip";

// The top bar: the one place the selection is narrowed, over the media views
// (Browse, Compare, Sweep, Pass). The box holds the words (a text search,
// applied after a pause); what they name (tags, collections, measurers) is
// suggested under it, the first one picked: Space Space adds it (the keys
// held on the second Space pick a tag's state), Tab moves through them.
//
// What's applied sits in rows below. A row's pieces AND together; rows OR
// together ("+ or" starts one). Collections, the look, Similar and the words
// apply to every row. A click on a tag piece changes its state; on a
// measurement or tag count, its numbers. "+" adds what has no name to type
// (tag counts); Recent puts back a filter used before.

type Kind = "tag" | "collection" | "measure";

/** Two Spaces this close together add the suggestion picked. */
const DOUBLE_SPACE_MS = 500;
/** The words apply this long after typing stops. */
const APPLY_AFTER_MS = 500;
/** A row with more pieces than this shows the first few and "+N more". */
const ROW_SHOWN = 6;

const tidy = (t: string) => t.trim().replace(/\s+/g, " ");

const CHIP_STATES: { state: ChipState; words: string }[] = [
    { state: "has", words: "has it" },
    { state: "no", words: "marked no" },
    { state: "unanswered", words: "unanswered" },
    { state: "without", words: "without it (no or unanswered)" },
];
const tagNode = (id: number, state: ChipState): FilterNode =>
    state === "has"
        ? { kind: "tag", id }
        : state === "without"
          ? { kind: "tag", id, without: true }
          : { kind: "tag", id, state };

const OP_WORDS: Record<"<" | "=" | ">", string> = { "<": "fewer than", "=": "exactly", ">": "more than" };

/** What's being edited in the small box under the bar: a measurement's
 *  range, a tag count, or a tag's state. `row`/`at`: where it goes (`at`
 *  null: a new piece). */
type Editor =
    | { kind: "measure"; row: number; at: number | null; measurer: string; min: string; max: string }
    | { kind: "count"; row: number; at: number | null; from: CountFrom; op: "<" | "=" | ">"; n: string }
    | { kind: "tag"; row: number; at: number; id: number; state: ChipState };

export default function TopBar({ view }: { view: View }): JSX.Element {
    const {
        allTags,
        allCategories,
        tagMap,
        filter,
        applyFilter,
        commitFilter,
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
    const {
        folders,
        folderPrefixes,
        checkedFolders,
        toggleFolder,
        setAllChecked,
        selectAll,
        rootPath,
        looking,
        activeFolder,
        showUnsorted,
        endLook,
    } = useFolders();
    const measurers = useMeasurers()?.measurers ?? [];
    const modelStatus = useModelStatus();
    const similar = useSimilarRequest();
    const inBrowse = view === "browse";

    // ── The rows ──
    // A filter rows can't show (nested groups) can't be made any more:
    // treated as none.
    const rows = filterRows(filter) ?? [[]];
    // Which row new pieces go in (rows.length: a new one, after "+ or").
    const [activeRow, setActiveRow] = useState(0);
    const rowCount = rows.length;
    useEffect(() => {
        if (activeRow > rowCount) setActiveRow(rowCount - 1);
    }, [activeRow, rowCount]);
    const row = rows[activeRow] ?? [];
    const putRow = (i: number, next: FilterNode[]) => {
        applyFilter(fromRows(setRow(rows, i, next)));
        // A row emptied out goes; the ones after move up.
        if (next.length === 0 && i < activeRow) setActiveRow(activeRow - 1);
        else if (i >= rows.length) setActiveRow(i);
    };
    const putPiece = (i: number, piece: FilterNode, at: number | null) => putRow(i, withPiece(rows[i] ?? [], piece, at));
    const removePiece = (i: number, at: number) => putRow(i, (rows[i] ?? []).filter((_, k) => k !== at));

    // ── Recent filters: the filter counts as used once focus leaves the bar
    // (a click or Tab elsewhere, another view, Focus); quitting with it
    // still on screen keeps it too (main) ──
    const barRef = useRef<HTMLDivElement>(null);
    const unsaved = useRef(false);
    useEffect(() => {
        unsaved.current = !!filter;
        // filter: a new tree on each change.
    }, [filter]);
    const commit = () => {
        if (!unsaved.current) return;
        unsaved.current = false;
        commitFilter();
    };
    const commitRef = useRef(commit);
    commitRef.current = commit;
    useEffect(() => {
        const onDown = (e: MouseEvent) => {
            if (!barRef.current?.contains(e.target as Node)) commitRef.current();
        };
        window.addEventListener("mousedown", onDown, true);
        return () => window.removeEventListener("mousedown", onDown, true);
    }, []);
    // Another view, or the bar hidden (Focus, an admin view).
    useEffect(() => () => commitRef.current(), [view]);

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

    // ── Suggestions: what isn't applied yet ──
    const allPaths = useMemo(() => [UNSORTED, ...pathsOf(folders)], [folders]);
    const rowKey = JSON.stringify(row);
    const candidates = useMemo<Candidate<Kind>[]>(() => {
        const inRow = (test: (p: FilterNode) => boolean) => row.some(test);
        return [
            ...allTags
                .filter((t) => !inRow((p) => p.kind === "tag" && p.id === t.id))
                .map((t) => ({ kind: "tag" as const, key: String(t.id), name: t.name })),
            ...[...folders.map((f) => ({ key: f.relativePath, name: f.name })), { key: UNSORTED, name: "Unsorted" }]
                .filter((c) => folderPrefixes === null || !checkedFolders.has(c.key))
                .map((c) => ({ kind: "collection" as const, ...c })),
            ...measurers
                .filter((m) => m.on && !m.error && !inRow((p) => p.kind === "measure" && p.measurer === m.id))
                .map((m) => ({ kind: "measure" as const, key: m.id, name: m.name })),
        ];
        // row: by value (rowKey), it's a new array each render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [allTags, folders, measurers, folderPrefixes, checkedFolders, rowKey]);
    // What's picked more often here comes higher (lib/pickWeights).
    const suggestions = useMemo(() => {
        if (!boxFocused) return [];
        const w = pickWeights("filtering", rootPath);
        return suggest(text, candidates, 8, (c) => w[`${c.kind}:${c.key}`] ?? 0);
    }, [text, candidates, boxFocused, rootPath]);
    const suggestionsKey = suggestions.map((s) => s.kind + s.key).join("\n");
    // The first is picked from the start, so Space Space adds it.
    const [at, setAt] = useState(0);
    useEffect(() => setAt(0), [suggestionsKey]);
    const lastSpace = useRef(0);

    const pick = (s: Suggestion<Kind>, keys: { shift: boolean; alt: boolean }) => {
        notePick("filtering", rootPath, `${s.kind}:${s.key}`);
        setText(dropLastWords(text, s.words));
        if (s.kind === "tag") putPiece(activeRow, tagPiece(Number(s.key), keys), null);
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
        } else setEditor({ kind: "measure", row: activeRow, at: null, measurer: s.key, min: "", max: "" });
    };

    const onBoxKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if ((e.key === "Tab" || e.key === "ArrowDown" || e.key === "ArrowUp") && suggestions.length > 0) {
            e.preventDefault();
            const back = e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey);
            setAt((i) => (back ? Math.max(0, i - 1) : Math.min(suggestions.length - 1, i + 1)));
            return;
        }
        // e.code: ⌥Space types a different character.
        if (e.code === "Space" && suggestions[at]) {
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
            if (text) {
                setText("");
                setTextQuery("");
            } else inputRef.current?.blur();
        } else if (e.key === "Enter") {
            setTextQuery(text);
            recordTextSearch(tidy(text));
            inputRef.current?.blur();
        }
    };

    // ── The small box under the bar ──
    const [editor, setEditor] = useState<Editor | null>(null);
    const editorRef = useRef<HTMLDivElement>(null);
    const editorSpace = useRef(0);
    const num = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));
    const closeEditor = () => {
        const ed = editor;
        if (!ed) return;
        setEditor(null);
        if (ed.kind === "measure") {
            const min = num(ed.min);
            const max = num(ed.max);
            // No range: not added (an edited one comes off).
            if (min !== null || max !== null) putPiece(ed.row, { kind: "measure", measurer: ed.measurer, min, max }, ed.at);
            else if (ed.at !== null) removePiece(ed.row, ed.at);
        } else if (ed.kind === "count") {
            const n = num(ed.n);
            if (n !== null && n >= 0) putPiece(ed.row, { kind: "count", op: ed.op, n: Math.floor(n), from: ed.from }, ed.at);
        }
        inputRef.current?.focus();
    };
    useEffect(() => {
        if (!editor) return;
        const onDown = (e: MouseEvent) => {
            if (!editorRef.current?.contains(e.target as Node)) closeEditor();
        };
        window.addEventListener("mousedown", onDown);
        return () => window.removeEventListener("mousedown", onDown);
    });
    const onEditorKey = (e: React.KeyboardEvent<HTMLElement>) => {
        e.stopPropagation();
        if (e.code === "Space") {
            e.preventDefault();
            const now = Date.now();
            if (now - editorSpace.current < DOUBLE_SPACE_MS) {
                editorSpace.current = 0;
                closeEditor();
            } else editorSpace.current = now;
        } else if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            closeEditor();
        }
    };

    // ── Menus: "+", Recent, a summarized collection list ──
    const [menu, setMenu] = useState<"add" | "recent" | "collections" | null>(null);
    useEffect(() => {
        if (!menu) return;
        const close = () => setMenu(null);
        window.addEventListener("mousedown", close);
        return () => window.removeEventListener("mousedown", close);
    }, [menu]);
    const [recent, setRecent] = useState<RecentFilter[]>([]);
    useEffect(() => {
        if (menu !== "recent") return;
        let stale = false;
        void window.api.getRecentFilters().then((r: RecentFilter[]) => !stale && setRecent(r));
        return () => {
            stale = true;
        };
    }, [menu]);
    const [expanded, setExpanded] = useState<Set<number>>(new Set());

    // ── Pieces ──
    const measurerName = (id: string) => measurers.find((m) => m.id === id)?.name ?? null;
    const renderPiece = (n: FilterNode, i: number, k: number, readOnly = false): JSX.Element => {
        const remove = readOnly ? undefined : () => removePiece(i, k);
        if (n.kind === "tag") {
            return (
                <button
                    key={k}
                    disabled={readOnly}
                    onClick={() => setEditor({ kind: "tag", row: i, at: k, id: n.id, state: chipStateOf(n) })}
                    title={readOnly ? undefined : "Change which files: has it, marked no, unanswered, without it"}
                    className="flex min-w-0 disabled:cursor-default"
                >
                    <TagChip tag={tagMap.get(n.id) ?? null} state={chipStateOf(n)}>
                        {remove && <X onClick={remove} />}
                    </TagChip>
                </button>
            );
        }
        if (n.kind === "measure") {
            return (
                <Pill
                    key={k}
                    icon={<GaugeIcon />}
                    onClick={
                        readOnly
                            ? undefined
                            : () =>
                                  setEditor({
                                      kind: "measure",
                                      row: i,
                                      at: k,
                                      measurer: n.measurer,
                                      min: n.min == null ? "" : String(n.min),
                                      max: n.max == null ? "" : String(n.max),
                                  })
                    }
                    onRemove={remove}
                >
                    {n.without ? "WITHOUT " : ""}
                    {describeMeasure(n, measurerName(n.measurer))}
                </Pill>
            );
        }
        if (n.kind === "count") {
            const cat = typeof n.from === "number" ? allCategories.find((c) => c.id === n.from) : null;
            return (
                <Pill
                    key={k}
                    icon={<span className="text-[11px] font-semibold text-neutral-400">#</span>}
                    onClick={
                        readOnly ? undefined : () => setEditor({ kind: "count", row: i, at: k, from: n.from, op: n.op, n: String(n.n) })
                    }
                    onRemove={remove}
                    broken={typeof n.from === "number" && !cat}
                >
                    {n.without ? "WITHOUT " : ""}
                    {cat ? (
                        <>
                            <span style={{ color: cat.color }}>{cat.icon}</span> {cat.name} tags
                        </>
                    ) : n.from === "all" ? (
                        "any tags"
                    ) : n.from === "uncategorized" ? (
                        "tags not in a category"
                    ) : (
                        "deleted category"
                    )}{" "}
                    <span className="text-neutral-400">{OP_WORDS[n.op]}</span> {n.n}
                </Pill>
            );
        }
        return (
            <Pill key={k} onRemove={remove}>
                {n.kind === "files" ? `"${n.label}"` : "group"}
            </Pill>
        );
    };
    const renderRow = (r: FilterNode[], i: number) => {
        const shown = !expanded.has(i) && r.length > ROW_SHOWN ? r.slice(0, ROW_SHOWN - 1) : r;
        return (
            <>
                {shown.map((n, k) => renderPiece(n, i, k))}
                {shown.length < r.length && (
                    <button
                        onClick={() => setExpanded(new Set(expanded).add(i))}
                        className="rounded-full px-2 py-0.5 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                    >
                        +{r.length - shown.length} more
                    </button>
                )}
            </>
        );
    };

    const collectionName = (p: string) => (p === UNSORTED ? "Unsorted" : p);
    const lookShown = inBrowse && looking;
    const leftOutPaths = folderPrefixes === null ? [] : allPaths.filter((p) => !checkedFolders.has(p));
    const allExcept = folderPrefixes !== null && folderPrefixes.length > 0 && leftOutPaths.length < folderPrefixes.length;
    const collectionList = allExcept ? leftOutPaths : (folderPrefixes ?? []);

    const selectionPieces = (
        <>
            {inBrowse && similar.current && (
                <Pill onRemove={() => similar.endRef.current()} title={similar.current.file.path}>
                    <span className="text-neutral-500">Similar to</span> {similar.current.file.filename}
                    {similar.current.busy && <span className="text-neutral-500"> · finding…</span>}
                    {similar.current.error && <span className="text-red-400"> · {similar.current.error}</span>}
                </Pill>
            )}
            {lookShown && (
                <Pill
                    icon={<FolderAvatar path={showUnsorted ? null : activeFolder} />}
                    onRemove={endLook}
                    title="× goes back to the selection"
                >
                    <span className="text-neutral-500">Looking at</span> {showUnsorted ? "Unsorted" : (activeFolder ?? "all files")}
                </Pill>
            )}
            {folderPrefixes !== null &&
                (folderPrefixes.length === 0 ? (
                    <Pill dim={lookShown} onRemove={selectAll}>
                        <span className="text-amber-300/80">No collections selected</span>
                    </Pill>
                ) : (
                    <Pill
                        dim={lookShown}
                        icon={<FolderAvatar path={collectionList[0] === UNSORTED ? null : collectionList[0]} />}
                        onClick={collectionList.length > 2 ? () => setMenu("collections") : undefined}
                        onRemove={selectAll}
                        title={lookShown ? "The selection (the look shows instead, here)" : undefined}
                    >
                        {allExcept && <span className="text-neutral-500">All except </span>}
                        {summarize(collectionList.map(collectionName))}
                    </Pill>
                ))}
        </>
    );
    const hasSelectionPieces = (inBrowse && !!similar.current) || lookShown || folderPrefixes !== null;
    const lastRowFilled = rows[rows.length - 1].length > 0;
    const showRows = hasSelectionPieces || !!filter || activeRow >= rowCount;
    // Recent searches: only on a fresh start (nothing applied).
    const fresh = !filter && folderPrefixes === null && !lookShown;
    const shownRows = [...rows, ...(activeRow >= rows.length ? [[]] : [])];

    return (
        <div
            ref={barRef}
            onBlur={(e) => {
                if (e.relatedTarget && !barRef.current?.contains(e.relatedTarget as Node)) commit();
            }}
            className="relative shrink-0 border-b border-neutral-800 bg-neutral-950 px-4 py-1.5"
        >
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
                    {suggestions.length > 0 && (
                        <div
                            className="absolute left-0 right-0 top-full z-40 mt-1 rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                            onMouseDown={(e) => e.preventDefault()}
                        >
                            {suggestions.map((s, i) => (
                                <div
                                    key={s.kind + s.key}
                                    onMouseEnter={() => setAt(i)}
                                    onClick={(e) => pick(s, { shift: e.shiftKey, alt: e.altKey })}
                                    className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 ${i === at ? "bg-neutral-800" : ""}`}
                                >
                                    {s.kind === "tag" ? (
                                        <TagChip tag={tagMap.get(Number(s.key)) ?? null} name={s.name} />
                                    ) : (
                                        <span className="flex min-w-0 items-center gap-1.5 text-neutral-200">
                                            {s.kind === "collection" ? (
                                                <FolderAvatar path={s.key === UNSORTED ? null : s.key} />
                                            ) : (
                                                <GaugeIcon />
                                            )}
                                            <span className="truncate">{s.name}</span>
                                        </span>
                                    )}
                                </div>
                            ))}
                            <p className="mt-1 border-t border-neutral-800 px-3 pt-1 text-[11px] text-neutral-500">
                                Space Space adds · Tab next · tags: ⇧ without · ⌥ marked no · ⇧⌥ unanswered · collections: ⇧ all
                                except
                            </p>
                        </div>
                    )}
                    {boxFocused && !text && fresh && canSearch && (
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
                <div className="relative flex shrink-0 items-center gap-0.5">
                    <button
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={() => setMenu(menu === "add" ? null : "add")}
                        title="Add a tag count"
                        className="rounded-md px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                    >
                        +
                    </button>
                    <button
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={() => setMenu(menu === "recent" ? null : "recent")}
                        title="Filters used lately"
                        className="rounded-md px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                    >
                        Recent
                    </button>
                    {menu === "add" && (
                        <div
                            className="absolute right-0 top-full z-40 mt-1 w-72 rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                            onMouseDown={(e) => e.stopPropagation()}
                        >
                            <button
                                onClick={() => {
                                    setMenu(null);
                                    setEditor({ kind: "count", row: activeRow, at: null, from: allCategories[0]?.id ?? "all", op: "<", n: "" });
                                }}
                                className="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-neutral-800"
                            >
                                <span className="text-neutral-200"># Tag count</span>
                                <span className="text-[11px] text-neutral-500">
                                    Files with fewer than, exactly or more than a number of tags: from one category, any tags,
                                    or tags not in a category
                                </span>
                            </button>
                        </div>
                    )}
                    {menu === "recent" && (
                        <div
                            className="absolute right-0 top-full z-40 mt-1 max-h-96 w-96 overflow-y-auto rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                            onMouseDown={(e) => e.stopPropagation()}
                        >
                            {recent.length === 0 && <p className="px-3 py-2 text-neutral-500">No filters used yet.</p>}
                            {recent.map((r) => {
                                const rr = filterRows(r.tree);
                                if (!rr) return null;
                                return (
                                    <div
                                        key={r.id}
                                        role="button"
                                        onClick={() => {
                                            setMenu(null);
                                            setActiveRow(0);
                                            applyFilter(r.tree);
                                        }}
                                        title="Use this filter (in place of the rows now)"
                                        className="flex w-full cursor-pointer flex-col gap-1 px-3 py-1.5 text-left hover:bg-neutral-800"
                                    >
                                        {rr.map((one, i) => (
                                            <span key={i} className="pointer-events-none flex flex-wrap items-center gap-1">
                                                {i > 0 && <span className="text-[10px] font-semibold text-neutral-500">OR</span>}
                                                {one.map((n, k) => renderPiece(n, i, k, true))}
                                            </span>
                                        ))}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>

            {showRows && (
                <div className="mt-1.5 flex flex-col gap-1">
                    {shownRows.map((r, i) => (
                        <div
                            key={i}
                            onClick={(e) => e.target === e.currentTarget && setActiveRow(i)}
                            className={`flex min-h-[1.5rem] flex-wrap items-center gap-1.5 border-l-2 pl-1.5 ${
                                shownRows.length > 1 && i === activeRow
                                    ? "border-neutral-500"
                                    : `border-transparent ${shownRows.length > 1 ? "cursor-pointer" : ""}`
                            }`}
                            title={shownRows.length > 1 && i !== activeRow ? "Click to add pieces to this row" : undefined}
                        >
                            {i === 0 ? selectionPieces : <span className="text-[10px] font-semibold text-neutral-500">OR</span>}
                            {renderRow(r, i)}
                            {i >= rows.length && (
                                <span className="text-[11px] text-neutral-600">add pieces from the box</span>
                            )}
                            {i === rows.length - 1 && lastRowFilled && activeRow < rows.length && (
                                <button
                                    onClick={() => {
                                        setActiveRow(rows.length);
                                        inputRef.current?.focus();
                                    }}
                                    title="Another row: files matching it OR the rows above"
                                    className="rounded-full px-2 py-0.5 text-[11px] text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
                                >
                                    + or
                                </button>
                            )}
                            {i === shownRows.length - 1 && filter && (
                                <button
                                    onClick={() => {
                                        setActiveRow(0);
                                        applyFilter(null);
                                    }}
                                    title="Take off every tag, measurement and tag count (collections and words stay)"
                                    className="rounded-full px-2 py-0.5 text-[11px] text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
                                >
                                    Clear
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {menu === "collections" && (
                <div
                    className="absolute left-4 top-full z-40 mt-1 max-h-80 w-72 overflow-y-auto rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                    onMouseDown={(e) => e.stopPropagation()}
                >
                    <p className="border-b border-neutral-800 px-3 pb-1 text-neutral-400">
                        {allExcept ? "All collections except" : "Collections"}
                    </p>
                    {collectionList.map((p) => (
                        <div key={p} className="flex items-center gap-2 px-3 py-1.5 text-neutral-200 hover:bg-neutral-800">
                            <FolderAvatar path={p === UNSORTED ? null : p} />
                            <span className="min-w-0 flex-1 truncate">{collectionName(p)}</span>
                            <button
                                onClick={() => toggleFolder(p, [p])}
                                title={allExcept ? "Put it back in" : "Take it out"}
                                className="shrink-0 px-1 text-neutral-500 hover:text-neutral-200"
                            >
                                ×
                            </button>
                        </div>
                    ))}
                </div>
            )}

            {editor && (
                <div
                    ref={editorRef}
                    className="absolute left-4 top-full z-40 mt-1 flex flex-col gap-1 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-xs shadow-xl"
                >
                    {editor.kind === "tag" ? (
                        CHIP_STATES.map(({ state, words }) => (
                            <button
                                key={state}
                                autoFocus={editor.state === state}
                                onKeyDown={(e) => {
                                    e.stopPropagation();
                                    if (e.key === "Escape") setEditor(null);
                                }}
                                onClick={() => {
                                    setEditor(null);
                                    putPiece(editor.row, tagNode(editor.id, state), editor.at);
                                }}
                                className={`flex items-center gap-2 rounded px-1 py-1 text-left hover:bg-neutral-800 focus:bg-neutral-800 focus:outline-none ${
                                    editor.state === state ? "ring-1 ring-neutral-600" : ""
                                }`}
                            >
                                <TagChip tag={tagMap.get(editor.id) ?? null} state={state} />
                                <span className="text-neutral-400">{words}</span>
                            </button>
                        ))
                    ) : editor.kind === "measure" ? (
                        <div className="flex items-center gap-1.5">
                            <GaugeIcon />
                            <span className="text-neutral-300">{measurerName(editor.measurer) ?? editor.measurer}</span>
                            <span className="text-neutral-500">between</span>
                            <NumberBox autoFocus value={editor.min} onChange={(min) => setEditor({ ...editor, min })} onKeyDown={onEditorKey} />
                            <span className="text-neutral-500">and</span>
                            <NumberBox value={editor.max} onChange={(max) => setEditor({ ...editor, max })} onKeyDown={onEditorKey} />
                            <span className="text-[11px] text-neutral-500">Space Space or Enter</span>
                        </div>
                    ) : (
                        <div className="flex items-center gap-1.5">
                            <span className="text-[11px] font-semibold text-neutral-400">#</span>
                            <select
                                value={typeof editor.from === "number" ? String(editor.from) : editor.from}
                                onChange={(e) => {
                                    const v = e.target.value;
                                    setEditor({ ...editor, from: v === "all" || v === "uncategorized" ? v : Number(v) });
                                }}
                                onKeyDown={onEditorKey}
                                className="rounded bg-neutral-800 px-1.5 py-0.5 text-neutral-200 outline-none focus:ring-1 focus:ring-neutral-600"
                            >
                                {allCategories.map((c) => (
                                    <option key={c.id} value={c.id}>
                                        {c.icon} {c.name} tags
                                    </option>
                                ))}
                                <option value="all">any tags</option>
                                <option value="uncategorized">tags not in a category</option>
                            </select>
                            <select
                                value={editor.op}
                                onChange={(e) => setEditor({ ...editor, op: e.target.value as "<" | "=" | ">" })}
                                onKeyDown={onEditorKey}
                                className="rounded bg-neutral-800 px-1.5 py-0.5 text-neutral-200 outline-none focus:ring-1 focus:ring-neutral-600"
                            >
                                <option value="<">fewer than</option>
                                <option value="=">exactly</option>
                                <option value=">">more than</option>
                            </select>
                            <NumberBox autoFocus value={editor.n} onChange={(n) => setEditor({ ...editor, n })} onKeyDown={onEditorKey} />
                            <span className="text-[11px] text-neutral-500">Space Space or Enter</span>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

/** Every collection's path, subfolders included (as the selection keeps them). */
function pathsOf(nodes: FolderNode[]): string[] {
    return nodes.flatMap((n) => [n.relativePath, ...pathsOf(n.children)]);
}

/** A collection's picture (the folder icon when it has none, and for
 *  Unsorted or all files: null). */
function FolderAvatar({ path }: { path: string | null }): JSX.Element {
    const [hash, setHash] = useState<string | null>(null);
    useEffect(() => {
        setHash(null);
        if (!path) return;
        let stale = false;
        void window.api
            .getFolder(path)
            .then((f) => !stale && setHash(f?.profile_image_hash ?? null))
            .catch(() => {});
        return () => {
            stale = true;
        };
    }, [path]);
    return hash ? (
        <ThumbnailImage contentHash={hash} className="h-4 w-4 shrink-0 rounded-full" />
    ) : (
        <span className="shrink-0 rounded-full bg-neutral-700">
            <FolderIcon className="m-0.5 h-3 w-3 text-neutral-400" />
        </span>
    );
}

/** A measurement's mark: a small gauge. */
function GaugeIcon(): JSX.Element {
    return (
        <svg
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            className="h-3.5 w-3.5 shrink-0 text-sky-300"
        >
            <path d="M3.5 14a6.5 6.5 0 1 1 13 0" />
            <path d="M10 14l3-4.5" />
        </svg>
    );
}

function NumberBox({
    value,
    onChange,
    onKeyDown,
    autoFocus,
}: {
    value: string;
    onChange: (v: string) => void;
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
    autoFocus?: boolean;
}): JSX.Element {
    return (
        <input
            autoFocus={autoFocus}
            inputMode="decimal"
            value={value}
            placeholder="any"
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            className="w-20 rounded bg-neutral-800 px-1.5 py-0.5 tabular-nums text-neutral-200 outline-none focus:ring-1 focus:ring-neutral-600"
        />
    );
}

/** A piece's ×. */
function X({ onClick }: { onClick: () => void }): JSX.Element {
    return (
        <span
            role="button"
            title="Remove"
            onClick={(e) => {
                e.stopPropagation();
                onClick();
            }}
            className="-mr-0.5 shrink-0 cursor-pointer px-0.5 opacity-50 hover:opacity-100"
        >
            ×
        </span>
    );
}

/** An applied piece that isn't a tag: a click opens it, × takes it off. */
function Pill({
    children,
    icon,
    onClick,
    onRemove,
    dim,
    broken,
    title,
}: {
    children: React.ReactNode;
    icon?: React.ReactNode;
    onClick?: () => void;
    onRemove?: () => void;
    dim?: boolean;
    broken?: boolean;
    title?: string;
}): JSX.Element {
    return (
        <span
            title={title}
            className={`flex max-w-sm items-center gap-1 rounded-full py-0.5 pl-1.5 text-xs ${onRemove ? "pr-1" : "pr-2"} ${
                broken ? "bg-red-950 text-red-300 ring-1 ring-red-500" : "bg-neutral-800 text-neutral-200"
            } ${dim ? "opacity-40" : ""}`}
        >
            {icon}
            <button onClick={onClick} disabled={!onClick} className="min-w-0 truncate text-left disabled:cursor-default">
                {children}
            </button>
            {onRemove && <X onClick={onRemove} />}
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
