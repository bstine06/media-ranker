import { useTags } from "@renderer/contexts/TagsContext";
import { typedTagName } from "@renderer/lib/tagName";
import { DbTag } from "@renderer/shared/types/types";
import { useEffect, useMemo, useState } from "react";
import { searchTags } from "@renderer/lib/tagSearch";
import { notePick, pickWeights } from "@renderer/lib/pickWeights";
import { useFolders } from "@renderer/contexts/FolderContext";

// The "Add tag…" box with its suggestion dropdown, shared by the tag panels.
// Picking a suggestion calls onPick; Enter with nothing highlighted calls
// onCreate with the typed text. The box clears once either one finishes.
export function TagInput({
    exclude,
    onPick,
    onCreate,
    className,
    placeholder = "Add tag…",
    danger = false,
    autoFocus = false,
}: {
    exclude: DbTag[]; // tags left out of the suggestions (already applied)
    onPick: (name: string) => unknown;
    onCreate: (name: string) => unknown;
    className: string; // wrapper padding; the dropdown lines up with px-3
    placeholder?: string;
    /** Red edge: what's entered becomes a no. */
    danger?: boolean;
    /** Put the cursor in the box when it appears. */
    autoFocus?: boolean;
}): JSX.Element {
    const { allTags } = useTags();
    const { rootPath } = useFolders();
    const [input, setInput] = useState("");
    const [focused, setFocused] = useState(false);
    const [highlightedIndex, setHighlightedIndex] = useState(0);

    const filtered = useMemo(() => {
        if (!input.trim()) return [];

        // What's picked in tag boxes more often comes higher (lib/pickWeights).
        const w = pickWeights("tagging", rootPath);
        return searchTags(
            input.trim(),
            allTags.filter((t) => !exclude.some((e) => e.id === t.id)),
            8,
            (t) => w[`tag:${t.id}`] ?? 0,
        );
    }, [input, allTags, exclude, rootPath]);

    useEffect(() => setHighlightedIndex(0), [input]);

    const pick = async (name: string): Promise<void> => {
        const tag = allTags.find((t) => t.name === name);
        if (tag) notePick("tagging", rootPath, `tag:${tag.id}`);
        await onPick(name);
        setInput("");
    };

    const create = async (name: string): Promise<void> => {
        await onCreate(name);
        setInput("");
    };

    // While focused, take arrows, Escape and Space before the views'
    // own hotkeys see them.
    useEffect(() => {
        if (!focused) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "ArrowDown") {
                e.preventDefault();
                e.stopPropagation();
                setHighlightedIndex((i) => Math.min(i + 1, filtered.length - 1));
            }
            if (e.key === "ArrowUp") {
                e.preventDefault();
                e.stopPropagation();
                setHighlightedIndex((i) => Math.max(i - 1, -1));
            }
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setFocused(false);
            }
            if (e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                setInput((i) => i + " ");
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [focused, filtered.length]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
            }
        };
        window.addEventListener("keydown", onKey, { capture: true });
        return () => window.removeEventListener("keydown", onKey, { capture: true });
    }, []);

    return (
        <div className={`${className} relative`}>
            <input
                value={input}
                onChange={(e) => setInput(typedTagName(e.target.value))}
                onFocus={() => setFocused(true)}
                onBlur={() => setTimeout(() => setFocused(false), 120)}
                onKeyDown={(e) => {
                    if (e.key === "Enter") {
                        if (filtered[highlightedIndex]) {
                            pick(filtered[highlightedIndex].name);
                        } else if (input.trim()) {
                            create(input.trim());
                        }
                    }
                }}
                placeholder={placeholder}
                autoFocus={autoFocus}
                className={`w-full px-2 py-1.5 text-xs bg-neutral-950 border rounded-md text-neutral-200 ${
                    danger ? "border-red-900/80 placeholder-red-300/40" : "border-neutral-700"
                }`}
            />

            {focused && filtered.length > 0 && (
                <div className="absolute left-3 right-3 top-full mt-1 bg-neutral-950 border border-neutral-700 rounded-md shadow-xl z-20 overflow-hidden">
                    {filtered.map((tag, i) => (
                        <button
                            key={tag.id}
                            onMouseDown={() => pick(tag.name)}
                            onMouseEnter={() => setHighlightedIndex(i)}
                            className={`w-full text-left px-2 py-1.5 text-xs flex items-center gap-2
                                ${i === highlightedIndex ? "bg-neutral-800" : "hover:bg-neutral-900"}`}
                        >
                            {tag.category?.icon && (
                                <span style={{ color: tag.category.color }}>
                                    {tag.category.icon}
                                </span>
                            )}
                            {tag.name}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
