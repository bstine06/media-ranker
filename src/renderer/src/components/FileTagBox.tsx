import { TagChip } from "./TagChip";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTags } from "@renderer/contexts/TagsContext";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useTagPointer } from "@renderer/contexts/TagPointerContext";
import { searchTags } from "@renderer/lib/tagSearch";
import { typedTagName } from "@renderer/lib/tagName";
import { noteRecentTag, onRecentTags, recentTagIds } from "@renderer/lib/recentTags";
import { notePick, pickWeights } from "@renderer/lib/pickWeights";
import type { DbTag, DbTagWithCategory, FileNo } from "@renderer/shared/types/types";

// The file view's tag box, there while the tag pointer is put away (H): the
// pointer's search, and a tag picked goes straight on the file. Tab focuses
// it; nothing typed, it lists the tags used lately. In it: Tab / ↓ next,
// Shift+Tab / ↑ back, two spaces in a row or Enter put the highlighted one
// on, Esc leaves. A tag the file has shows ✓ and does nothing (× on its pill
// takes it off); one it's marked no for shows a red "no". No tag of that
// name: the last row makes it.

const RECENT_SHOWN = 8;

type Row = { kind: "tag"; tag: DbTagWithCategory } | { kind: "make"; name: string };

export function FileTagBox({
    applied,
    noes,
    onAdd,
}: {
    /** The file's tags (own and inherited). */
    applied: DbTag[];
    /** The file's firm noes (own and from the folder). */
    noes: FileNo[];
    /** Puts a tag on the file by name (making it if there's none); the
     *  file's tags after. */
    onAdd: (name: string) => Promise<DbTag[] | undefined>;
}): JSX.Element {
    const { allTags, tagMap } = useTags();
    const { rootPath } = useFolders();
    const { registerTagBox } = useTagPointer();
    const inputRef = useRef<HTMLInputElement>(null);
    const [query, setQuery] = useState("");
    const [focused, setFocused] = useState(false);
    const [highlight, setHighlight] = useState(0);
    const [recentSeq, setRecentSeq] = useState(0);

    useEffect(() => registerTagBox(() => inputRef.current?.focus()), [registerTagBox]);
    useEffect(() => onRecentTags(() => setRecentSeq((n) => n + 1)), []);

    const searched = query.trim();
    const rows = useMemo<Row[]>(() => {
        if (!searched) {
            return recentTagIds(rootPath)
                .map((id) => tagMap.get(id))
                .filter((t): t is DbTagWithCategory => !!t)
                .slice(0, RECENT_SHOWN)
                .map((tag) => ({ kind: "tag", tag }));
        }
        // What's picked here more often comes higher (lib/pickWeights).
        const w = pickWeights("tagging", rootPath);
        const out: Row[] = searchTags(searched, allTags, 8, (t) => w[`tag:${t.id}`] ?? 0).map((tag) => ({
            kind: "tag",
            tag,
        }));
        const name = searched.replace(/\s+/g, " ").toLowerCase();
        if (!allTags.some((t) => t.name === name)) out.push({ kind: "make", name });
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [searched, allTags, tagMap, rootPath, recentSeq]);
    useEffect(() => setHighlight(0), [searched]);

    const has = (id: number) => applied.some((t) => t.id === id);
    const apply = async (row: Row | undefined) => {
        if (!row) return;
        if (row.kind === "tag" && has(row.tag.id)) return;
        // Picked from a search (not the recent list): it counts for the order.
        const fromSearch = !!searched;
        const name = row.kind === "tag" ? row.tag.name : row.name;
        setQuery("");
        setHighlight(0);
        const after = await onAdd(name);
        const tag = after?.find((t) => t.name === name);
        if (!tag) return;
        noteRecentTag(rootPath, tag.id);
        if (fromSearch) notePick("tagging", rootPath, `tag:${tag.id}`);
    };
    const step = (by: 1 | -1) => setHighlight((i) => (rows.length ? (i + by + rows.length) % rows.length : 0));

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === "Tab" || e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            step(e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 1);
        } else if (e.key === "Enter") {
            e.preventDefault();
            void apply(rows[highlight]);
        } else if (e.code === "Space") {
            // A space types; a second one right after it puts the
            // highlighted tag on (nothing typed: the highlighted recent one).
            e.preventDefault();
            if (e.repeat) return;
            if (query.endsWith(" ")) void apply(rows[highlight]);
            else setQuery((q) => `${q} `);
        } else if (e.key === "Escape") {
            // Out of the box, and not on to the view (it would close).
            e.preventDefault();
            e.stopPropagation();
            setQuery("");
            inputRef.current?.blur();
        }
    };

    return (
        <div className="relative px-3 pb-2">
            <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(typedTagName(e.target.value).toLowerCase())}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onKeyDown={onKeyDown}
                placeholder="Add tag… (Tab)"
                spellCheck={false}
                className="w-full rounded-md border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-xs text-neutral-100 placeholder:text-neutral-600 focus:border-neutral-500 focus:outline-none"
            />
            {focused && (rows.length > 0 || !searched) && (
                <div className="absolute left-3 right-3 top-full z-30 mt-1 overflow-hidden rounded-md border border-neutral-700 bg-neutral-950/95 text-xs shadow-xl backdrop-blur">
                    {!searched && (
                        <div className="px-3 pb-1 pt-1.5 text-[10px] uppercase tracking-wider text-neutral-600">
                            {rows.length > 0 ? "Recent" : "No recent tags yet"}
                        </div>
                    )}
                    {rows.map((row, i) => {
                        const on = row.kind === "tag" && has(row.tag.id);
                        const no = row.kind === "tag" && !on && noes.some((n) => n.id === row.tag.id);
                        return (
                            <button
                                key={row.kind === "tag" ? row.tag.id : "make"}
                                // Keeps the focus in the box.
                                onMouseDown={(e) => {
                                    e.preventDefault();
                                    void apply(row);
                                }}
                                onMouseEnter={() => setHighlight(i)}
                                title={on ? "Already on this file" : no ? "Marked no on this file" : undefined}
                                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${
                                    row.kind === "make" && i > 0 ? "border-t border-neutral-800" : ""
                                } ${i === highlight ? "bg-neutral-800 text-white" : on ? "text-neutral-500" : "text-neutral-300"}`}
                            >
                                {row.kind === "tag" ? (
                                    <>
                                        <span className="min-w-0 flex-1">
                                            <TagChip tag={row.tag} className={on ? "opacity-50" : ""} />
                                        </span>
                                        {on && <span className="text-neutral-400">✓</span>}
                                        {no && <span className="text-[10px] font-semibold text-red-400">no</span>}
                                    </>
                                ) : (
                                    <>
                                        <span className="w-3 text-center">+</span>
                                        Make tag “{row.name}”
                                    </>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
