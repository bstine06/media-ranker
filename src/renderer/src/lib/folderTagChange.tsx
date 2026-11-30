import type { FolderTagPreview } from "@renderer/shared/types/types";
import type { PendingChangeSpec, PendingState } from "@renderer/contexts/PendingChangeContext";
import { Effect, FolderRef, TagRef } from "@renderer/components/InlineRefs";
import { affectedItems, plural } from "./pending";

/** The confirm for a folder tag that takes noes off files (the folder panel
 *  and a pass ask the same way). `askSwap`: replacing the folder's own no is
 *  part of what's asked (a pass; the panel swaps without asking). */
export function folderTagChange(
    folder: string,
    name: string,
    preview: FolderTagPreview,
    run: () => Promise<unknown>,
    askSwap = false,
): PendingChangeSpec {
    const stateOf = (p: FolderTagPreview | { error: string }): PendingState =>
        "error" in p
            ? { items: [], lines: [p.error] }
            : {
                  items: affectedItems(p.affected),
                  lines: askSwap && p.swap ? [`Replaces the folder's no for "${name}".`] : [],
              };
    return {
        title: (
            <span className="inline-flex flex-wrap items-center gap-1.5">
                Add <TagRef name={name} /> to <FolderRef path={folder} />?
            </span>
        ),
        message: (
            <div className="flex flex-col gap-1.5">
                <Effect mark="✓">
                    Every file in <FolderRef path={folder} /> gets <TagRef name={name} />
                </Effect>
                {askSwap && preview.swap && (
                    <Effect mark="−">
                        Replaces the folder's no for <TagRef name={name} no />
                    </Effect>
                )}
                {preview.cleared.map((c) => (
                    <Effect key={c.name} mark="−">
                        Will remove 'no' for <TagRef name={c.name} no /> from {plural(c.files, "file")}
                    </Effect>
                ))}
            </div>
        ),
        dockTitle: `Folder tag pending: "${name}" → «${folder}»`,
        initial: stateOf(preview),
        load: async () => stateOf(await window.api.previewFolderTag(folder, name)),
        confirm: {
            label: (live) =>
                live.items.length > 0
                    ? `Clear noes on ${plural(live.items.length, "file")} and add`
                    : "Add to the folder",
            run,
        },
    };
}
