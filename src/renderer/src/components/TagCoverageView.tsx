import { CoverageBar } from "./CoverageBar";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
    DbFile,
    DbTagWithCategory,
    FilterNode,
    TagCoverage,
    TagCoverageRaw,
    View,
} from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useFolders } from "@renderer/contexts/FolderContext";
import { filterKey } from "@renderer/lib/tagFilters";
import { ScopeSummary } from "./ScopeSummary";
import { TagRef } from "./InlineRefs";
import { inTagPointer } from "@renderer/contexts/TagPointerContext";
import { PendingState, usePendingChange } from "@renderer/contexts/PendingChangeContext";

// Tag coverage: how much of the library has been checked for each tag.
// A file is checked for a tag when it has an answer: a yes (has the tag) or
// a firm no (taken off or marked no, a pass no, or ruled out by its
// folder). Sweep time on screen is kept in the database but doesn't count:
// it's a guess, not an answer. Share = checked ÷ library files.


/** A set of files coverage can be limited to (null: the whole library). */
export type CoverageScope = { folderPrefixes: string[] | null; filter: FilterNode | null } | null;

/** Coverage for every tag, over the library or a scope. Read while
 *  `active` (and again when the tags or the scope change). Null until the
 *  first read. */
export function useTagCoverage(active: boolean, scope: CoverageScope = null): TagCoverage | null {
    // Any change (here or in another view, an undo) can move the numbers.
    const dataVersion = useDataVersion();
    const { allTags } = useTags();
    const [raw, setRaw] = useState<TagCoverageRaw | null>(null);
    const scopeKey = scope
        ? JSON.stringify([scope.folderPrefixes, filterKey(scope.filter)])
        : "";
    const scopeRef = useRef(scope);
    scopeRef.current = scope;
    useEffect(() => {
        if (!active) return;
        let gone = false;
        const sc = scopeRef.current;
        setRaw(null);
        window.api
            .getTagCoverage(sc?.folderPrefixes ?? null, sc?.filter ?? null)
            .then((c) => {
                if (!gone) setRaw(c);
            })
            .catch(() => {});
        return () => {
            gone = true;
        };
    }, [active, allTags, scopeKey, dataVersion]);
    return useMemo(() => {
        if (!raw) return null;
        return {
            files: raw.files,
            tags: raw.tags.map((t) => ({
                tagId: t.tagId,
                yes: t.yes,
                firmNo: t.firmNo,
                no: t.firmNo,
                conflicts: t.conflicts,
            })),
        };
    }, [raw]);
}

/** Whole percent, rounded down so it never says 100% before it is; a
 *  little coverage shows as "<1%" rather than 0%. */
function pctText(checked: number, files: number): string {
    if (files === 0) return "0%";
    const p = (checked / files) * 100;
    if (p > 0 && p < 1) return "<1%";
    return `${Math.floor(p)}%`;
}

const num = (n: number) => n.toLocaleString();

// ─── In the tag editor ────────────────────────────────────────────────────────

export function TagCoverageSummary({
    tagId,
    coverage,
}: {
    tagId: number;
    coverage: TagCoverage | null;
}) {
    const row = coverage?.tags.find((r) => r.tagId === tagId);
    return (
        <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
                Coverage
            </label>
            {!coverage || !row ? (
                <p className="text-[11px] text-neutral-600">…</p>
            ) : (
                <>
                    <div className="flex items-center gap-3">
                        <CoverageBar yes={row.yes} no={row.no} total={coverage.files} className="flex-1" />
                        <span className="text-sm text-neutral-200 tabular-nums">
                            {pctText(row.yes + row.no, coverage.files)} checked
                        </span>
                    </div>
                    <p className="text-[11px] text-neutral-500 tabular-nums">
                        {num(row.yes)} tagged · {num(row.no)} no ·{" "}
                        {num(Math.max(0, coverage.files - row.yes - row.no))} not checked yet
                    </p>
                </>
            )}
        </div>
    );
}

// ─── The Coverage tab ─────────────────────────────────────────────────────────

type Row = {
    tag: DbTagWithCategory;
    yes: number;
    firmNo: number;
    /** yes + firmNo */
    checked: number;
    /** Files where a no and a yes disagree. */
    conflicts: number;
};

type SortBy = "checked" | "yes" | "firmNo" | "left";

const GRID =
    "grid grid-cols-[minmax(8rem,14rem)_minmax(6rem,1fr)_3rem_4.5rem_4rem_7rem] items-center gap-x-4";

export default function TagCoverageView({
    coverage: libraryCoverage,
    onEditTag,
    onPassTag,
    active,
    setView,
}: {
    /** The whole library's coverage (the Selection view reads its own). */
    coverage: TagCoverage | null;
    onEditTag: (tagId: number) => void;
    onPassTag: (tagId: number) => void;
    active: boolean;
    setView: (view: View) => void;
}) {
    const { allTags, activeFilter, loadedFeed, filter } = useTags();
    const { folderPrefixes } = useFolders();
    const { coverageScope, setCoverageScope } = useSettings();
    // Selection = the current folders + tag filter. With neither, it's the
    // whole library, so the switch is off and Library shows.
    const hasSelection = folderPrefixes != null || activeFilter != null;
    const bySelection = coverageScope === "selection" && hasSelection;
    const selectionCoverage = useTagCoverage(
        bySelection,
        bySelection ? { folderPrefixes, filter: activeFilter } : null,
    );
    const coverage = bySelection ? selectionCoverage : libraryCoverage;
    const feedName =
        loadedFeed && filterKey(loadedFeed.tree) === filterKey(filter) ? loadedFeed.name : null;
    // Sorted by a column (% checked, lowest first, to begin with); clicking
    // it again flips it.
    const [sort, setSort] = useState<{ by: SortBy; lowestFirst: boolean }>({ by: "checked", lowestFirst: true });
    const sortBy = (by: SortBy) =>
        setSort((x) =>
            x.by === by
                ? { by, lowestFirst: !x.lowestFirst }
                : { by, lowestFirst: by === "checked" || by === "yes" },
        );
    const noFirst = sort.by === "firmNo";
    const arrow = (by: SortBy) => (sort.by === by ? (sort.lowestFirst ? " ↑" : " ↓") : "");
    const head = (by: SortBy, label: string, title: string, className = "text-right") => (
        <button
            onClick={() => sortBy(by)}
            title={title}
            className={`whitespace-nowrap uppercase tracking-wider transition-colors hover:text-neutral-200 ${className} ${
                sort.by === by ? "text-neutral-300" : ""
            }`}
        >
            {label}
            {arrow(by)}
        </button>
    );
    // The row whose menu is open.
    const [menuFor, setMenuFor] = useState<number | null>(null);
    // The tag whose conflicts are listed, and a file opened from the list.
    const { showList } = usePendingChange();
    // A tag's conflicts, listed in the side dock (live; fixed files drop
    // off). Clicking one opens it.
    const showConflicts = async (tag: DbTagWithCategory) => {
        const scope = bySelection ? { folderPrefixes, filter: activeFilter } : null;
        const load = async (): Promise<PendingState> => {
            const files = await window.api
                .getConflictFiles(tag.id, scope?.folderPrefixes ?? null, scope?.filter ?? null)
                .catch(() => [] as (DbFile & { reason: string })[]);
            return {
                items: files.map((f) => ({ fileId: f.id, detail: f.reason })),
                lines: [
                    "A no and a yes disagree on these files (moved in outside the app). Fix it by moving the file or changing its folder's tags.",
                ],
            };
        };
        showList({
            title: (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                    Conflicts for <TagRef name={tag.name} />
                </span>
            ),
            message: null,
            dockTitle: `Conflicts for "${tag.name}"`,
            initial: await load(),
            load,
            emptyText: "No conflicts left.",
        });
    };

    const files = coverage?.files ?? 0;

    const { swept, off, total } = useMemo(() => {
        const byId = new Map((coverage?.tags ?? []).map((r) => [r.tagId, r]));
        const rows: Row[] = allTags.map((tag) => {
            const r = byId.get(tag.id);
            const yes = r?.yes ?? 0;
            const firmNo = r?.firmNo ?? 0;
            return {
                tag,
                yes,
                firmNo,
                checked: yes + firmNo,
                conflicts: r?.conflicts ?? 0,
            };
        });
        const dir = sort.lowestFirst ? 1 : -1;
        // (What's left is what isn't checked.)
        const of = (r: Row) => (sort.by === "left" ? -r.checked : r[sort.by]);
        rows.sort((a, b) => dir * (of(a) - of(b)) || a.tag.name.localeCompare(b.tag.name));
        const swept = rows.filter((r) => inTagPointer(r.tag));
        const off = rows.filter((r) => !inTagPointer(r.tag));
        // Total: every checked file/tag pair over every pair, tag pointer
        // tags only (the average of their shares).
        const checked = swept.reduce((s, r) => s + r.checked, 0);
        const yes = swept.reduce((s, r) => s + r.yes, 0);
        const pairs = swept.length * files;
        return { swept, off, total: { checked, yes, pairs } };
    }, [allTags, coverage, sort, files]);

    const scopeSwitch = (
        <div className="flex items-center gap-1 rounded-md bg-neutral-900 p-0.5">
            {(["library", "selection"] as const).map((sc) => {
                const on = sc === "selection" ? bySelection : !bySelection;
                const disabled = sc === "selection" && !hasSelection;
                return (
                    <button
                        key={sc}
                        disabled={disabled}
                        onClick={() => setCoverageScope(sc)}
                        title={
                            disabled
                                ? "Select collections or turn on a tag filter to see coverage for them"
                                : undefined
                        }
                        className={`rounded px-2.5 py-0.5 text-xs font-medium transition-colors ${
                            on
                                ? "bg-neutral-700 text-neutral-100"
                                : disabled
                                  ? "cursor-default text-neutral-700"
                                  : "text-neutral-500 hover:text-neutral-300"
                        }`}
                    >
                        {sc === "library" ? "Library" : "Selection"}
                    </button>
                );
            })}
        </div>
    );

    if (!coverage) {
        return (
            <div className="flex flex-1 flex-col">
                <div className="px-5 pt-4">{scopeSwitch}</div>
                <div className="p-5 text-sm text-neutral-600">Counting…</div>
            </div>
        );
    }

    const renderRow = (r: Row) => (
        <CoverageRow
            key={r.tag.id}
            row={r}
            files={files}
            noFirst={noFirst}
            menuOpen={menuFor === r.tag.id}
            onToggleMenu={() => setMenuFor((m) => (m === r.tag.id ? null : r.tag.id))}
            onCloseMenu={() => setMenuFor(null)}
            onEdit={() => {
                setMenuFor(null);
                onEditTag(r.tag.id);
            }}
            onPass={() => {
                setMenuFor(null);
                onPassTag(r.tag.id);
            }}
            onConflicts={() => {
                setMenuFor(null);
                void showConflicts(r.tag);
            }}
        />
    );

    return (
        <div className="flex flex-1 flex-col overflow-y-auto">
            <div className="px-5 pt-4 pb-4 border-b border-neutral-800">
                <div className="mb-3">{scopeSwitch}</div>
                {bySelection && (
                    <div className="mb-3">
                        <ScopeSummary
                            folderPrefixes={folderPrefixes}
                            filter={activeFilter}
                            feedName={feedName}
                            files={files}
                        />
                    </div>
                )}
                <div className="flex items-baseline justify-between gap-4">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-neutral-500">
                        {bySelection ? "Selection coverage" : "Library coverage"}
                    </span>
                    <span className="text-2xl font-semibold text-neutral-100 tabular-nums">
                        {pctText(total.checked, total.pairs)}
                    </span>
                </div>
                <CoverageBar
                    yes={total.yes}
                    no={total.checked - total.yes}
                    total={total.pairs}
                    title={`${num(total.yes)} tagged · ${num(total.checked - total.yes)} no · ${num(total.pairs - total.checked)} not checked yet`}
                    className="mt-2 h-2"
                />
                <p className="mt-2 text-[11px] text-neutral-600 tabular-nums">
                    {num(swept.length)} tag{swept.length === 1 ? "" : "s"} in the tag pointer ×{" "}
                    {num(files)} file{files === 1 ? "" : "s"}
                </p>
            </div>

            <div className="px-3 py-2">
                <div
                    className={`${GRID} px-2 py-1.5 text-[10px] uppercase tracking-wider text-neutral-600`}
                >
                    <span>Tag</span>
                    <span className="flex items-center gap-3">
                        Checked
                    </span>
                    {head("checked", "%", "Sort by % checked (a yes or a firm no)")}
                    {head("yes", "Tagged", "Sort by files that have the tag")}
                    {head("firmNo", "No", "Sort by firm noes: the tag was taken off or marked no, stepped past in a pass, or not allowed in the folder")}
                    {head("left", "Not checked", "Sort by files with no answer")}
                </div>

                {swept.length === 0 && (
                    <p className="px-2 py-2 text-xs text-neutral-600">No tags are on in the tag pointer.</p>
                )}
                {swept.map(renderRow)}

                {off.length > 0 && (
                    <>
                        <div className="mt-5 px-2 pb-1 flex items-baseline gap-2 border-b border-neutral-800">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                                Off in the tag pointer
                            </span>
                            <span className="text-[11px] text-neutral-600">
                                Not counted in the library total
                            </span>
                        </div>
                        <div className="mt-1">{off.map(renderRow)}</div>
                    </>
                )}
            </div>
        </div>
    );
}

function CoverageRow({
    row,
    files,
    noFirst,
    menuOpen,
    onToggleMenu,
    onCloseMenu,
    onEdit,
    onPass,
    onConflicts,
}: {
    row: Row;
    files: number;
    /** Sorted by no: the red on the left. */
    noFirst: boolean;
    menuOpen: boolean;
    onToggleMenu: () => void;
    onCloseMenu: () => void;
    onEdit: () => void;
    onPass: () => void;
    onConflicts: () => void;
}) {
    const ref = useRef<HTMLDivElement>(null);

    // Open menu: a click elsewhere or Escape closes it.
    useEffect(() => {
        if (!menuOpen) return;
        const onDown = (e: MouseEvent) => {
            if (!ref.current?.contains(e.target as Node)) onCloseMenu();
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.stopPropagation();
                onCloseMenu();
            }
        };
        document.addEventListener("mousedown", onDown);
        window.addEventListener("keydown", onKey, true);
        return () => {
            document.removeEventListener("mousedown", onDown);
            window.removeEventListener("keydown", onKey, true);
        };
    }, [menuOpen, onCloseMenu]);

    const { tag, yes, firmNo, checked, conflicts } = row;
    const color = tag.category?.color ?? "#888";
    return (
        <div ref={ref} className="relative">
            <button
                onClick={onToggleMenu}
                className={`${GRID} w-full px-2 py-1 rounded-md text-left text-xs transition-colors ${
                    menuOpen ? "bg-neutral-800" : "hover:bg-neutral-900"
                }`}
            >
                <span className="flex items-center gap-2 min-w-0 text-neutral-300">
                    <span className="text-[10px] leading-none flex-shrink-0" style={{ color }}>
                        {tag.category?.icon ?? "●"}
                    </span>
                    <span className="truncate">{tag.name}</span>
                    {conflicts > 0 && (
                        <span
                            role="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onConflicts();
                            }}
                            title="A no and a yes disagree on these files: click to see them"
                            className="flex-shrink-0 rounded-full bg-red-950/70 px-1.5 text-[10px] text-red-300 hover:bg-red-900/70 tabular-nums"
                        >
                            {num(conflicts)} conflict{conflicts === 1 ? "" : "s"}
                        </span>
                    )}
                </span>
                <CoverageBar yes={yes} no={firmNo} total={files} noFirst={noFirst} />
                <span className="text-right text-neutral-200 tabular-nums">
                    {pctText(checked, files)}
                </span>
                <span className="text-right text-neutral-500 tabular-nums">{num(yes)}</span>
                <span className="text-right text-neutral-500 tabular-nums">{num(firmNo)}</span>
                <span className="text-right text-neutral-500 tabular-nums">
                    {num(Math.max(0, files - checked))}
                </span>
            </button>
            {menuOpen && (
                <div className="absolute left-8 top-full z-20 mt-0.5 flex flex-col rounded-md border border-neutral-700 bg-neutral-900 py-1 shadow-xl">
                    <button
                        onClick={onEdit}
                        className="px-3 py-1 text-left text-xs text-neutral-300 hover:bg-neutral-800 transition-colors"
                    >
                        Edit tag
                    </button>
                    <button
                        onClick={onPass}
                        className="px-3 py-1 text-left text-xs text-neutral-300 hover:bg-neutral-800 transition-colors"
                    >
                        Pass with this tag
                    </button>
                    {conflicts > 0 && (
                        <button
                            onClick={onConflicts}
                            className="px-3 py-1 text-left text-xs text-red-300 hover:bg-neutral-800 transition-colors"
                        >
                            Show {num(conflicts)} conflict{conflicts === 1 ? "" : "s"}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
