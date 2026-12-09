import { useMemo, useRef, useState, useEffect } from "react";
import { useTags } from "@renderer/contexts/TagsContext";
import { searchTags } from "@renderer/lib/tagSearch";
import { notePick, pickWeights } from "@renderer/lib/pickWeights";
import { useFolders } from "@renderer/contexts/FolderContext";
import { TagChip } from "./TagChip";

// Tag Manager's search: finds a tag and opens it (the editor on the right,
// its category opened in the list, scrolled to). No match: "Make tag" makes
// it, uncategorized, and opens it. The same keys as every tag search: the
// first suggestion is picked from the start; Tab / ⇧Tab move; Space Space or
// Enter takes it; Esc clears, then leaves.

/** Two Spaces this close together take the suggestion picked. */
const DOUBLE_SPACE_MS = 500;

type Row = { kind: "tag"; id: number } | { kind: "make"; name: string };

export default function TagManagerSearch({ onOpen }: { onOpen: (tagId: number) => void }): JSX.Element {
    const { allTags, tagMap, refreshTags } = useTags();
    const { rootPath } = useFolders();
    const [text, setText] = useState("");
    const [at, setAt] = useState(0);
    const [focused, setFocused] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const lastSpace = useRef(0);

    const q = text.trim().replace(/\s+/g, " ").toLowerCase();
    const rows = useMemo<Row[]>(() => {
        if (!q) return [];
        // What's picked more often here comes higher (lib/pickWeights).
        const w = pickWeights("managing", rootPath);
        const out: Row[] = searchTags(q, allTags, 8, (t) => w[`tag:${t.id}`] ?? 0).map((t) => ({ kind: "tag", id: t.id }));
        if (!allTags.some((t) => t.name === q)) out.push({ kind: "make", name: q });
        return out;
    }, [q, allTags, rootPath]);
    useEffect(() => setAt(0), [q]);

    // A tag just made opens once it's in the list.
    const [opening, setOpening] = useState<number | null>(null);
    useEffect(() => {
        if (opening == null || !tagMap.has(opening)) return;
        onOpen(opening);
        setOpening(null);
    }, [opening, tagMap, onOpen]);

    const take = async (row: Row) => {
        setText("");
        inputRef.current?.blur();
        if (row.kind === "tag") {
            notePick("managing", rootPath, `tag:${row.id}`);
            onOpen(row.id);
        } else {
            const made = await window.api.createTag(row.name, null);
            notePick("managing", rootPath, `tag:${made.id}`);
            await refreshTags();
            setOpening(made.id);
        }
    };

    const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === "Tab" && rows.length > 0) {
            e.preventDefault();
            setAt((i) => (e.shiftKey ? Math.max(0, i - 1) : Math.min(rows.length - 1, i + 1)));
        } else if (e.code === "Space" && rows[at]) {
            const now = Date.now();
            if (now - lastSpace.current < DOUBLE_SPACE_MS) {
                e.preventDefault();
                lastSpace.current = 0;
                void take(rows[at]);
            } else lastSpace.current = now;
        } else if (e.key === "Enter" && rows[at]) {
            e.preventDefault();
            void take(rows[at]);
        } else if (e.key === "Escape") {
            e.preventDefault();
            if (text) setText("");
            else inputRef.current?.blur();
        }
    };

    return (
        <div className="relative px-2 pt-2">
            <input
                ref={inputRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onKeyDown={onKey}
                placeholder="Find a tag…"
                className="w-full rounded-md border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-xs text-neutral-100 placeholder:text-neutral-600 focus:border-neutral-500 focus:outline-none"
            />
            {focused && rows.length > 0 && (
                <div
                    className="absolute left-2 right-2 top-full z-30 mt-1 overflow-hidden rounded-md border border-neutral-700 bg-neutral-950/95 py-1 text-xs shadow-xl backdrop-blur"
                    // Keeps the focus in the box.
                    onMouseDown={(e) => e.preventDefault()}
                >
                    {rows.map((row, i) => (
                        <button
                            key={row.kind === "tag" ? row.id : "make"}
                            onClick={() => void take(row)}
                            onMouseEnter={() => setAt(i)}
                            className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${
                                row.kind === "make" && i > 0 ? "border-t border-neutral-800" : ""
                            } ${i === at ? "bg-neutral-800 text-white" : "text-neutral-300"}`}
                        >
                            {row.kind === "tag" ? (
                                <TagChip tag={tagMap.get(row.id) ?? null} />
                            ) : (
                                <>
                                    <span className="w-3 text-center">+</span>
                                    Make tag “{row.name}”
                                </>
                            )}
                        </button>
                    ))}
                    <p className="mt-1 border-t border-neutral-800 px-3 pt-1 text-[11px] text-neutral-500">
                        Space Space or Enter opens · Tab next · ⇧Tab back
                    </p>
                </div>
            )}
        </div>
    );
}
