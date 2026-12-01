import type { ReactNode } from "react";
import type { BatchTagResult } from "@renderer/shared/types/types";
import type { PendingChangeSpec, PendingState } from "@renderer/contexts/PendingChangeContext";
import { Effect, FolderRef, TagRef } from "@renderer/components/InlineRefs";
import { affectedItems, mergeItems, plural } from "./pending";

// A batch (Browse's Batch Tag, B in a pass) and the files already answered
// the other way: listed, and one checkbox, checked to begin with, leaves
// them as they are.

export type BatchMode = "yes" | "no";

/** What a batch would do (its preview leaves the files that disagree). */
export function batchState(results: BatchTagResult[], mode: BatchMode): PendingState {
    const items = mergeItems(results.flatMap((r) => affectedItems(r.disagree)));
    const changed = new Set(results.flatMap((r) => r.changedIds));
    const kept = changed.size;
    items.forEach((i) => changed.add(i.fileId));
    return {
        items,
        removes: items.reduce((n, i) => n + (i.loses?.length ?? 0), 0),
        keep: items.length > 0 ? keepLabel(items, mode) : undefined,
        changes: { kept, all: changed.size },
        others: Math.max(0, ...results.map((r) => r.restChanged)),
    };
}

function keepLabel(items: PendingState["items"], mode: BatchMode): ReactNode {
    const those = items.length === 1 ? "that file" : `those ${items.length.toLocaleString()} files`;
    if (mode === "yes") return `Keep 'no' on ${those}`;
    const names = new Set(items.flatMap((i) => i.loses ?? []));
    return names.size === 1 ? (
        <>
            Keep <TagRef name={[...names][0]} /> on {those}
        </>
    ) : (
        `Keep those tags on ${those}`
    );
}

/** How many files change, with the box as it is. */
export const changeCount = (live: PendingState, keep: boolean): number =>
    (keep ? live.changes?.kept : live.changes?.all) ?? 0;

/** Who disagrees, for one tag of a batch: a line per tag or no found. */
export function DisagreeLines({
    r,
    mode,
    word,
}: {
    r: BatchTagResult;
    mode: BatchMode;
    /** "file", "selected file" */
    word: string;
}): JSX.Element {
    const counts = new Map<string, number>();
    for (const f of r.disagree) {
        for (const name of mode === "no" ? f.loses : f.cleared) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return (
        <>
            {[...counts].map(([name, n]) => (
                <Effect key={name} mark="!" tone="warn">
                    {plural(n, word)}{" "}
                    {mode === "no" ? (
                        name === r.tag ? (
                            <>
                                already {n === 1 ? "has" : "have"} <TagRef name={name} />
                            </>
                        ) : (
                            <>
                                {n === 1 ? "has" : "have"} <TagRef name={name} /> which means <TagRef name={r.tag} />
                            </>
                        )
                    ) : (
                        <>
                            {n === 1 ? "is" : "are"} already marked 'no' for <TagRef name={name} no />
                            {name !== r.tag && (
                                <>
                                    and <TagRef name={r.tag} /> means <TagRef name={name} />
                                </>
                            )}
                        </>
                    )}
                </Effect>
            ))}
        </>
    );
}

/** The confirm for B in a pass, when some files disagree. */
export function folderBatchChange(
    folder: string,
    tag: { id: number; name: string },
    mode: BatchMode,
    preview: { total: number; result: BatchTagResult },
    run: (keep: boolean) => Promise<unknown>,
): PendingChangeSpec {
    const { total, result } = preview;
    const all = total === 1 ? "the file" : `all ${total.toLocaleString()} files`;
    return {
        title: (
            <span className="inline-flex flex-wrap items-center gap-1.5">
                {mode === "no" ? (
                    <>
                        Mark {all} in <FolderRef path={folder} /> as no for <TagRef name={tag.name} no />?
                    </>
                ) : (
                    <>
                        Add <TagRef name={tag.name} /> to {all} in <FolderRef path={folder} />?
                    </>
                )}
            </span>
        ),
        message: (
            <div className="flex flex-col gap-1.5">
                <DisagreeLines r={result} mode={mode} word="file" />
            </div>
        ),
        dockTitle: `Batch pending: ${mode === "no" ? "not " : ""}"${tag.name}" on the files in «${folder}»`,
        initial: batchState([result], mode),
        load: async () => batchState([(await window.api.previewBatchFolder(folder, tag.id, mode)).result], mode),
        emptyText: "No files disagree any more.",
        confirm: {
            danger: mode === "no",
            disabled: (live, keep) => changeCount(live, keep) === 0,
            label: (live, keep) => {
                const files = plural(changeCount(live, keep), "file");
                const takes = !keep && live.items.length > 0;
                return mode === "no"
                    ? `Mark ${files} as no` + (takes ? ` · removes ${plural(live.removes ?? 0, "tag")}` : "")
                    : `Tag ${files}` + (takes ? ` · removes 'no' from ${plural(live.items.length, "file")}` : "");
            },
            run,
        },
    };
}
