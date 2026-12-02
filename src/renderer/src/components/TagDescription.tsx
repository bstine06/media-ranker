import { useEffect, useState } from "react";
import { useTags } from "@renderer/contexts/TagsContext";

// A tag's description for the Model: the same value in Tag Manager and in
// the Model view. Saved on Enter or leaving the box; Esc puts it back.

export function TagDescription({ tagId, compact = false }: { tagId: number; compact?: boolean }): JSX.Element {
    const { tagMap, setTagDescription } = useTags();
    const saved = tagMap.get(tagId)?.description ?? "";
    const [text, setText] = useState(saved);
    useEffect(() => setText(saved), [saved]);
    const save = () => {
        if (text.trim() !== saved) void setTagDescription(tagId, text);
    };
    return (
        <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                else if (e.key === "Escape") {
                    setText(saved);
                    // Blur after the reset, so nothing is saved.
                    setTimeout(() => (e.target as HTMLInputElement).blur());
                }
            }}
            maxLength={300}
            placeholder={compact ? "Add a description…" : "e.g. explosion, fireball, blast"}
            className={`w-full rounded-md border border-neutral-700 bg-neutral-950 text-neutral-200 placeholder-neutral-600 ${
                compact ? "px-2 py-1 text-xs" : "px-2 py-1.5 text-xs"
            }`}
        />
    );
}
