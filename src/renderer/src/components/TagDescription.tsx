import { useEffect, useState } from "react";
import { useTags } from "@renderer/contexts/TagsContext";
import { TagPill } from "./TagPill";

// A tag's description for the Model: the same value in Tag Manager and in
// the Model view. Saved on Enter or leaving the box; Esc puts it back.
// Empty, the tag's name stands in (shown greyed in the box). The switch
// turns it off: the text is kept, but the Model gets nothing for the tag
// (no hint when learning, no guesses under its pill in Browse search).
//
// It reads as the end of a sentence ("Files tagged [beach] show: …"), the
// way the Model reads it ("this is a photo of …"). Capped well inside the
// text encoder's 64 tokens. Words like "no" or "without" get a quiet note:
// the encoder tends to read past them, so the result is the opposite.

export const DESCRIPTION_MAX = 120;

const HELP =
    'A short caption, like "a sandy beach with ocean waves". Plain phrases work best: ' +
    'no lists, no "not" or "without", only what can be seen.';

const OFF_HELP =
    "On: the Model uses this to guess which files fit the tag, and Browse search shows those guesses " +
    "under a tag pill. Off: for tags that can't be seen in a picture (like 'favourite' or 'to print'), " +
    "where guesses would be noise. The text is kept.";

const NEGATION = /\b(?:no|not|without|except|excluding|never)\b|\b\w+n['’]t\b/i;

export function TagDescription({ tagId, compact = false }: { tagId: number; compact?: boolean }): JSX.Element {
    const { tagMap, setTagDescription, setTagDescriptionOff } = useTags();
    const tag = tagMap.get(tagId);
    const off = !!tag?.description_off;
    const saved = tag?.description ?? "";
    const [text, setText] = useState(saved);
    const [focused, setFocused] = useState(false);
    useEffect(() => setText(saved), [saved]);
    const save = () => {
        if (text.trim() !== saved) void setTagDescription(tagId, text);
    };
    const negation = text.match(NEGATION)?.[0].toLowerCase();
    const size = compact ? "text-[11px]" : "text-xs";
    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
                <div
                    className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 rounded-md border bg-neutral-950 px-2 ${
                        compact ? "py-1" : "py-1.5"
                    } ${focused ? "border-neutral-500" : "border-neutral-700"} ${off ? "opacity-40" : ""}`}
                >
                    <span className={`${size} whitespace-nowrap text-neutral-500`}>Files tagged</span>
                    {tag && <TagPill tag={tag} applied className="!py-0 text-[11px]" />}
                    <span className={`${size} whitespace-nowrap text-neutral-500`}>show:</span>
                    <input
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        onFocus={() => setFocused(true)}
                        onBlur={() => {
                            setFocused(false);
                            save();
                        }}
                        onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                            else if (e.key === "Escape") {
                                setText(saved);
                                // Blur after the reset, so nothing is saved.
                                setTimeout(() => (e.target as HTMLInputElement).blur());
                            }
                        }}
                        maxLength={DESCRIPTION_MAX}
                        disabled={off}
                        placeholder={tag?.name ?? ""}
                        className={`${size} min-w-[8rem] flex-1 bg-transparent text-neutral-200 placeholder-neutral-600 outline-none`}
                    />
                    <span
                        title={HELP}
                        className="flex h-4 w-4 shrink-0 cursor-help items-center justify-center rounded-full border border-neutral-600 text-[10px] text-neutral-400"
                    >
                        ?
                    </span>
                </div>
                <button
                    type="button"
                    onClick={() => void setTagDescriptionOff(tagId, !off)}
                    title={OFF_HELP}
                    role="switch"
                    aria-checked={!off}
                    className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] text-neutral-400 hover:text-neutral-200"
                >
                    <span
                        className={`relative h-3.5 w-6 rounded-full transition-colors ${off ? "bg-neutral-700" : "bg-emerald-600"}`}
                    >
                        <span
                            className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-white transition-all ${off ? "left-0.5" : "left-3"}`}
                        />
                    </span>
                    {off ? "Off" : "On"}
                </button>
            </div>
            {(negation || focused) && (
                <div className="flex items-start justify-between gap-3 text-[11px] text-neutral-500">
                    <span>
                        {negation &&
                            `Words like "${negation}" tend to be read past, so it reads as the opposite. ` +
                                'Say what is there instead ("an empty beach"); leave exclusions to the noes.'}
                    </span>
                    {focused && (
                        <span className="shrink-0 tabular-nums text-neutral-600">
                            {text.length} / {DESCRIPTION_MAX}
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}
