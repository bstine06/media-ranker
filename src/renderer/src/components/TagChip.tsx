import type { DbTagWithCategory, TagState } from "@renderer/shared/types/types";

// A tag as a pill, the way the file view shows one on a file: white, with
// its category's icon on a dark chip. As a filter piece it also says which
// files: marked no (red, ⊘), unanswered (amber, ?) or without it (hollow,
// –). Used by the top bar and the file view's tag box.

export type ChipState = "has" | TagState | "without";

const LOOK: Record<ChipState, string> = {
    has: "bg-neutral-100 text-neutral-900",
    no: "bg-red-950/80 text-red-200 ring-1 ring-red-700/80",
    unanswered: "bg-amber-950/80 text-amber-200 ring-1 ring-amber-600/70",
    without: "bg-transparent text-neutral-300 ring-1 ring-neutral-500",
};
const MARK: Partial<Record<ChipState, { text: string; className: string; title: string }>> = {
    no: { text: "⊘", className: "text-red-400", title: "Marked no" },
    unanswered: { text: "?", className: "font-bold text-amber-400", title: "Unanswered" },
    without: { text: "–", className: "font-bold text-neutral-400", title: "Without it" },
};

/** The state a filter's tag item is in, as a chip. */
export const chipStateOf = (node: { state?: TagState; without?: boolean }): ChipState =>
    node.state ?? (node.without ? "without" : "has");

export function TagChip({
    tag,
    name,
    state = "has",
    className = "",
    children,
}: {
    /** null: the tag is gone (shown by `name`). */
    tag: DbTagWithCategory | null;
    name?: string;
    state?: ChipState;
    className?: string;
    /** After the name (a ×, a ✓). */
    children?: React.ReactNode;
}): JSX.Element {
    const mark = MARK[state];
    return (
        <span
            className={`inline-flex min-w-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs ${LOOK[state]} ${className}`}
            title={mark?.title}
        >
            {mark && <span className={`shrink-0 text-[11px] leading-none ${mark.className}`}>{mark.text}</span>}
            {tag?.category && (
                // Dark backing: some category colours are white.
                <span
                    className="shrink-0 rounded-full bg-neutral-900 px-1 py-0.5 text-[10px] leading-none"
                    style={{ color: tag.category.color }}
                >
                    {tag.category.icon}
                </span>
            )}
            <span className="truncate">{tag?.name ?? name ?? "deleted tag"}</span>
            {children}
        </span>
    );
}
