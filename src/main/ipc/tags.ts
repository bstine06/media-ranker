import { ipcMain } from "electron";
import {
    addTagImplication,
    addTagToFile,
    deleteTag,
    deleteTagCategory,
    getAllTagCategories,
    getAllTags,
    getDb,
    getMostUsedTags,
    getRelatedTags,
    getTagByName,
    getTagCoverage,
    getTagWeb,
    getTagImplications,
    getTagUsage,
    getTagsForFile,
    mergeTags,
    previewTagImplication,
    removeTagFromFile,
    removeTagImplication,
    reorderTags,
    setCategoryTagsSweep,
    setTagDescription,
    setTagDescriptionOff,
    setTagSweep,
    updateTag,
    updateTagCategory,
    upsertTag,
    upsertTagCategory,
} from "../db";
import { validateFilter } from "../tagFilter";
import { record } from "../undo";
import { fileLabel, quote, tagLabel } from "./context";

// Tags, categories and links: creating, editing, merging, deleting,
// and tagging a file.

export function registerTagsHandlers(): void {
    ipcMain.handle("get-tags", (_event, fileId: number) => {
        return getTagsForFile(fileId);
    });

    ipcMain.handle("add-tag", (_event, fileId: number, tag: string) => {
        // The tag's id is only known once it's made (or found).
        const meta = { kind: "file-tag" as const, fileId, tagId: 0 };
        record(
            `Tagged ${fileLabel(fileId)} ${quote(tag.trim().toLowerCase())}`,
            () => {
                const { id: tagId } = upsertTag(tag, undefined);
                meta.tagId = tagId;
                addTagToFile(fileId, tagId);
            },
            meta,
        );
        return getTagsForFile(fileId);
    });

    ipcMain.handle("remove-tag", (_event, fileId: number, tag: string) => {
        const existing = getTagByName(tag);
        if (existing) {
            record(
                `Removed ${quote(existing.name)} from ${fileLabel(fileId)}`,
                () => removeTagFromFile(fileId, existing.id),
                { kind: "file-tag", fileId, tagId: existing.id },
            );
        }
        return getTagsForFile(fileId);
    });

    // Generous limit: the picker filters it for Sweep's lists (2 and 3).
    ipcMain.handle("get-related-tags", (_event, tagId: number) => getRelatedTags(tagId, 300));

    // Stats → Tags: the tag web's counts for a selection.
    ipcMain.handle("get-tag-web", (_event, folderPrefixes: string[] | null = null, filter: unknown = null) =>
        getTagWeb(folderPrefixes, validateFilter(filter)),
    );

    ipcMain.handle(
        "get-tag-coverage",
        (_event, folderPrefixes: string[] | null = null, filter: unknown = null) =>
            getTagCoverage(folderPrefixes, validateFilter(filter)),
    );

    ipcMain.handle("get-all-tags", () => {
        return getAllTags();
    });

    ipcMain.handle("get-most-used-tags", (_event, folderId?: number) => {
        return getMostUsedTags(folderId);
    });

    // -- Hearts and Sweep's feed (see hearts.ts)

    ipcMain.handle(
        "create-tag",
        (_event, name: string, categoryId: number | null) => {
            // An existing tag is returned as is (upsert would move it into
            // this category).
            return (
                getTagByName(name) ??
                record(`Created tag ${quote(name.trim().toLowerCase())}`, () => upsertTag(name, categoryId))
            );
        },
    );

    ipcMain.handle("get-tag-usage", (_event, id: number) => getTagUsage(id));

    ipcMain.handle(
        "merge-tags",
        (_event, sourceId: number, targetId: number) => {
            const label = `Merged ${tagLabel(sourceId)} into ${tagLabel(targetId)}`;
            return record((res) => ((res as { ok?: boolean }).ok === false ? null : label), () =>
                mergeTags(sourceId, targetId),
            );
        },
    );

    const categoryLabel = (id: number | null) => {
        if (id == null) return "Uncategorized";
        const row = getDb().prepare(`SELECT name FROM tag_categories WHERE id = ?`).get(id) as { name: string } | undefined;
        return row?.name ?? "a category";
    };
    ipcMain.handle("set-tag-description", (_event, tagId: number, text: string) =>
        record(`Described ${tagLabel(tagId)}`, () => setTagDescription(tagId, text)),
    );
    ipcMain.handle("set-tag-description-off", (_event, tagId: number, off: boolean) =>
        record(`${off ? "Turned off" : "Turned on"} the description of ${tagLabel(tagId)}`, () =>
            setTagDescriptionOff(tagId, off),
        ),
    );
    ipcMain.handle("set-tag-sweep", (_event, tagId: number, on: boolean) =>
        record(`Full coverage ${on ? "on" : "off"} for ${tagLabel(tagId)}`, () =>
            setTagSweep(tagId, on),
        ),
    );
    ipcMain.handle(
        "set-category-tags-sweep",
        (_event, categoryId: number, on: boolean) =>
            record(`Full coverage ${on ? "on" : "off"} for ${categoryLabel(categoryId)} tags`, () =>
                setCategoryTagsSweep(categoryId, on),
            ),
    );

    ipcMain.handle(
        "reorder-tags",
        (_event, categoryId: number | null, tagIds: number[]) =>
            record(`Reordered tags in ${categoryLabel(categoryId)}`, () =>
                reorderTags(categoryId, tagIds),
            ),
    );

    ipcMain.handle("get-tag-implications", () => getTagImplications());

    ipcMain.handle(
        "preview-tag-implication",
        (_event, tagId: number, impliesId: number, action: "add" | "remove") =>
            previewTagImplication(tagId, impliesId, action),
    );

    ipcMain.handle(
        "add-tag-implication",
        (_event, tagId: number, impliesId: number) => {
            const label = `Linked ${tagLabel(tagId)} → ${tagLabel(impliesId)}`;
            return record((res) => ((res as { ok?: boolean }).ok === false ? null : label), () =>
                addTagImplication(tagId, impliesId),
            );
        },
    );

    ipcMain.handle(
        "remove-tag-implication",
        (_event, tagId: number, impliesId: number) =>
            record(`Unlinked ${tagLabel(tagId)} → ${tagLabel(impliesId)}`, () =>
                removeTagImplication(tagId, impliesId),
            ),
    );

    ipcMain.handle(
        "update-tag",
        (_event, id: number, name: string, categoryId: number | null) => {
            const beforeName = tagLabel(id);
            const beforeCat = (getDb().prepare(`SELECT category_id FROM tags WHERE id = ?`).get(id) as
                | { category_id: number | null }
                | undefined)?.category_id;
            const newName = quote(name.trim().toLowerCase());
            return record(
                (res) => {
                    if (!res.ok) return null;
                    if (beforeName !== newName) return `Renamed tag ${beforeName} to ${newName}`;
                    if (beforeCat !== categoryId) return `Moved ${newName} to ${categoryLabel(categoryId)}`;
                    return `Edited tag ${newName}`;
                },
                () => updateTag(id, name, categoryId),
            );
        },
    );

    ipcMain.handle("delete-tag", (_event, id: number) => {
        record(`Deleted tag ${tagLabel(id)}`, () => deleteTag(id));
    });

    ipcMain.handle("get-all-tag-categories", (_event) => {
        return getAllTagCategories();
    });

    ipcMain.handle(
        "create-tag-category",
        (_event, name: string, color: string, icon: string) => {
            return record(`Created category ${name.trim()}`, () => upsertTagCategory(name, color, icon));
        },
    );

    ipcMain.handle(
        "update-tag-category",
        (
            _event,
            id: number,
            updates: {
                name?: string;
                color?: string | null;
                icon?: string | null;
                order_index?: number;
                sweep?: number;
            },
        ) => {
            const before = categoryLabel(id);
            record(
                updates.name && updates.name.trim() !== before
                    ? `Renamed category ${before} to ${updates.name.trim()}`
                    : updates.sweep != null && Object.keys(updates).length === 1
                      ? `Full coverage ${updates.sweep ? "on" : "off"} for ${before}`
                      : `Edited category ${before}`,
                () => updateTagCategory(id, updates),
            );
        },
    );

    ipcMain.handle("delete-tag-category", (_event, id: number) => {
        record(`Deleted category ${categoryLabel(id)}`, () => deleteTagCategory(id));
    });
}
