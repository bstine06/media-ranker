import { type DbExport } from "./types";
import { getDb } from "./connection";

// Exports' rows (edited copies in the Exports folder).

export function getExports(): DbExport[] {
    return getDb().prepare(`SELECT * FROM exports ORDER BY created DESC, id DESC`).all() as DbExport[];
}

export function getExportById(id: number): DbExport | undefined {
    return getDb().prepare(`SELECT * FROM exports WHERE id = ?`).get(id) as DbExport | undefined;
}

export function findExport(sourceId: number, editsKey: string): DbExport | undefined {
    return getDb()
        .prepare(`SELECT * FROM exports WHERE source_id = ? AND edits_key = ? ORDER BY id DESC`)
        .get(sourceId, editsKey) as DbExport | undefined;
}

export function insertExport(e: Omit<DbExport, "id" | "created">): DbExport {
    const db = getDb();
    const r = db
        .prepare(
            `INSERT INTO exports (source_id, source_name, path, filename, media_type, content_hash, size, edits_key)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(e.source_id, e.source_name, e.path, e.filename, e.media_type, e.content_hash, e.size, e.edits_key);
    return db.prepare(`SELECT * FROM exports WHERE id = ?`).get(r.lastInsertRowid) as DbExport;
}

export function deleteExportRow(id: number): void {
    getDb().prepare(`DELETE FROM exports WHERE id = ?`).run(id);
}
