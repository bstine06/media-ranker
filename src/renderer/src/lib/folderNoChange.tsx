import type { FolderNoPreview } from "@renderer/shared/types/types";
import type { PendingChangeSpec, PendingState } from "@renderer/contexts/PendingChangeContext";
import { Effect, FolderRef, TagRef } from "@renderer/components/InlineRefs";
import { affectedItems, plural, removesCount } from "./pending";

/** The confirm for a folder no that takes tags off files (the folder panel
 *  and a pass ask the same way). */
export function folderNoChange(
    folder: string,
    name: string,
    preview: FolderNoPreview,
    run: () => Promise<unknown>,
): PendingChangeSpec {
    const stateOf = (p: FolderNoPreview | { error: string }): PendingState =>
        "error" in p
            ? { items: [], lines: [p.error] }
            : {
                  items: affectedItems(p.affected),
                  lines: p.swap ? [`Replaces the folder's tag "${name}".`] : [],
                  removes: removesCount(p.affected),
              };
    return {
        title: (
            <span className="inline-flex flex-wrap items-center gap-1.5">
                <TagRef name={name} no /> in <FolderRef path={folder} />?
            </span>
        ),
        message: (
            <div className="flex flex-col gap-1.5">
                <Effect mark="⊘">
                    No file in <FolderRef path={folder} /> can have <TagRef name={name} />
                </Effect>
                {preview.swap && (
                    <Effect mark="−">
                        Replaces the folder's tag <TagRef name={name} />
                    </Effect>
                )}
                {preview.removed.map((r) => (
                    <Effect key={r.name} mark="−">
                        Will remove <TagRef name={r.name} /> from {plural(r.files, "file")}
                    </Effect>
                ))}
            </div>
        ),
        dockTitle: `Folder no pending: not "${name}" in «${folder}»`,
        initial: stateOf(preview),
        load: async () => stateOf(await window.api.previewFolderNo(folder, name)),
        confirm: {
            label: (live) =>
                live.items.length > 0
                    ? `Add the no · removes ${plural(live.removes ?? 0, "tag")}`
                    : "Add the no",
            run,
        },
    };
}
