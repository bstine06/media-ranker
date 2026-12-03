import { getDb } from "./connection";
import { getTagImplications } from "./shared";

// The inheritance rule (own XOR inherited, noes too) and the derived
// tag_implied table. Imports only the layers below it.

// The inheritance rule: a tag a file inherits (from its folder, or implied
// by another of its tags) is never also the file's own, so any own copy is
// deleted. Likewise a folder doesn't keep a tag its other tags imply. Noes
// follow it too: a file's own no (hard or pass) on a tag its folder rules
// out is cleared, so it only has the folder's.
// Pass a file or folder to only check that one (a folder: its files too).
export function dropTagsCoveredByInheritance(
    scope: { fileId?: number; folderId?: number } = {},
): void {
    const db = getDb();
    const fileScope =
        scope.fileId != null
            ? { sql: "AND file_tags.file_id = ?", params: [scope.fileId] }
            : scope.folderId != null
              ? {
                    sql: "AND file_tags.file_id IN (SELECT id FROM files WHERE folder_id = ?)",
                    params: [scope.folderId],
                }
              : { sql: "", params: [] };
    db.transaction(() => {
        db.prepare(
            `DELETE FROM file_tags
             WHERE (
                 EXISTS (
                     SELECT 1 FROM files f
                     JOIN folder_tags fo ON fo.folder_id = f.folder_id
                     WHERE f.id = file_tags.file_id AND fo.tag_id = file_tags.tag_id
                 )
                 OR EXISTS (
                     SELECT 1 FROM tag_implied ti
                     JOIN file_tags b ON b.tag_id = ti.tag_id
                     WHERE ti.implied_id = file_tags.tag_id
                       AND b.file_id = file_tags.file_id
                 )
                 OR EXISTS (
                     SELECT 1 FROM tag_implied ti
                     JOIN folder_tags fo ON fo.tag_id = ti.tag_id
                     JOIN files f ON f.folder_id = fo.folder_id
                     WHERE ti.implied_id = file_tags.tag_id
                       AND f.id = file_tags.file_id
                 )
             ) ${fileScope.sql}`,
        ).run(...fileScope.params);
        if (scope.fileId == null) {
            db.prepare(
                `DELETE FROM folder_tags
                 WHERE EXISTS (
                     SELECT 1 FROM tag_implied ti
                     JOIN folder_tags b ON b.tag_id = ti.tag_id
                     WHERE ti.implied_id = folder_tags.tag_id
                       AND b.folder_id = folder_tags.folder_id
                 ) ${scope.folderId != null ? "AND folder_tags.folder_id = ?" : ""}`,
            ).run(...(scope.folderId != null ? [scope.folderId] : []));
        }
        db.prepare(
            `UPDATE tag_checks SET rejected = 0, passed = 0, updated_at = datetime('now')
             WHERE (rejected = 1 OR passed = 1)
               AND (
                   -- covered by a no from elsewhere (folder, or a link)
                   EXISTS (SELECT 1 FROM file_derived_noes n
                           WHERE n.file_id = tag_checks.file_id AND n.tag_id = tag_checks.tag_id)
                   -- silently contradicted by the file's own tags (the tag
                   -- itself, or one implying it). Folder-given yeses stay:
                   -- those are conflicts Coverage lists for the user.
                   OR EXISTS (SELECT 1 FROM file_tags ft
                              WHERE ft.file_id = tag_checks.file_id AND ft.tag_id = tag_checks.tag_id)
                   OR EXISTS (SELECT 1 FROM file_tags ft
                              JOIN tag_implied ti ON ti.tag_id = ft.tag_id
                              WHERE ft.file_id = tag_checks.file_id AND ti.implied_id = tag_checks.tag_id)
               )
               ${fileScope.sql.replaceAll("file_tags.", "tag_checks.")}`,
        ).run(...fileScope.params);
    })();
}

// Refills tag_implied from tag_implications. Links that go round in a
// circle can't be added, but if one ever exists its links are dropped
// rather than let every tag in it inherit (and so delete) the others.
export function rebuildTagImplied(): void {
    const db = getDb();
    const links = getTagImplications();
    const next = new Map<number, number[]>();
    for (const { tag_id, implies_id } of links) {
        next.set(tag_id, [...(next.get(tag_id) ?? []), implies_id]);
    }
    const reach = (from: number): Set<number> => {
        const seen = new Set<number>();
        const stack = [...(next.get(from) ?? [])];
        while (stack.length > 0) {
            const id = stack.pop()!;
            if (seen.has(id)) continue;
            seen.add(id);
            stack.push(...(next.get(id) ?? []));
        }
        return seen;
    };
    db.transaction(() => {
        const inCycle = links.filter((l) => reach(l.implies_id).has(l.tag_id));
        if (inCycle.length > 0) {
            console.error("Dropping tag links that form a cycle:", inCycle);
            const del = db.prepare(
                `DELETE FROM tag_implications WHERE tag_id = ? AND implies_id = ?`,
            );
            for (const l of inCycle) {
                del.run(l.tag_id, l.implies_id);
                next.set(
                    l.tag_id,
                    (next.get(l.tag_id) ?? []).filter((id) => id !== l.implies_id),
                );
            }
        }
        db.prepare(`DELETE FROM tag_implied`).run();
        const insert = db.prepare(
            `INSERT INTO tag_implied (tag_id, implied_id) VALUES (?, ?)`,
        );
        for (const tagId of next.keys()) {
            for (const implied of reach(tagId)) insert.run(tagId, implied);
        }
    })();
}
