import { getDb } from "./connection";
import { NOT_FOLDER_NO, affectedFiles, tagName, type AffectedFile } from "./shared";
import { dropTagsCoveredByInheritance } from "./inheritance";
import { addTagToFile } from "./fileTags";

// Batches: one answer for a tag on many files at once, or a folder
// rule turned into one on each file.

/** A folder rule that keeps some selected files out of a batch: a folder
 *  no ruling out the tag (yes) or a folder tag giving it (no). The rule
 *  wins; those files are skipped. */
export interface BatchBlock {
    folder: string;
    /** The folder's relative path. */
    path: string;
    /** The folder rule's tag (may differ from the batch tag via implication). */
    tag: string;
    files: number;
}

/** What a batch does for one tag (or would, as a preview). */
export interface BatchTagResult {
    tag: string;
    /** Selected files that change. */
    selectedChanged: number;
    /** Selected files a folder rule keeps out. */
    blocked: BatchBlock[];
    /** The selected files that change (or would), by id. */
    changedIds: number[];
    /** Selected files already answered the other way: the own tags (no
     *  mode) or own noes (yes mode) it would take off them. With `keep`
     *  they're left alone and aren't among the changed. */
    disagree: AffectedFile[];
    /** The rest: files that get the opposite (only undecided ones). */
    restChanged: number;
    /** The rest: files left alone (already have it or already a no). */
    restUnchanged: number;
}

// SQL: the file (1st param) has no say yet on the tag (2nd): doesn't have
// it (own, folder or implied), no no of its own, no folder no ruling it out.
const UNDECIDED = `NOT EXISTS (SELECT 1 FROM file_effective_tags e
                                WHERE e.file_id = f.id AND e.tag_id = @tagId)
    AND NOT EXISTS (SELECT 1 FROM tag_checks c
                    WHERE c.file_id = f.id AND c.tag_id = @tagId
                      AND (c.rejected = 1 OR c.passed = 1))
    AND NOT EXISTS (SELECT 1 FROM file_derived_noes n
                    WHERE n.file_id = f.id AND n.tag_id = @tagId)`;

// Selected files a folder rule keeps out, per folder rule.
function batchBlocks(
    fileIds: number[],
    tagId: number,
    mode: "yes" | "no",
): { fileIds: Set<number>; blocks: BatchBlock[] } {
    const db = getDb();
    const rows = (
        mode === "yes"
            ? db
                  .prepare(
                      `SELECT DISTINCT n.file_id, fo.name AS folder, fo.path AS path, t.name AS tag
                       FROM file_folder_noes n
                       JOIN folders fo ON fo.id = n.folder_id
                       JOIN tags t ON t.id = n.no_tag_id
                       WHERE n.file_id IN (SELECT value FROM json_each(@ids)) AND n.tag_id = @tagId`,
                  )
                  .all({ ids: JSON.stringify(fileIds), tagId })
            : db
                  .prepare(
                      `SELECT DISTINCT f.id AS file_id, fo.name AS folder, fo.path AS path, t.name AS tag
                       FROM files f
                       JOIN folder_tags ft ON ft.folder_id = f.folder_id
                       JOIN folders fo ON fo.id = ft.folder_id
                       JOIN tags t ON t.id = ft.tag_id
                       WHERE f.id IN (SELECT value FROM json_each(@ids))
                         AND (ft.tag_id = @tagId OR EXISTS (
                             SELECT 1 FROM tag_implied ti
                             WHERE ti.tag_id = ft.tag_id AND ti.implied_id = @tagId))`,
                  )
                  .all({ ids: JSON.stringify(fileIds), tagId })
    ) as { file_id: number; folder: string; path: string; tag: string }[];
    const byRule = new Map<string, BatchBlock & { ids: Set<number> }>();
    for (const r of rows) {
        const key = `${r.folder}\u0000${r.tag}`;
        const b = byRule.get(key) ?? { folder: r.folder, path: r.path, tag: r.tag, files: 0, ids: new Set<number>() };
        b.ids.add(r.file_id);
        b.files = b.ids.size;
        byRule.set(key, b);
    }
    return {
        fileIds: new Set(rows.map((r) => r.file_id)),
        blocks: [...byRule.values()].map(({ folder, path, tag, files }) => ({ folder, path, tag, files })),
    };
}

// What each of these files says against the batch for the tag, by file:
// yes mode, its own noes on the tag or on what the tag implies; no mode, its
// own tags giving it (the tag itself, or one implying it).
function batchDisagreements(
    fileIds: number[],
    tagId: number,
    mode: "yes" | "no",
): { file_id: number; tag_id: number }[] {
    const sql =
        mode === "yes"
            ? `SELECT c.file_id, c.tag_id FROM tag_checks c
               WHERE c.file_id IN (SELECT value FROM json_each(@ids))
                 AND (c.rejected = 1 OR c.passed = 1)
                 AND (c.tag_id = @tagId OR c.tag_id IN
                      (SELECT implied_id FROM tag_implied WHERE tag_id = @tagId))
                 AND NOT EXISTS (SELECT 1 FROM file_effective_tags e
                                 WHERE e.file_id = c.file_id AND e.tag_id = @tagId)`
            : `SELECT ft.file_id, ft.tag_id FROM file_tags ft
               WHERE ft.file_id IN (SELECT value FROM json_each(@ids))
                 AND (ft.tag_id = @tagId OR ft.tag_id IN
                      (SELECT tag_id FROM tag_implied WHERE implied_id = @tagId))`;
    return getDb().prepare(sql).all({ ids: JSON.stringify(fileIds), tagId }) as {
        file_id: number;
        tag_id: number;
    }[];
}

const undecidedOf = (fileIds: number[], tagId: number): number[] =>
    fileIds.length === 0
        ? []
        : (
              getDb()
                  .prepare(
                      `SELECT f.id FROM files f
                       WHERE f.id IN (SELECT value FROM json_each(@ids)) AND f.status = 'active' AND f.held = 0
                         AND ${UNDECIDED}`,
                  )
                  .all({ ids: JSON.stringify(fileIds), tagId }) as { id: number }[]
          ).map((r) => r.id);

// One tag of a batch, with what the files said before any of it ran. Yes:
// the selected files get the tag; the rest, if any, get a pass no where
// undecided. No: the selected files get a hard no (own sources of the tag
// come off); the rest get the tag where undecided. Folder rules win:
// selected files they cover are skipped. `keep`: selected files that
// disagree are left as they are. `passNoes`: undecided selected files get a
// pass no instead of a hard one.
function batchOneTag(
    plan: BatchPlan,
    rest: number[],
    mode: "yes" | "no",
    keep: boolean,
    passNoes = false,
): BatchTagResult {
    const db = getDb();
    const { tagId, open, blocks, against } = plan;
    const againstIds = new Set(against.map((r) => r.file_id));
    const going = keep ? open.filter((id) => !againstIds.has(id)) : open;
    const has = db.prepare(
        `SELECT 1 FROM file_effective_tags WHERE file_id = ? AND tag_id = ? LIMIT 1`,
    );
    const hardNo = db.prepare(
        `SELECT 1 FROM tag_checks WHERE file_id = ? AND tag_id = ? AND rejected = 1`,
    );
    // (The same no as 3 in a pass, see pass.ts setPassNo.)
    const passNo = db.prepare(
        `INSERT INTO tag_checks (file_id, tag_id, passed) VALUES (?, ?, 1)
         ON CONFLICT (file_id, tag_id) DO UPDATE SET passed = 1, updated_at = datetime('now')`,
    );
    let changedIds: number[] = [];
    if (mode === "yes") {
        for (const id of going) {
            if (has.get(id, tagId)) continue;
            addTagToFile(id, tagId);
            if (has.get(id, tagId)) changedIds.push(id);
        }
    } else if (passNoes) {
        const losing = going.filter((id) => againstIds.has(id));
        const undecided = undecidedOf(going, tagId);
        applyBatchNo(losing, tagId);
        for (const id of undecided) passNo.run(id, tagId);
        changedIds = [...losing, ...undecided];
    } else {
        // Already a no from its folder: nothing changes for that file.
        const folderNo = db.prepare(
            `SELECT 1 FROM file_derived_noes WHERE file_id = ? AND tag_id = ? LIMIT 1`,
        );
        changedIds = going.filter(
            (id) => againstIds.has(id) || (!hardNo.get(id, tagId) && !folderNo.get(id, tagId)),
        );
        applyBatchNo(going, tagId);
    }
    const undecided = undecidedOf(rest, tagId);
    if (mode === "yes") for (const id of undecided) passNo.run(id, tagId);
    else for (const id of undecided) addTagToFile(id, tagId);
    return {
        tag: tagName(tagId) ?? "?",
        selectedChanged: changedIds.length,
        changedIds,
        disagree: mode === "yes" ? affectedFiles([], against) : affectedFiles(against),
        blocked: blocks,
        restChanged: undecided.length,
        restUnchanged: rest.length - undecided.length,
    };
}

interface BatchPlan {
    tagId: number;
    /** Selected files no folder rule keeps out. */
    open: number[];
    blocks: BatchBlock[];
    against: { file_id: number; tag_id: number }[];
}

function planBatch(selected: number[], tagIds: number[], mode: "yes" | "no"): BatchPlan[] {
    const present = getDb()
        .prepare(
            `SELECT id FROM files WHERE status = 'active' AND held = 0 AND id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(selected)) as { id: number }[];
    const ids = present.map((r) => r.id);
    return tagIds.map((tagId) => {
        const { fileIds: blocked, blocks } = batchBlocks(ids, tagId, mode);
        const open = ids.filter((id) => !blocked.has(id));
        return { tagId, open, blocks, against: batchDisagreements(open, tagId, mode) };
    });
}

/** A batch over several tags (one undo step from the caller). */
export function batchApply(
    selected: number[],
    rest: number[],
    tagIds: number[],
    mode: "yes" | "no",
    keep: boolean,
): BatchTagResult[] {
    return getDb().transaction(() =>
        planBatch(selected, tagIds, mode).map((p) => batchOneTag(p, rest, mode, keep)),
    )();
}

// Worked out by doing it and rolling back.
function rolledBack<T>(run: () => T): T {
    const db = getDb();
    db.exec("SAVEPOINT preview_batch_apply");
    try {
        return run();
    } finally {
        db.exec("ROLLBACK TO preview_batch_apply");
        db.exec("RELEASE preview_batch_apply");
    }
}

/** What batchApply would do, leaving the files that disagree as they are
 *  (they're listed). */
export function previewBatchApply(
    selected: number[],
    rest: number[],
    tagIds: number[],
    mode: "yes" | "no",
): BatchTagResult[] {
    return rolledBack(() => planBatch(selected, tagIds, mode).map((p) => batchOneTag(p, rest, mode, true)));
}

const filesIn = (folderPath: string): number[] =>
    (
        getDb()
            .prepare(
                `SELECT f.id FROM files f JOIN folders d ON d.id = f.folder_id
                 WHERE d.path = ? AND f.status = 'active' AND f.held = 0`,
            )
            .all(folderPath) as { id: number }[]
    ).map((r) => r.id);

/** B in a pass: the answer on each file in a collection now (no rule on
 *  the folder). Undecided files get the tag, or the same no as 3. */
export function batchFolder(
    folderPath: string,
    tagId: number,
    mode: "yes" | "no",
    keep: boolean,
): BatchTagResult {
    return getDb().transaction(() =>
        batchOneTag(planBatch(filesIn(folderPath), [tagId], mode)[0], [], mode, keep, true),
    )();
}

/** What batchFolder would do, leaving the files that disagree. */
export function previewBatchFolder(
    folderPath: string,
    tagId: number,
    mode: "yes" | "no",
): { total: number; result: BatchTagResult } {
    const ids = filesIn(folderPath);
    return rolledBack(() => ({
        total: ids.length,
        result: batchOneTag(planBatch(ids, [tagId], mode)[0], [], mode, true, true),
    }));
}

// ── Turning a folder rule into one on each file ──────────────────────────────

// Every file in the folder gets the rule as its own (a folder tag → its
// own tag, a folder no → a hard no), then the rule comes off the folder.
// Files added to the folder later don't get it. Returns the file count.
export function convertFolderRule(folderId: number, tagId: number, kind: "tag" | "no"): number {
    const db = getDb();
    return db.transaction(() => {
        const files = (
            db.prepare(`SELECT COUNT(*) AS n FROM files WHERE folder_id = ? AND status = 'active' AND held = 0`).get(folderId) as {
                n: number;
            }
        ).n;
        if (kind === "tag") {
            db.prepare(
                `INSERT OR IGNORE INTO file_tags (file_id, tag_id)
                 SELECT f.id, ? FROM files f WHERE f.folder_id = ?`,
            ).run(tagId, folderId);
            db.prepare(`DELETE FROM folder_tags WHERE folder_id = ? AND tag_id = ?`).run(folderId, tagId);
            dropTagsCoveredByInheritance({ folderId });
        } else {
            db.prepare(
                `INSERT INTO tag_checks (file_id, tag_id, rejected)
                 SELECT f.id, ?, 1 FROM files f WHERE f.folder_id = ?
                 ON CONFLICT (file_id, tag_id)
                 DO UPDATE SET rejected = 1, updated_at = datetime('now')`,
            ).run(tagId, folderId);
            db.prepare(`DELETE FROM folder_noes WHERE folder_id = ? AND tag_id = ?`).run(folderId, tagId);
        }
        return files;
    })();
}

/** Active files in a folder (for the convert confirm). */
export function countFolderFiles(folderId: number): number {
    return (
        getDb()
            .prepare(`SELECT COUNT(*) AS n FROM files WHERE folder_id = ? AND status = 'active' AND held = 0`)
            .get(folderId) as { n: number }
    ).n;
}

// A batch no for one tag. Each file's own sources of the tag (the tag
// itself, or an own tag implying it) come off, each as a hard no, and the
// tag itself gets a hard no. (Files whose folder gives the tag are left
// out by the caller: the folder rule wins.)
function applyBatchNo(fileIds: number[], tagId: number): { file_id: number; tag_id: number }[] {
    const db = getDb();
    const sources = db.prepare(
        `SELECT ft.tag_id FROM file_tags ft
         WHERE ft.file_id = ?
           AND (ft.tag_id = ? OR EXISTS (SELECT 1 FROM tag_implied ti
                                         WHERE ti.tag_id = ft.tag_id AND ti.implied_id = ?))`,
    );
    const del = db.prepare(`DELETE FROM file_tags WHERE file_id = ? AND tag_id = ?`);
    const reject = db.prepare(
        `INSERT INTO tag_checks (file_id, tag_id, rejected)
         SELECT ?, ?, 1 WHERE EXISTS (SELECT 1 FROM files WHERE id = ?) AND ${NOT_FOLDER_NO}
         ON CONFLICT (file_id, tag_id)
         DO UPDATE SET rejected = 1, updated_at = datetime('now')`,
    );
    const gone: { file_id: number; tag_id: number }[] = [];
    for (const fileId of fileIds) {
        for (const { tag_id } of sources.all(fileId, tagId, tagId) as { tag_id: number }[]) {
            del.run(fileId, tag_id);
            reject.run(fileId, tag_id, fileId, fileId, tag_id);
            gone.push({ file_id: fileId, tag_id });
        }
        reject.run(fileId, tagId, fileId, fileId, tagId);
    }
    return gone;
}
