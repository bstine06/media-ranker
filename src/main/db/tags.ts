import Database from "better-sqlite3";
import { validateFilter, replaceTagInFilter, type FilterNode } from "../tagFilter";
import { type DbTag, type DbTagCategory } from "./types";
import { getDb } from "./connection";
import { RuleError, contradictionMessage, folderContradiction, normalizeTagName } from "./shared";
import { dropTagsCoveredByInheritance, rebuildTagImplied } from "./inheritance";

// Tags and tag categories: names, order, merging, deleting, usage.

// Counts only tags applied by hand (own or folder): implied ones would crowd
// suggestions with tags that never need clicking.
export function getMostUsedTags(folderId?: number): DbTag[] {
    const query =
        folderId != null
            ? `
            SELECT t.id, t.name, t.category_id, COUNT(DISTINCT f.id) as usage_count
            FROM tags t
            JOIN file_effective_tags ft ON ft.tag_id = t.id
            JOIN files f ON f.id = ft.file_id
            WHERE f.status = 'active'
              AND ft.source < 2
              AND f.folder_id = ?
            GROUP BY t.id
            ORDER BY usage_count DESC
          `
            : `
            SELECT t.id, t.name, t.category_id, COUNT(DISTINCT f.id) as usage_count
            FROM tags t
            JOIN file_effective_tags ft ON ft.tag_id = t.id
            JOIN files f ON f.id = ft.file_id
            WHERE f.status = 'active'
              AND ft.source < 2
            GROUP BY t.id
            ORDER BY usage_count DESC
          `;

    return getDb()
        .prepare(query)
        .all(folderId != null ? [folderId] : []) as DbTag[];
}

// The order_index that puts a tag last in category `?`.
const nextTagOrder = `(SELECT COALESCE(MAX(order_index), -1) + 1 FROM tags WHERE category_id IS ?)`;

export function upsertTag(name: string, categoryId?: number | null): DbTag {
    const db = getDb();
    name = normalizeTagName(name);

    const existing = db
        .prepare(`SELECT * FROM tags WHERE name = ?`)
        .get(name) as DbTag | undefined;
    if (existing) {
        if (categoryId !== undefined && categoryId !== existing.category_id) {
            setTagCategory(existing.id, categoryId);
        }
    } else {
        // New tags go last in their category.
        db.prepare(
            `INSERT INTO tags (name, category_id, order_index)
             VALUES (?, ?, ${nextTagOrder})`,
        ).run(name, categoryId ?? null, categoryId ?? null);
    }

    return db.prepare(`SELECT * FROM tags WHERE name = ?`).get(name) as DbTag;
}

export type UpdateTagResult =
    | { ok: true; tag: DbTag }
    // Another tag already has that name: nothing was changed. The renderer
    // asks whether to merge (they may not mean the same thing).
    | { ok: false; conflict: DbTag & TagUsage };

export function updateTag(
    id: number,
    name: string,
    categoryId: number | null,
): UpdateTagResult {
    const db = getDb();
    name = normalizeTagName(name);
    const other = db
        .prepare(`SELECT * FROM tags WHERE name = ? AND id != ?`)
        .get(name, id) as DbTag | undefined;
    if (other) return { ok: false, conflict: { ...other, ...getTagUsage(other.id) } };

    db.prepare(`UPDATE tags SET name = ? WHERE id = ?`).run(name, id);
    setTagCategory(id, categoryId);
    const tag = db.prepare(`SELECT * FROM tags WHERE id = ?`).get(id) as DbTag;
    return { ok: true, tag };
}

export interface TagUsage {
    /** Active files that have the tag (their own or from their folder). */
    files: number;
    /** Folders that give the tag to their files. */
    folders: number;
}

export function getTagUsage(tagId: number): TagUsage {
    const db = getDb();
    const files = (
        db
            .prepare(
                `SELECT COUNT(DISTINCT eft.file_id) AS n FROM file_effective_tags eft
                 JOIN files f ON f.id = eft.file_id
                 WHERE eft.tag_id = ? AND f.status = 'active'`,
            )
            .get(tagId) as { n: number }
    ).n;
    const folders = (
        db
            .prepare(`SELECT COUNT(*) AS n FROM folder_tags WHERE tag_id = ?`)
            .get(tagId) as { n: number }
    ).n;
    return { files, folders };
}

export type MergeTagsResult = { ok: true } | { ok: false; error: string };

// Every file and folder tagged `sourceId` gets `targetId` instead, and the
// source tag is deleted. The target keeps its name and category, and takes
// over the source's links. Refused (nothing changes) when the links would
// then go round in a circle.
export function mergeTags(sourceId: number, targetId: number): MergeTagsResult {
    if (sourceId === targetId) return { ok: true };
    const db = getDb();
    // A chain between the two through some other tag (source → x → target)
    // would become target → x → target. A direct link just disappears.
    const between = db
        .prepare(
            `SELECT t.name FROM tag_implied a
             JOIN tag_implied b ON b.tag_id = a.implied_id
             JOIN tags t ON t.id = a.implied_id
             WHERE (a.tag_id = ? AND b.implied_id = ?)
                OR (a.tag_id = ? AND b.implied_id = ?)
             LIMIT 1`,
        )
        .get(sourceId, targetId, targetId, sourceId) as
        | { name: string }
        | undefined;
    if (between) {
        return {
            ok: false,
            error:
                `They're linked through "${between.name}", so merging them ` +
                `would make a tag imply itself. Remove one of those links first.`,
        };
    }
    try {
    db.transaction(() => {
        db.prepare(
            `INSERT OR IGNORE INTO tag_implications (tag_id, implies_id)
             SELECT ?, implies_id FROM tag_implications
             WHERE tag_id = ? AND implies_id != ?`,
        ).run(targetId, sourceId, targetId);
        db.prepare(
            `INSERT OR IGNORE INTO tag_implications (tag_id, implies_id)
             SELECT tag_id, ? FROM tag_implications
             WHERE implies_id = ? AND tag_id != ?`,
        ).run(targetId, sourceId, targetId);
        db.prepare(
            `INSERT OR IGNORE INTO file_tags (file_id, tag_id)
             SELECT file_id, ? FROM file_tags WHERE tag_id = ?`,
        ).run(targetId, sourceId);
        db.prepare(
            `INSERT OR IGNORE INTO folder_tags (folder_id, tag_id)
             SELECT folder_id, ? FROM folder_tags WHERE tag_id = ?`,
        ).run(targetId, sourceId);
        db.prepare(
            `INSERT OR IGNORE INTO folder_noes (folder_id, tag_id)
             SELECT folder_id, ? FROM folder_noes WHERE tag_id = ?`,
        ).run(targetId, sourceId);
        // Checks move too; where both have one, the larger counts (a merge
        // shouldn't add up to a "no" nobody made).
        db.prepare(
            `INSERT INTO tag_checks (file_id, tag_id, rejected, passed, updated_at)
             SELECT file_id, ?, rejected, passed, updated_at
             FROM tag_checks WHERE tag_id = ?
             ON CONFLICT (file_id, tag_id) DO UPDATE SET
                 rejected = max(rejected, excluded.rejected),
                 passed   = max(passed, excluded.passed)`,
        ).run(targetId, sourceId);
        // Saved and recent filters follow the merge.
        rewriteFilterTag(db, sourceId, targetId);
        db.prepare(`DELETE FROM tags WHERE id = ?`).run(sourceId); // cascades
        rebuildTagImplied();
        // A folder that had one as a tag and the other as a no would now
        // contradict itself.
        const clash = folderContradiction();
        if (clash) throw new RuleError(contradictionMessage(clash));
        // A file may now have the target both as its own and inherited.
        dropTagsCoveredByInheritance();
    })();
    } catch (err) {
        if (err instanceof RuleError) {
            rebuildTagImplied();
            return { ok: false, error: `Merging them would break a folder rule: ${err.message}` };
        }
        throw err;
    }
    return { ok: true };
}

// Older versions could create tags differing only by case or spaces ("Cat",
// "cat "). Merges each such group into one tag with the normalized name:
// the one already named that way if there is one, else the oldest. It keeps
// its category, or takes the first one in the group that has one.
export function mergeCaseDuplicateTags(db: Database.Database): void {
    const tags = db
        .prepare(`SELECT * FROM tags ORDER BY id`)
        .all() as DbTag[];
    const groups = new Map<string, DbTag[]>();
    for (const t of tags) {
        const key = normalizeTagName(t.name);
        groups.set(key, [...(groups.get(key) ?? []), t]);
    }
    db.transaction(() => {
        for (const [name, group] of groups) {
            const keep = group.find((t) => t.name === name) ?? group[0];
            for (const t of group) if (t.id !== keep.id) mergeTags(t.id, keep.id);
            const categoryId =
                keep.category_id ??
                group.find((t) => t.category_id != null)?.category_id ??
                null;
            if (keep.name !== name || keep.category_id !== categoryId) {
                db.prepare(
                    `UPDATE tags SET name = ?, category_id = ? WHERE id = ?`,
                ).run(name, categoryId, keep.id);
            }
        }
    })();
}

export function getAllTags(): DbTag[] {
    return getDb().prepare(`SELECT * FROM tags ORDER BY name`).all() as DbTag[];
}

// Moving to another category puts the tag last there.
export function setTagCategory(tagId: number, categoryId: number | null): void {
    getDb()
        .prepare(
            `UPDATE tags SET category_id = @categoryId,
                order_index = ${nextTagOrder.replace("?", "@categoryId")}
             WHERE id = @tagId AND category_id IS NOT @categoryId`,
        )
        .run({ categoryId, tagId });
}

// Whether a tag is meant for full coverage.
export function setTagSweep(tagId: number, on: boolean): void {
    getDb().prepare(`UPDATE tags SET sweep = ? WHERE id = ?`).run(on ? 1 : 0, tagId);
}

// Every tag in a category in or out of Sweep at once.
export function setCategoryTagsSweep(categoryId: number, on: boolean): void {
    getDb()
        .prepare(`UPDATE tags SET sweep = ? WHERE category_id = ?`)
        .run(on ? 1 : 0, categoryId);
}

// Puts a category's tags in this order (any tags not listed keep their
// place after them). Tags listed from another category move into it.
export function reorderTags(categoryId: number | null, tagIds: number[]): void {
    const db = getDb();
    db.transaction(() => {
        const set = db.prepare(
            `UPDATE tags SET category_id = ?, order_index = ? WHERE id = ?`,
        );
        tagIds.forEach((id, i) => set.run(categoryId, i, id));
        const rest = db
            .prepare(
                `SELECT id FROM tags WHERE category_id IS ?
                 ORDER BY order_index, name`,
            )
            .all(categoryId) as { id: number }[];
        const listed = new Set(tagIds);
        let i = tagIds.length;
        for (const { id } of rest) {
            if (!listed.has(id)) set.run(categoryId, i++, id);
        }
    })();
}

// Tag `from` becomes `to` in every saved feed and recent filter (a merge).
function rewriteFilterTag(db: Database.Database, from: number, to: number): void {
    for (const table of ["feeds", "feed_history"]) {
        const rows = db
            .prepare(`SELECT id, tree FROM ${table} WHERE tree IS NOT NULL`)
            .all() as { id: number; tree: string }[];
        for (const r of rows) {
            let tree: FilterNode | null;
            try {
                tree = validateFilter(JSON.parse(r.tree));
            } catch {
                continue;
            }
            if (!tree) continue;
            const next = JSON.stringify(replaceTagInFilter(tree, from, to));
            if (next !== r.tree) {
                db.prepare(`UPDATE ${table} SET tree = ? WHERE id = ?`).run(next, r.id);
            }
        }
    }
}

export function deleteTag(tagId: number): void {
    const db = getDb();
    db.transaction(() => {
        db.prepare(`DELETE FROM tags WHERE id = ?`).run(tagId);
        // Chains through it (kitten → it → animal) are broken now.
        rebuildTagImplied();
    })();
}

// ── Tag category queries ─────────────────────────────────────────────────────

export function upsertTagCategory(
    name: string,
    color: string,
    icon: string,
): DbTagCategory {
    const db = getDb();

    db.prepare(
        `
        INSERT INTO tag_categories (name, color, icon)
        VALUES (?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
            color = excluded.color,
            icon = excluded.icon
    `,
    ).run(name, color, icon);

    return db
        .prepare(`SELECT * FROM tag_categories WHERE name = ?`)
        .get(name) as DbTagCategory;
}

export function getAllTagCategories(): DbTagCategory[] {
    return getDb()
        .prepare(`SELECT * FROM tag_categories ORDER BY order_index ASC, id ASC`)
        .all() as DbTagCategory[];
}

export function deleteTagCategory(categoryId: number): void {
    // Tags in this category become uncategorized via ON DELETE NULL
    getDb().prepare(`DELETE FROM tag_categories WHERE id = ?`).run(categoryId);
}

export function updateTagCategory(
    id: number,
    updates: {
        name?: string;
        color?: string | null;
        icon?: string | null;
        order_index?: number;
        sweep?: number;
    },
): DbTagCategory {
    const db = getDb();
    // Only known columns (the keys become SQL).
    const allowed = new Set(["name", "color", "icon", "order_index", "sweep"]);
    updates = Object.fromEntries(
        Object.entries(updates).filter(([k]) => allowed.has(k)),
    );

    const fields = Object.entries(updates)
        .filter(([_, v]) => v !== undefined)
        .map(([k]) => `${k} = ?`);
    const values = Object.entries(updates)
        .filter(([_, v]) => v !== undefined)
        .map(([_, v]) => v);

    if (fields.length === 0)
        return db
            .prepare(`SELECT * FROM tag_categories WHERE id = ?`)
            .get(id) as DbTagCategory;

    return db
        .prepare(
            `
        UPDATE tag_categories
        SET ${fields.join(", ")}
        WHERE id = ?
        RETURNING *
    `,
        )
        .get([...values, id]) as DbTagCategory;
}

// Tags that often appear on the same files as `tagId` (own or inherited,
// active files only), best first. Ranked by shared² ÷ the tag's own count,
// so a tag that's on nearly everything doesn't top every list.
export function getRelatedTags(tagId: number, limit = 30): { id: number; n: number }[] {
    return getDb()
        .prepare(
            `WITH et AS (
                 SELECT DISTINCT e.file_id, e.tag_id FROM file_effective_tags e
                 JOIN files f ON f.id = e.file_id AND f.status = 'active'
             ),
             totals AS (SELECT tag_id, COUNT(*) AS total FROM et GROUP BY tag_id)
             SELECT b.tag_id AS id, COUNT(*) AS n
             FROM et a
             JOIN et b ON b.file_id = a.file_id AND b.tag_id != a.tag_id
             JOIN totals t ON t.tag_id = b.tag_id
             WHERE a.tag_id = ?
             GROUP BY b.tag_id
             ORDER BY (COUNT(*) * COUNT(*) * 1.0 / MAX(t.total)) DESC, n DESC
             LIMIT ?`,
        )
        .all(tagId, limit) as { id: number; n: number }[];
}

/** A tag's description for the Model (empty: the tag's name stands in). */
export function setTagDescription(tagId: number, text: string): void {
    const clean = text.trim().replace(/\s+/g, " ").slice(0, 120);
    getDb().prepare(`UPDATE tags SET description = ? WHERE id = ?`).run(clean || null, tagId);
}

/** A tag's description off (kept, not given to the Model) or on again. */
export function setTagDescriptionOff(tagId: number, off: boolean): void {
    getDb().prepare(`UPDATE tags SET description_off = ? WHERE id = ?`).run(off ? 1 : 0, tagId);
}

/** What the Model reads for a tag: its description, else its name; null
 *  with the description switched off. (Same rule: lib/tagDescription.ts.) */
export function tagDescription(t: { name: string; description?: string | null; description_off?: number }): string | null {
    if (t.description_off) return null;
    return t.description?.trim() || t.name;
}
