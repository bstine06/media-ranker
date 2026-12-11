import { getDb, folderScopeSql } from "./db";
import type { DbFile } from "./db";
import { filterSql, type FilterNode } from "./tagFilter";

export function getRandomFile(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
    excludeIds: number[] = [],
): DbFile | null {
    const db = getDb();

    const conditions: string[] = [`f.status = 'active' AND f.held = 0`];
    const params: unknown[] = [];

    if (excludeIds.length > 0) {
        const placeholders = excludeIds.map(() => "?").join(", ");
        conditions.push(`f.id NOT IN (${placeholders})`);
        params.push(...excludeIds);
    }

    const inFolders = folderScopeSql(folderPrefixes);
    if (inFolders) {
        conditions.push(inFolders.sql);
        params.push(...inFolders.params);
    }

    const tagFilter = filterSql(filter);
    if (tagFilter) {
        conditions.push(tagFilter.sql);
        params.push(...tagFilter.params);
    }

    const whereClause =
        conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const file = db
        .prepare(
            `SELECT f.* FROM files f ${whereClause} ORDER BY RANDOM() LIMIT 1`,
        )
        .get(...params) as DbFile | undefined;

    return file ?? null;
}
