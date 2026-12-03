import Database from "better-sqlite3";
import { basename, join } from "path";
import { statSync } from "fs";
import { filterSql, validateFilter, replaceTagInFilter, type FilterNode } from "./tagFilter";

// ── Interfaces ───────────────────────────────────────────────────────────────

export interface DbFile {
    id: number;
    content_hash: string;
    path: string;
    filename: string;
    media_type: "photo" | "gif" | "video";
    elo_score: number;
    comparison_count: number;
    /** How unsure the score is, in points; null: never compared (scores.ts). */
    score_sd: number | null;
    /** 1: the score is sure enough, also against the rest of the library. */
    settled: number;
    date_indexed: string;
    mtime: number;
    size: number;
    status: "active" | "missing";
    missing_since: string | null;
    folder_id?: number | null;
    /** Quarter turns counter-clockwise (0–3), a viewing setting: the app
     *  draws the file turned; the file on disk is untouched until baked. */
    rotation: number;
    /** A crop, also only drawn until baked: JSON {x, y, w, h} in 0–1 of the
     *  unturned file, and a: the crop's own width / height in pixels. */
    crop: string | null;
    /** The format exports and bakes write (an extension, ".mp4"), or null
     *  for the file's own. */
    format: string | null;
}

/** An edited copy of a library file, in the Exports folder. Never changed
 *  once made (other apps may point at it); only deleted. */
export interface DbExport {
    id: number;
    /** The library file it was made from (null once that's gone). */
    source_id: number | null;
    source_name: string;
    /** Relative to the library root (inside EXPORTS_DIR). */
    path: string;
    filename: string;
    media_type: "photo" | "gif" | "video";
    content_hash: string;
    size: number;
    /** The source's content and edits it was made from (see editsKey). */
    edits_key: string;
    created: string;
}

export interface DbFolder {
    id: number;
    path: string;
    name: string;
    profile_image_hash: string | null;
    date_added: string;
}

export interface DbTag {
    id: number;
    name: string;
    category_id: number | null;
    /** Position within its category (Tag Manager, quick tags). */
    order_index: number;
    /** 1: meant for full coverage (if its category is too). */
    sweep: number;
    /** Words for the Model: what the tag shows (a head start for a tag
     *  with few answers). */
    description?: string | null;
}

export interface DbTagCategory {
    id: number;
    name: string;
    color: string;
    icon: string;
    order_index: number;
    /** 1: its tags can be meant for full coverage (0 overrides theirs). */
    sweep: number;
}

export interface DbMetadataField {
    id: number;
    name: string;
    type: "string" | "number" | "date" | "url";
}

export interface DbFolderMetadata {
    id: number;
    folder_id: number;
    field_id: number;
    value: string;
}

export interface DbComparison {
    id: number;
    winner_id: number;
    loser_id: number;
    domain_path: string;
    timestamp: string;
    winner_score_before: number | null;
    loser_score_before: number | null;
}

export interface DbFolderMetadata {
    key: string;
    value: string;
    type: "string" | "number" | "date" | "url";
}

// ── Init ─────────────────────────────────────────────────────────────────────

let db: Database.Database | null = null;

export function getDb(): Database.Database {
    if (!db) throw new Error("Database not initialized. Call initDb() first.");
    return db;
}

/** SQL: files a and b aren't in the same collection (a file in none isn't in
 *  the same one as anything). 1 or 0. */
const OUTSIDE = `(a.folder_id IS NULL OR a.folder_id IS NOT b.folder_id)`;

/** Whether a pick between these files is one between collections. */
export function isOutsidePick(fileA: number, fileB: number): boolean {
    const row = getDb()
        .prepare(`SELECT ${OUTSIDE} AS o FROM files a, files b WHERE a.id = ? AND b.id = ?`)
        .get(fileA, fileB) as { o: number } | undefined;
    return row?.o === 1;
}

export function initDb(rootPath: string): Database.Database {
    const dbPath = join(rootPath, "_media_index.db");

    if (db && (db as any).name === dbPath) return db;
    if (db) {
        db.close();
        db = null;
    }

    db = new Database(dbPath);
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");

    // ── Base schema ────────────────────────────────────────────────────────

    db.exec(`
        CREATE TABLE IF NOT EXISTS tag_categories (
            id   INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT    NOT NULL UNIQUE,
            color TEXT   NOT NULL,
            icon  TEXT   NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tags (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT    NOT NULL UNIQUE,
            category_id INTEGER REFERENCES tag_categories(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS metadata_fields (
            id   INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT    NOT NULL UNIQUE,
            type TEXT    NOT NULL DEFAULT 'string'
                CHECK(type IN ('string', 'number', 'date', 'url'))
        );

        CREATE TABLE IF NOT EXISTS folders (
            id                 INTEGER PRIMARY KEY AUTOINCREMENT,
            path               TEXT    NOT NULL UNIQUE,
            name               TEXT    NOT NULL,
            profile_image_hash TEXT,
            date_added         TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS folder_metadata (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
            field_id  INTEGER NOT NULL REFERENCES metadata_fields(id) ON DELETE CASCADE,
            value     TEXT    NOT NULL,
            UNIQUE (folder_id, field_id)
        );

        CREATE TABLE IF NOT EXISTS folder_tags (
            folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
            tag_id    INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (folder_id, tag_id)
        );

        -- A folder's noes: none of its files have the tag (nor any tag that
        -- implies it). A standing rule like folder_tags: files added later
        -- get it too, and removing it sends them back to unchecked. Never
        -- both a folder tag and a folder no for the same folder and tag.
        CREATE TABLE IF NOT EXISTS folder_noes (
            folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
            tag_id    INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (folder_id, tag_id)
        );

        CREATE TABLE IF NOT EXISTS files (
            id               INTEGER PRIMARY KEY AUTOINCREMENT,
            content_hash     TEXT    NOT NULL UNIQUE,
            path             TEXT    NOT NULL,
            filename         TEXT    NOT NULL,
            media_type       TEXT    NOT NULL CHECK(media_type IN ('photo', 'gif', 'video')),
            elo_score        REAL    NOT NULL DEFAULT 1000,
            comparison_count INTEGER NOT NULL DEFAULT 0,
            date_indexed     TEXT    NOT NULL DEFAULT (datetime('now')),
            mtime            INTEGER NOT NULL DEFAULT 0,
            size             INTEGER NOT NULL DEFAULT 0,
            status           TEXT    NOT NULL DEFAULT 'active'
                CHECK(status IN ('active', 'missing')),
            missing_since    TEXT,
            folder_id        INTEGER REFERENCES folders(id) ON DELETE SET NULL,
            rotation         INTEGER NOT NULL DEFAULT 0,
            crop             TEXT,
            format           TEXT
        );

        CREATE TABLE IF NOT EXISTS file_tags (
            file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (file_id, tag_id)
        );

        -- "kitten" implies "cat": every file or folder tagged kitten also
        -- has cat (inherited). Never cyclic (checked when a link is added).
        CREATE TABLE IF NOT EXISTS tag_implications (
            tag_id     INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            implies_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (tag_id, implies_id),
            CHECK (tag_id != implies_id)
        );

        -- Every tag each tag implies, through chains (kitten → cat → animal
        -- gives kitten: cat, animal). Derived from tag_implications by
        -- rebuildTagImplied(); never edited directly.
        CREATE TABLE IF NOT EXISTS tag_implied (
            tag_id     INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            implied_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            PRIMARY KEY (tag_id, implied_id)
        );

        CREATE TABLE IF NOT EXISTS comparisons (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            winner_id   INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            loser_id    INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            domain_path TEXT    NOT NULL,
            timestamp   TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        -- How much each file has been checked for each tag, for coverage.
        -- seconds: time on screen in Sweep with that tag up (the threshold
        -- for a "no" is applied when reading). rejected: the user removed
        -- that tag from the file. passed: stepped past it untagged in a
        -- Sweep pass. rejected and passed are firm noes; seconds are soft.
        -- A yes isn't stored: it's having the tag.
        CREATE TABLE IF NOT EXISTS tag_checks (
            file_id    INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            tag_id     INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
            seconds    REAL    NOT NULL DEFAULT 0,
            rejected   INTEGER NOT NULL DEFAULT 0,
            passed     INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT    NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (file_id, tag_id)
        );

        -- Hearts (S, or a click in Sweep): "place this one properly". A
        -- hearted file is in Compare's queue until it has had 3 picks since
        -- (comparison_count >= base_count + 3) and is settled; hearting it
        -- again puts it back. sessions: how many app sessions hearted it
        -- (the queue goes most-hearted first). Library data (undoable).
        CREATE TABLE IF NOT EXISTS hearts (
            file_id      INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
            base_count   INTEGER NOT NULL DEFAULT 0,
            sessions     INTEGER NOT NULL DEFAULT 1,
            last_session TEXT    NOT NULL DEFAULT '',
            hearted_at   TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        -- Sweep: each file's time on screen without a heart, weighted by the
        -- share of the screen it took up (a skip). The feed shows files with
        -- little of it first. Not undoable (like the old screen seconds).
        CREATE TABLE IF NOT EXISTS sweep_skips (
            file_id    INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
            weight     REAL    NOT NULL DEFAULT 0,
            updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        -- The one unfinished Sweep pass (JSON, see PassContext), so it
        -- can be resumed after the app closes. Cleared when it finishes.
        CREATE TABLE IF NOT EXISTS pass_run (
            id         INTEGER PRIMARY KEY CHECK (id = 1),
            state      TEXT    NOT NULL,
            updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        -- Saved tag filters ("feeds"), as JSON trees (see tagFilter.ts).
        CREATE TABLE IF NOT EXISTS feeds (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            name        TEXT    NOT NULL UNIQUE,
            tree        TEXT    NOT NULL,
            order_index INTEGER NOT NULL DEFAULT 0,
            created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        -- Filters applied recently, newest first by used_at: either a saved
        -- feed (feed_id) or an unsaved tree. See feeds.ts.
        CREATE TABLE IF NOT EXISTS feed_history (
            id      INTEGER PRIMARY KEY AUTOINCREMENT,
            feed_id INTEGER REFERENCES feeds(id) ON DELETE CASCADE,
            tree    TEXT,
            used_at TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_files_hash        ON files(content_hash);
        CREATE INDEX IF NOT EXISTS idx_files_path        ON files(path);
        CREATE INDEX IF NOT EXISTS idx_files_folder      ON files(folder_id);
        CREATE INDEX IF NOT EXISTS idx_file_tags_file    ON file_tags(file_id);
        CREATE INDEX IF NOT EXISTS idx_file_tags_tag     ON file_tags(tag_id);
        CREATE INDEX IF NOT EXISTS idx_folder_tags_folder ON folder_tags(folder_id);
        CREATE INDEX IF NOT EXISTS idx_folder_tags_tag   ON folder_tags(tag_id);
        CREATE INDEX IF NOT EXISTS idx_folder_noes_tag   ON folder_noes(tag_id);
        CREATE INDEX IF NOT EXISTS idx_tags_category     ON tags(category_id);
        CREATE INDEX IF NOT EXISTS idx_tag_implications_implies ON tag_implications(implies_id);
        CREATE INDEX IF NOT EXISTS idx_tag_implied_implied ON tag_implied(implied_id);
        CREATE INDEX IF NOT EXISTS idx_tag_checks_tag    ON tag_checks(tag_id);
    `);

    // ── Migrations (safe to run on every startup) ──────────────────────────

    runMigrations(db);
    createViews(db);
    // Cheap, and repairs a stale table (an older version may have deleted a
    // tag in the middle of a chain).
    rebuildTagImplied();

    // Data migrations (see SCHEMA_VERSION). They delete rows, so the first
    // time they run the database is backed up first. If the backup can't be
    // written (e.g. a full disk), they wait for a later open: the library
    // still opens, and tag reads are correct either way.
    const version = db.pragma("user_version", { simple: true }) as number;
    const migrate =
        version >= SCHEMA_VERSION || backupDb(db, rootPath, "pre-migration");

    // Only top-level folders are collections. Older versions of the watcher
    // made rows for every subfolder; the empty ones are dropped. Ones that
    // carry tags, metadata or a profile image (older versions let you open a
    // subfolder and edit it) are kept untouched.
    db.exec(`
        DELETE FROM folders
        WHERE instr(path, '/') > 0
          AND profile_image_hash IS NULL
          AND id NOT IN (SELECT folder_id FROM folder_tags)
          AND id NOT IN (SELECT folder_id FROM folder_noes)
          AND id NOT IN (SELECT folder_id FROM folder_metadata)
    `);
    // Both idempotent and cheap, so they also run on every open to repair
    // anything that drifted (e.g. a subfolder moved in Finder).
    normalizeFolderIds();
    if (migrate) {
        // Version 2: tags differing only by case/spaces become one tag.
        if (version < 2) mergeCaseDuplicateTags(db);
        // Version 3: Sweep's per-tag screen seconds are gone (Sweep no
        // longer tags); real noes (rejected, passed) stay.
        if (version < 3) {
            db.exec(`
                DELETE FROM tag_checks WHERE rejected = 0 AND passed = 0;
                UPDATE tag_checks SET seconds = 0 WHERE seconds != 0;
            `);
        }
        dropTagsCoveredByInheritance();
        if (version < SCHEMA_VERSION) db.pragma(`user_version = ${SCHEMA_VERSION}`);
    }

    return db;
}

// Data migrations done so far (PRAGMA user_version). 1: inherited folder
// tags. 2: merged case-duplicate tags. 3: Sweep's tag seconds cleared.
const SCHEMA_VERSION = 3;

// Copies the database next to it, before a migration that deletes data.
// Never overwrites an earlier backup. Returns false if it couldn't be made.
function backupDb(db: Database.Database, rootPath: string, label: string): boolean {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = join(rootPath, `_media_index.${label}.${stamp}.db`);
    try {
        db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
        return true;
    } catch (err) {
        console.error("Database backup failed:", err);
        return false;
    }
}

export const countPicks = (): number =>
    (
        getDb()
            .prepare(`SELECT (SELECT COUNT(*) FROM comparisons) + (SELECT COUNT(*) FROM kept_comparisons) AS n`)
            .get() as { n: number }
    ).n;

/** A copy of the database next to it, before all scores are reset. */
export const backupBeforeReset = (rootPath: string): boolean => backupDb(getDb(), rootPath, "before-score-reset");

/** Every pick gone and every score back to the start, as if nothing had ever
 *  been compared. (The scores from before all-picks scoring, old_elo, stay
 *  saved, but count for nothing.) */
export function resetAllScores(): void {
    const db = getDb();
    db.transaction(() => {
        db.exec(`
            DELETE FROM comparisons;
            DELETE FROM kept_comparisons;
            UPDATE files SET elo_score = 1000, comparison_count = 0, score_sd = NULL, settled = 0, base_missing = 0;
        `);
    })();
}

// A file's tags are its own (file_tags), its folder's (folder_tags, through
// files.folder_id), and every tag those imply (tag_implied), combined at
// query time. A tag is never both the file's own and inherited: an own copy
// of an inherited tag is dropped (dropTagsCoveredByInheritance).
// `source`: 0 own, 1 from the folder, 2 implied by another tag. `inherited`
// is 1 for both kinds of inherited tag. A tag can appear more than once.
function createViews(db: Database.Database): void {
    db.exec(`
        DROP VIEW IF EXISTS file_effective_tags;
        CREATE VIEW file_effective_tags AS
            SELECT file_id, tag_id, 0 AS source, 0 AS inherited FROM file_tags
            UNION ALL
            SELECT f.id, ft.tag_id, 1, 1 FROM files f
            JOIN folder_tags ft ON ft.folder_id = f.folder_id
            UNION ALL
            SELECT ft.file_id, ti.implied_id, 2, 1 FROM file_tags ft
            JOIN tag_implied ti ON ti.tag_id = ft.tag_id
            UNION ALL
            SELECT f.id, ti.implied_id, 2, 1 FROM files f
            JOIN folder_tags fo ON fo.folder_id = f.folder_id
            JOIN tag_implied ti ON ti.tag_id = fo.tag_id;

        -- Noes each file gets from its folder: the folder's noes, plus every
        -- tag implying one (not cat rules out kitten, since kitten means
        -- cat). no_tag_id: the folder no it comes from (= tag_id when
        -- direct). A tag can appear more than once.
        DROP VIEW IF EXISTS file_folder_noes;
        CREATE VIEW file_folder_noes AS
            SELECT f.id AS file_id, n.tag_id, n.tag_id AS no_tag_id, n.folder_id
            FROM files f JOIN folder_noes n ON n.folder_id = f.folder_id
            UNION ALL
            SELECT f.id, ti.tag_id, n.tag_id, n.folder_id
            FROM files f JOIN folder_noes n ON n.folder_id = f.folder_id
            JOIN tag_implied ti ON ti.implied_id = n.tag_id;

        -- Noes a file gets from its own noes (hard or pass): a no for cat
        -- is a no for every tag that implies cat (kitten). no_tag_id: the
        -- file's own no it comes from.
        DROP VIEW IF EXISTS file_implied_noes;
        CREATE VIEW file_implied_noes AS
            SELECT c.file_id, ti.tag_id, c.tag_id AS no_tag_id
            FROM tag_checks c JOIN tag_implied ti ON ti.implied_id = c.tag_id
            WHERE c.rejected = 1 OR c.passed = 1;

        -- Every no a file gets from elsewhere (its folder, or its own noes
        -- through links). Like inherited tags: it replaces a file's own no
        -- for the same tag. (A tag the file has still wins.)
        DROP VIEW IF EXISTS file_derived_noes;
        CREATE VIEW file_derived_noes AS
            SELECT file_id, tag_id FROM file_folder_noes
            UNION ALL
            SELECT file_id, tag_id FROM file_implied_noes;
    `);
}

// Every file belongs to its top-level folder ("cats/kittens/a.jpg" is in
// "cats"); files in the library root belong to none. Fixes any folder_id
// that disagrees, e.g. after a subfolder was moved between folders in Finder.
export function normalizeFolderIds(): void {
    const topFolder = `(
        SELECT fo.id FROM folders fo
        WHERE instr(files.path, '/') > 0
          AND fo.path = substr(files.path, 1, instr(files.path, '/') - 1)
    )`;
    getDb()
        .prepare(
            `UPDATE files SET folder_id = ${topFolder}
             WHERE folder_id IS NOT ${topFolder}`,
        )
        .run();
}

// The inheritance rule: a tag a file inherits (from its folder, or implied
// by another of its tags) is never also the file's own, so any own copy is
// deleted. Likewise a folder doesn't keep a tag its other tags imply. Noes
// follow it too: a file's own no (hard or pass) on a tag its folder rules
// out is cleared (Sweep seconds kept), so it only has the folder's.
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

// SQL guard for writing a file's own no (params: file id, tag id): skipped
// when the file already has that no from elsewhere (its folder, or another
// of its own noes through a link).
const NOT_FOLDER_NO = `NOT EXISTS (SELECT 1 FROM file_derived_noes n
                                    WHERE n.file_id = ? AND n.tag_id = ?)`;

function runMigrations(db: Database.Database): void {
    const tableNames = new Set(
        (
            db
                .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
                .all() as { name: string }[]
        ).map((r) => r.name),
    );

    // Migration 1: old string-based tags table → new id-based tags + file_tags
    //
    // Old schema had: tags (file_id INTEGER, tag TEXT, PRIMARY KEY (file_id, tag))
    // New schema has: tags (id, name, category_id) + file_tags (file_id, tag_id)
    //
    // We detect the old schema by checking for a 'tag' column on the tags table,
    // which does not exist in the new schema.
    if (tableNames.has("tags")) {
        const tagCols = new Set(
            (
                db.prepare(`PRAGMA table_info(tags)`).all() as {
                    name: string;
                }[]
            ).map((c) => c.name),
        );

        if (tagCols.has("tag") && !tagCols.has("name")) {
            db.transaction(() => {
                // Collect all distinct tag strings from the old table
                const oldTags = db
                    .prepare(`SELECT DISTINCT tag FROM tags`)
                    .all() as { tag: string }[];

                // Collect all old (file_id, tag) pairs
                const oldFileTags = db
                    .prepare(`SELECT file_id, tag FROM tags`)
                    .all() as { file_id: number; tag: string }[];

                // Drop old tags table and recreate under new schema
                db.exec(`DROP TABLE tags`);
                db.exec(`
                    CREATE TABLE tags (
                        id          INTEGER PRIMARY KEY AUTOINCREMENT,
                        name        TEXT    NOT NULL UNIQUE,
                        category_id INTEGER REFERENCES tag_categories(id) ON DELETE SET NULL
                    );
                    CREATE TABLE IF NOT EXISTS file_tags (
                        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
                        tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
                        PRIMARY KEY (file_id, tag_id)
                    );
                    CREATE INDEX IF NOT EXISTS idx_file_tags_file ON file_tags(file_id);
                    CREATE INDEX IF NOT EXISTS idx_file_tags_tag  ON file_tags(tag_id);
                    CREATE INDEX IF NOT EXISTS idx_tags_category  ON tags(category_id);
                `);

                const insertTag = db.prepare(
                    `INSERT OR IGNORE INTO tags (name) VALUES (?)`,
                );
                const getTagId = db.prepare(
                    `SELECT id FROM tags WHERE name = ?`,
                );
                const insertFileTag = db.prepare(
                    `INSERT OR IGNORE INTO file_tags (file_id, tag_id) VALUES (?, ?)`,
                );

                // Re-insert all distinct tag names
                for (const { tag } of oldTags) {
                    insertTag.run(tag);
                }

                // Re-insert all file→tag relationships
                for (const { file_id, tag } of oldFileTags) {
                    const row = getTagId.get(tag) as { id: number } | undefined;
                    if (row) insertFileTag.run(file_id, row.id);
                }
            })();
        }
    }

    // Migration 2: add folder_id to files if missing
    const fileCols = new Set(
        (
            db.prepare(`PRAGMA table_info(files)`).all() as { name: string }[]
        ).map((c) => c.name),
    );

    if (!fileCols.has("folder_id")) {
        db.exec(
            `ALTER TABLE files ADD COLUMN folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL`,
        );
        db.exec(
            `CREATE INDEX IF NOT EXISTS idx_files_folder ON files(folder_id)`,
        );
    }

    // Migration 3: add status/missing_since to files if missing (carried over
    // from previous migration logic)
    if (!fileCols.has("status")) {
        db.exec(
            `ALTER TABLE files ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'missing'))`,
        );
    }
    if (!fileCols.has("missing_since")) {
        db.exec(`ALTER TABLE files ADD COLUMN missing_since TEXT`);
    }

    if (!fileCols.has("folder_id")) {
        db.pragma("foreign_keys = OFF");
        db.exec(
            `ALTER TABLE files ADD COLUMN folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL`,
        );
        db.exec(
            `CREATE INDEX IF NOT EXISTS idx_files_folder ON files(folder_id)`,
        );
        db.pragma("foreign_keys = ON");
    }

    // Migration 4: add composite indexes for tag usage queries
    const existingIndexes = new Set(
        (
            db
                .prepare(`SELECT name FROM sqlite_master WHERE type='index'`)
                .all() as { name: string }[]
        ).map((r) => r.name),
    );

    if (!existingIndexes.has("idx_files_folder_status")) {
        db.exec(
            `CREATE INDEX idx_files_folder_status ON files(folder_id, status)`,
        );
    }
    if (!existingIndexes.has("idx_files_status")) {
        db.exec(`CREATE INDEX idx_files_status ON files(status)`);
    }

    // Migration 5: add color and icon columns to tag_categories if missing
    const tagCategoryCols = new Set(
        (
            db.prepare(`PRAGMA table_info(tag_categories)`).all() as {
                name: string;
            }[]
        ).map((c) => c.name),
    );

    if (!tagCategoryCols.has("color")) {
        db.exec(`ALTER TABLE tag_categories ADD COLUMN color TEXT`);
    }
    if (!tagCategoryCols.has("icon")) {
        db.exec(`ALTER TABLE tag_categories ADD COLUMN icon TEXT`);
    }

    // Migration 6: add order_index to tag_categories if missing
    const tagCategoryCols2 = new Set(
        (
            db.prepare(`PRAGMA table_info(tag_categories)`).all() as {
                name: string;
            }[]
        ).map((c) => c.name),
    );
    if (!tagCategoryCols2.has("order_index")) {
        // Fixed: was checking tagCategoryCols and "icon"
        db.exec(
            `ALTER TABLE tag_categories ADD COLUMN order_index INTEGER DEFAULT 0`,
        );
        // Initialize order_index based on existing IDs for deterministic ordering
        db.exec(
            `UPDATE tag_categories SET order_index = id WHERE order_index = 0`,
        );
    }

    // Migration 6b: quick tags. Categories can be left out of the quick tag
    // bar, and tags get an order within their category (the bar's hotkeys
    // follow it). Existing tags start alphabetical, the order they showed in.
    const categoryCols3 = new Set(
        (
            db.prepare(`PRAGMA table_info(tag_categories)`).all() as {
                name: string;
            }[]
        ).map((c) => c.name),
    );
    // quick_tags is no longer used (Quick tags was removed); the column stays
    // so older libraries open unchanged.
    if (!categoryCols3.has("quick_tags")) {
        db.exec(
            `ALTER TABLE tag_categories ADD COLUMN quick_tags INTEGER NOT NULL DEFAULT 1`,
        );
    }
    const tagCols2 = new Set(
        (
            db.prepare(`PRAGMA table_info(tags)`).all() as { name: string }[]
        ).map((c) => c.name),
    );
    if (!tagCols2.has("order_index")) {
        db.transaction(() => {
            db.exec(
                `ALTER TABLE tags ADD COLUMN order_index INTEGER NOT NULL DEFAULT 0`,
            );
            db.exec(
                `UPDATE tags SET order_index = (
                    SELECT COUNT(*) FROM tags t2
                    WHERE t2.category_id IS tags.category_id AND t2.name < tags.name
                )`,
            );
        })();
    }

    // Migration 6c: tags and categories can be left out of Sweep (its random
    // picks and tag list). Everything starts in.
    if (!new Set(
        (db.prepare(`PRAGMA table_info(tags)`).all() as { name: string }[]).map((c) => c.name),
    ).has("sweep")) {
        db.exec(`ALTER TABLE tags ADD COLUMN sweep INTEGER NOT NULL DEFAULT 1`);
    }
    if (!new Set(
        (db.prepare(`PRAGMA table_info(tag_categories)`).all() as { name: string }[]).map((c) => c.name),
    ).has("sweep")) {
        db.exec(`ALTER TABLE tag_categories ADD COLUMN sweep INTEGER NOT NULL DEFAULT 1`);
    }

    // Migration 7: remember each file's score before a comparison, so the
    // comparison can be undone. Older rows leave these NULL (not undoable).
    const comparisonCols = new Set(
        (
            db.prepare(`PRAGMA table_info(comparisons)`).all() as {
                name: string;
            }[]
        ).map((c) => c.name),
    );
    if (!comparisonCols.has("winner_score_before")) {
        db.exec(`ALTER TABLE comparisons ADD COLUMN winner_score_before REAL`);
    }
    if (!comparisonCols.has("loser_score_before")) {
        db.exec(`ALTER TABLE comparisons ADD COLUMN loser_score_before REAL`);
    }

    // Migration 7b: whether a pick was between files of different collections
    // when it was made (see OUTSIDE), so filing them elsewhere later doesn't
    // change it. Picks made before are filled in once, by where the files
    // are at this point.
    if (!comparisonCols.has("outside")) {
        normalizeFolderIds(); // (where they really are)
        db.transaction(() => {
            db.exec(`ALTER TABLE comparisons ADD COLUMN outside INTEGER NOT NULL DEFAULT 0`);
            db.exec(
                `UPDATE comparisons SET outside = COALESCE(
                    (SELECT ${OUTSIDE} FROM files a, files b WHERE a.id = winner_id AND b.id = loser_id), 0)`,
            );
        })();
    }

    // Migration 7c: what a pick counts for (less than 1 in an ordered three).
    if (!comparisonCols.has("weight")) {
        db.exec(`ALTER TABLE comparisons ADD COLUMN weight REAL NOT NULL DEFAULT 1`);
    }

    // Migration 8: a third kind of check, the pass no (stepped past a file
    // untagged in a Sweep pass). Kept apart from rejected so it can be
    // counted differently later without losing anything.
    if (!new Set(
        (db.prepare(`PRAGMA table_info(tag_checks)`).all() as { name: string }[]).map((c) => c.name),
    ).has("passed")) {
        db.exec(`ALTER TABLE tag_checks ADD COLUMN passed INTEGER NOT NULL DEFAULT 0`);
    }

    // Migration 9: rotation as a viewing setting (quarter turns, see
    // DbFile.rotation). Files rotated before were rewritten: 0 is right.
    if (!fileCols.has("rotation")) {
        db.exec(`ALTER TABLE files ADD COLUMN rotation INTEGER NOT NULL DEFAULT 0`);
    }

    // Migration 10: more edits kept in the library (see DbFile.crop /
    // DbFile.format), and exports: edited copies in the Exports folder.
    if (!fileCols.has("crop")) db.exec(`ALTER TABLE files ADD COLUMN crop TEXT`);
    if (!fileCols.has("format")) db.exec(`ALTER TABLE files ADD COLUMN format TEXT`);
    db.exec(`
        CREATE TABLE IF NOT EXISTS exports (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            source_id    INTEGER,
            source_name  TEXT    NOT NULL,
            path         TEXT    NOT NULL,
            filename     TEXT    NOT NULL,
            media_type   TEXT    NOT NULL,
            content_hash TEXT    NOT NULL,
            size         INTEGER NOT NULL DEFAULT 0,
            edits_key    TEXT    NOT NULL,
            created      TEXT    NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_exports_source ON exports(source_id, edits_key);
    `);

    // Migration 14: duplicate groups set aside (the Model's "Ignore"), as
    // pairs of files (a < b).
    db.exec(`
        CREATE TABLE IF NOT EXISTS duplicate_ignores (
            a INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            b INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            PRIMARY KEY (a, b)
        )
    `);

    // Migration 14: search refinements ("not this" / "more like this"), per
    // search words (lower case, spaces evened). Not undo-tracked: the
    // search's Refined list is where they're taken back.
    db.exec(`
        CREATE TABLE IF NOT EXISTS search_marks (
            query   TEXT    NOT NULL,
            file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            kind    TEXT    NOT NULL CHECK (kind IN ('yes', 'no')),
            at      INTEGER NOT NULL,
            PRIMARY KEY (query, file_id)
        );
    `);

    // Migration 15: search history (searches used: Enter, a result opened or
    // marked), per search words as marks are kept.
    db.exec(`
        CREATE TABLE IF NOT EXISTS search_history (
            query TEXT    PRIMARY KEY,
            text  TEXT    NOT NULL,
            at    INTEGER NOT NULL
        );
    `);

    // Migration 13: a tag's description, for the Model.
    if (!(db.prepare(`PRAGMA table_info(tags)`).all() as { name: string }[]).some((c) => c.name === "description")) {
        db.exec(`ALTER TABLE tags ADD COLUMN description TEXT`);
    }

    // Migration 12: where in a video a tag is (a model round's "yes, here").
    // Not undo-tracked: a moment only counts while the file has the tag, so
    // undoing the yes undoes it; content_hash: a changed file drops it.
    db.exec(`
        CREATE TABLE IF NOT EXISTS tag_moments (
            file_id      INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            tag_id       INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            t            REAL    NOT NULL,
            content_hash TEXT    NOT NULL,
            PRIMARY KEY (file_id, tag_id)
        );
    `);

    // Migration 11: scores from all picks together (scores.ts). The scores
    // and counts as they were are kept (old_elo, old_count), untouched, so
    // it can be taken back. base_missing: how many of a file's picks aren't
    // in the history any more (with files removed since): its old score
    // stands in for those. kept_comparisons: picks with files removed from
    // the library from now on.
    db.exec(`
        CREATE TABLE IF NOT EXISTS kept_comparisons (
            id        INTEGER PRIMARY KEY,
            winner_id INTEGER NOT NULL,
            loser_id  INTEGER NOT NULL,
            outside   INTEGER NOT NULL DEFAULT 0,
            weight    REAL    NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS idx_comparisons_winner ON comparisons(winner_id);
        CREATE INDEX IF NOT EXISTS idx_comparisons_loser ON comparisons(loser_id);
    `);
    if (
        !(db.prepare(`PRAGMA table_info(kept_comparisons)`).all() as { name: string }[]).some(
            (c) => c.name === "outside",
        )
    ) {
        db.exec(`ALTER TABLE kept_comparisons ADD COLUMN outside INTEGER NOT NULL DEFAULT 0`);
    }
    if (
        !(db.prepare(`PRAGMA table_info(kept_comparisons)`).all() as { name: string }[]).some((c) => c.name === "weight")
    ) {
        db.exec(`ALTER TABLE kept_comparisons ADD COLUMN weight REAL NOT NULL DEFAULT 1`);
    }
    if (!fileCols.has("settled")) {
        db.exec(`ALTER TABLE files ADD COLUMN settled INTEGER NOT NULL DEFAULT 0`);
    }
    if (!fileCols.has("old_elo")) {
        db.transaction(() => {
            db.exec(`
                ALTER TABLE files ADD COLUMN old_elo REAL;
                ALTER TABLE files ADD COLUMN old_count INTEGER;
                ALTER TABLE files ADD COLUMN base_missing INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE files ADD COLUMN score_sd REAL;
                UPDATE files SET old_elo = elo_score, old_count = comparison_count,
                    base_missing = MAX(0, comparison_count
                        - (SELECT COUNT(*) FROM comparisons WHERE winner_id = files.id)
                        - (SELECT COUNT(*) FROM comparisons WHERE loser_id = files.id));
            `);
        })();
    }
}

export function closeDb(): void {
    if (db) {
        db.close();
        db = null;
    }
}

// ── Folder queries ───────────────────────────────────────────────────────────

export function upsertFolder(path: string, name: string): DbFolder {
    const db = getDb();
    db.prepare(
        `INSERT INTO folders (path, name) VALUES (?, ?)
         ON CONFLICT(path) DO UPDATE SET name = excluded.name`,
    ).run(path, name);
    return db
        .prepare(`SELECT * FROM folders WHERE path = ?`)
        .get(path) as DbFolder;
}

export function getFolderByPath(path: string): DbFolder | undefined {
    return getDb().prepare(`SELECT * FROM folders WHERE path = ?`).get(path) as
        | DbFolder
        | undefined;
}

export function getAllFolders(): DbFolder[] {
    return getDb()
        .prepare(`SELECT * FROM folders ORDER BY path`)
        .all() as DbFolder[];
}

export function setFolderProfileImage(
    folderId: number,
    hash: string | null,
): void {
    getDb()
        .prepare(`UPDATE folders SET profile_image_hash = ? WHERE id = ?`)
        .run(hash, folderId);
}

export function deleteFolderByPath(path: string): void {
    getDb().prepare(`DELETE FROM folders WHERE path = ?`).run(path);
}

// A deleted folder's rows, and any left for its subfolders: its tags,
// metadata and profile image go with them (cascade).
export function deleteFolderTree(path: string): void {
    getDb()
        .prepare(`DELETE FROM folders WHERE path = ? OR path LIKE ? ESCAPE '\\'`)
        .run(path, folderLikePattern(path));
}

export function renameFolderPath(oldPath: string, newPath: string): void {
    const db = getDb();
    db.transaction(() => {
        // Folder rows outlive their directory (so tags survive a folder being
        // moved out and back). A leftover row at the new path belongs to a
        // folder that's gone; the renamed folder replaces it.
        db.prepare(`DELETE FROM folders WHERE path = ? AND path != ?`).run(
            newPath,
            oldPath,
        );
        db.prepare(`UPDATE folders SET path = ?, name = ? WHERE path = ?`).run(
            newPath,
            basename(newPath),
            oldPath,
        );
    })();
}

// ── Folder tag queries ───────────────────────────────────────────────────────

// A folder's tags: its own, then the ones they imply (`inherited`, with
// `inheritedVia` naming an own tag that implies it).
export function getTagsForFolder(folderId: number): FileTag[] {
    const db = getDb();
    const own = db
        .prepare(
            `SELECT t.* FROM tags t
             JOIN folder_tags ft ON ft.tag_id = t.id
             WHERE ft.folder_id = ?`,
        )
        .all(folderId) as DbTag[];
    const implied = db
        .prepare(
            `SELECT t.*, MIN(via.name) AS inheritedVia FROM folder_tags fo
             JOIN tag_implied ti ON ti.tag_id = fo.tag_id
             JOIN tags t ON t.id = ti.implied_id
             JOIN tags via ON via.id = fo.tag_id
             WHERE fo.folder_id = ?
               AND ti.implied_id NOT IN (SELECT tag_id FROM folder_tags WHERE folder_id = ?)
             GROUP BY t.id`,
        )
        .all(folderId, folderId) as (DbTag & { inheritedVia: string })[];
    return [
        ...own.map((t) => ({ ...t, inherited: false })),
        ...implied.map((t) => ({ ...t, inherited: true })),
    ];
}

export type FolderRuleResult = { ok: true } | { ok: false; error: string };

// A folder that says both "has X" and "not Y" where X is Y or implies it
// can't be resolved, so it's never allowed. The first such clash (in one
// folder, or anywhere), for the error message.
function folderContradiction(
    folderId?: number,
): { folder: string; yes: string; no: string } | undefined {
    return getDb()
        .prepare(
            `SELECT fo.name AS folder, ty.name AS yes, tn.name AS no
             FROM folder_tags y
             JOIN folder_noes n ON n.folder_id = y.folder_id
             JOIN folders fo ON fo.id = y.folder_id
             JOIN tags ty ON ty.id = y.tag_id
             JOIN tags tn ON tn.id = n.tag_id
             WHERE (y.tag_id = n.tag_id OR EXISTS (
                       SELECT 1 FROM tag_implied ti
                       WHERE ti.tag_id = y.tag_id AND ti.implied_id = n.tag_id))
               ${folderId != null ? "AND y.folder_id = ?" : ""}
             LIMIT 1`,
        )
        .get(...(folderId != null ? [folderId] : [])) as
        | { folder: string; yes: string; no: string }
        | undefined;
}

// Names are marked for the renderer (InlineRefs RichText): "tag", «folder».
function contradictionMessage(c: { folder: string; yes: string; no: string }): string {
    return c.yes === c.no
        ? `«${c.folder}» can't both have "${c.yes}" and not have it.`
        : `«${c.folder}» has "${c.yes}", which means "${c.no}", and "${c.no}" is not allowed there. Remove "${c.yes}" from the folder first.`;
}

/** Thrown inside a transaction to roll it back with a message. */
class RuleError extends Error {}

// Adding a folder tag swaps out a folder no for the same tag. No-op when
// the folder's other tags already imply it. Files in the folder now inherit
// the tag (and whatever it implies), so their own copies go.
export function addTagToFolder(folderId: number, tagId: number): FolderRuleResult {
    const db = getDb();
    try {
        db.transaction(() => {
            db.prepare(`DELETE FROM folder_noes WHERE folder_id = ? AND tag_id = ?`).run(
                folderId,
                tagId,
            );
            db.prepare(
                `INSERT OR IGNORE INTO folder_tags (folder_id, tag_id)
                 SELECT ?, ?
                 WHERE NOT EXISTS (
                     SELECT 1 FROM folder_tags fo
                     JOIN tag_implied ti ON ti.tag_id = fo.tag_id
                     WHERE fo.folder_id = ? AND ti.implied_id = ?
                 )`,
            ).run(folderId, tagId, folderId, tagId);
            const clash = folderContradiction(folderId);
            if (clash) throw new RuleError(contradictionMessage(clash));
            dropTagsCoveredByInheritance({ folderId });
            clearNoesUnderFolderTag(folderId, tagId);
        })();
    } catch (err) {
        if (err instanceof RuleError) return { ok: false, error: err.message };
        throw err;
    }
    return { ok: true };
}

// SQL (alias c = a tag_checks row): the tag (the 1st parameter) is c's
// tag or implies it.
const GIVES_C_TAG = `(c.tag_id = ? OR EXISTS (
    SELECT 1 FROM tag_implied ti WHERE ti.tag_id = ? AND ti.implied_id = c.tag_id))`;

// A new folder tag wins over its files' own noes: a hard no or pass no on
// it (or a tag it implies) is cleared; any Sweep seconds stay. Only on a
// deliberate act the user confirmed, so no conflict is left behind. Noes
// under the folder's other tags are left alone.
function clearNoesUnderFolderTag(folderId: number, tagId: number): void {
    getDb()
        .prepare(
            `UPDATE tag_checks AS c SET rejected = 0, passed = 0, updated_at = datetime('now')
             WHERE (c.rejected = 1 OR c.passed = 1)
               AND c.file_id IN (SELECT id FROM files WHERE folder_id = ?)
               AND ${GIVES_C_TAG}`,
        )
        .run(folderId, tagId, tagId);
}

/** What adding a folder tag would clear, for the confirm: files in the
 *  folder marked no for the tag (or a tag it implies). */
export interface FolderTagPreview {
    /** It replaces the folder's no for the same tag. */
    swap: boolean;
    /** Noes cleared, per tag. */
    cleared: { name: string; files: number }[];
    /** Active files losing at least one no (count, and some names). */
    files: number;
    names: string[];
    affected: AffectedFile[];
}

// Found by adding it and rolling back, like previewFolderNo.
export function previewFolderTag(
    folderId: number,
    tagId: number,
): FolderTagPreview | { error: string } {
    const db = getDb();
    const swap = !!db
        .prepare(`SELECT 1 FROM folder_noes WHERE folder_id = ? AND tag_id = ?`)
        .get(folderId, tagId);
    db.exec("SAVEPOINT preview_folder_tag");
    try {
        db.prepare(`DELETE FROM folder_noes WHERE folder_id = ? AND tag_id = ?`).run(folderId, tagId);
        db.prepare(`INSERT OR IGNORE INTO folder_tags (folder_id, tag_id) VALUES (?, ?)`).run(
            folderId,
            tagId,
        );
        const clash = folderContradiction(folderId);
        if (clash) return { error: contradictionMessage(clash) };
        const rows = db
            .prepare(
                `SELECT c.file_id, c.tag_id, f.filename FROM tag_checks c
                 JOIN files f ON f.id = c.file_id
                 WHERE f.folder_id = ? AND f.status = 'active'
                   AND (c.rejected = 1 OR c.passed = 1) AND ${GIVES_C_TAG}
                 ORDER BY f.filename`,
            )
            .all(folderId, tagId, tagId) as { file_id: number; tag_id: number; filename: string }[];
        const { removed, files } = summarizeRemoved(rows);
        const names = [...new Map(rows.map((r) => [r.file_id, r.filename])).values()];
        return {
            swap,
            cleared: removed,
            files,
            names: names.slice(0, 20),
            affected: affectedFiles([], rows),
        };
    } finally {
        db.exec("ROLLBACK TO preview_folder_tag");
        db.exec("RELEASE preview_folder_tag");
    }
}

export function removeTagFromFolder(folderId: number, tagId: number): void {
    getDb()
        .prepare(`DELETE FROM folder_tags WHERE folder_id = ? AND tag_id = ?`)
        .run(folderId, tagId);
}

// ── Folder noes ──────────────────────────────────────────────────────────────

/** The folder's noes (not the tags they rule out through implications). */
export function getNoesForFolder(folderId: number): DbTag[] {
    return getDb()
        .prepare(
            `SELECT t.* FROM tags t JOIN folder_noes n ON n.tag_id = t.id
             WHERE n.folder_id = ? ORDER BY t.name`,
        )
        .all(folderId) as DbTag[];
}

// The folder's noes win over its files' own tags: an own tag the folder
// rules out (directly, or because it implies a ruled-out tag) is deleted.
// No hard no is left behind: the folder rule is the no. Only called on a
// deliberate act (adding a folder no, a move the user confirmed), never
// as a side effect, so nothing disappears unseen.
function enforceFolderNoes(scope: { fileId?: number; folderId?: number }): void {
    const where =
        scope.fileId != null
            ? { sql: "file_tags.file_id = ?", params: [scope.fileId] }
            : {
                  sql: "file_tags.file_id IN (SELECT id FROM files WHERE folder_id = ?)",
                  params: [scope.folderId],
              };
    getDb()
        .prepare(
            `DELETE FROM file_tags
             WHERE ${where.sql}
               AND EXISTS (SELECT 1 FROM file_folder_noes n
                           WHERE n.file_id = file_tags.file_id AND n.tag_id = file_tags.tag_id)`,
        )
        .run(...where.params);
}

/** What adding a folder no would take off files, for the confirm. */
export interface FolderNoPreview {
    /** It replaces the folder's tag of the same name. */
    swap: boolean;
    /** Own tags removed, per tag (active files). */
    removed: { name: string; files: number }[];
    /** Active files losing at least one tag. */
    files: number;
    affected: AffectedFile[];
}

function applyFolderNo(folderId: number, tagId: number): void {
    const db = getDb();
    db.prepare(`DELETE FROM folder_tags WHERE folder_id = ? AND tag_id = ?`).run(folderId, tagId);
    db.prepare(`INSERT OR IGNORE INTO folder_noes (folder_id, tag_id) VALUES (?, ?)`).run(
        folderId,
        tagId,
    );
    const clash = folderContradiction(folderId);
    if (clash) throw new RuleError(contradictionMessage(clash));
    enforceFolderNoes({ folderId });
    dropTagsCoveredByInheritance({ folderId });
}

// Found by making the change and rolling it back, so it can't disagree with
// what actually happens.
export function previewFolderNo(
    folderId: number,
    tagId: number,
): FolderNoPreview | { error: string } {
    const db = getDb();
    const ownTags = () =>
        db
            .prepare(
                `SELECT ft.file_id, ft.tag_id FROM file_tags ft
                 JOIN files f ON f.id = ft.file_id
                 WHERE f.folder_id = ? AND f.status = 'active'`,
            )
            .all(folderId) as { file_id: number; tag_id: number }[];
    const swap = !!db
        .prepare(`SELECT 1 FROM folder_tags WHERE folder_id = ? AND tag_id = ?`)
        .get(folderId, tagId);
    const before = ownTags();
    let after = before;
    db.exec("SAVEPOINT preview_folder_no");
    try {
        applyFolderNo(folderId, tagId);
        after = ownTags();
    } catch (err) {
        if (err instanceof RuleError) return { error: err.message };
        throw err;
    } finally {
        db.exec("ROLLBACK TO preview_folder_no");
        db.exec("RELEASE preview_folder_no");
    }
    const kept = new Set(after.map((r) => `${r.file_id}:${r.tag_id}`));
    const gone = before.filter((r) => !kept.has(`${r.file_id}:${r.tag_id}`));
    return { swap, ...summarizeRemoved(gone), affected: affectedFiles(gone) };
}

/** One file a pending change touches, for the confirm's file list: the
 *  own tags it loses and the noes cleared on it (tag names). */
export interface AffectedFile {
    fileId: number;
    loses: string[];
    cleared: string[];
}

// Active files only, each once, tag names sorted.
function affectedFiles(
    loses: { file_id: number; tag_id: number }[],
    cleared: { file_id: number; tag_id: number }[] = [],
): AffectedFile[] {
    const active = getDb().prepare(`SELECT 1 FROM files WHERE id = ? AND status = 'active'`);
    const byFile = new Map<number, AffectedFile>();
    const add = (rows: { file_id: number; tag_id: number }[], key: "loses" | "cleared") => {
        for (const r of rows) {
            let f = byFile.get(r.file_id);
            if (!f) {
                if (!active.get(r.file_id)) continue;
                f = { fileId: r.file_id, loses: [], cleared: [] };
                byFile.set(r.file_id, f);
            }
            const name = tagName(r.tag_id) ?? "?";
            if (!f[key].includes(name)) f[key].push(name);
        }
    };
    add(loses, "loses");
    add(cleared, "cleared");
    for (const f of byFile.values()) {
        f.loses.sort();
        f.cleared.sort();
    }
    return [...byFile.values()];
}

function summarizeRemoved(gone: { file_id: number; tag_id: number }[]): {
    removed: { name: string; files: number }[];
    files: number;
} {
    const byTag = new Map<number, number>();
    for (const r of gone) byTag.set(r.tag_id, (byTag.get(r.tag_id) ?? 0) + 1);
    const removed = [...byTag].map(([id, files]) => ({ name: tagName(id) ?? "?", files }));
    removed.sort((a, b) => b.files - a.files || a.name.localeCompare(b.name));
    return { removed, files: new Set(gone.map((r) => r.file_id)).size };
}

// Adding a folder no swaps out the folder's tag of the same name, and takes
// the tags it rules out off the folder's files. Refused when the folder's
// other tags would contradict it.
export function addFolderNo(folderId: number, tagId: number): FolderRuleResult {
    const db = getDb();
    try {
        db.transaction(() => applyFolderNo(folderId, tagId))();
    } catch (err) {
        if (err instanceof RuleError) return { ok: false, error: err.message };
        throw err;
    }
    return { ok: true };
}

export function removeFolderNo(folderId: number, tagId: number): void {
    getDb()
        .prepare(`DELETE FROM folder_noes WHERE folder_id = ? AND tag_id = ?`)
        .run(folderId, tagId);
}

/** Own tags of this file that a folder's noes rule out (names). */
export function tagsRuledOutByFolder(fileId: number, folderId: number): string[] {
    return (
        getDb()
            .prepare(
                `SELECT DISTINCT t.name FROM file_tags ft
                 JOIN tags t ON t.id = ft.tag_id
                 WHERE ft.file_id = ?
                   AND (ft.tag_id IN (SELECT tag_id FROM folder_noes WHERE folder_id = ?)
                        OR EXISTS (SELECT 1 FROM tag_implied ti
                                   JOIN folder_noes n ON n.tag_id = ti.implied_id
                                   WHERE n.folder_id = ? AND ti.tag_id = ft.tag_id))
                 ORDER BY t.name`,
            )
            .all(fileId, folderId, folderId) as { name: string }[]
    ).map((r) => r.name);
}

// A file's own noes (hard or pass) on tags a folder gives (as a folder tag,
// or one a folder tag implies): moving it there would clear them.
export function noesGivenByFolder(fileId: number, folderId: number): string[] {
    return (
        getDb()
            .prepare(
                `SELECT DISTINCT t.name FROM tag_checks c
                 JOIN tags t ON t.id = c.tag_id
                 WHERE c.file_id = ? AND (c.rejected = 1 OR c.passed = 1)
                   AND EXISTS (
                       SELECT 1 FROM folder_tags fo
                       WHERE fo.folder_id = ?
                         AND (fo.tag_id = c.tag_id OR EXISTS (
                             SELECT 1 FROM tag_implied ti
                             WHERE ti.tag_id = fo.tag_id AND ti.implied_id = c.tag_id)))
                 ORDER BY t.name`,
            )
            .all(fileId, folderId) as { name: string }[]
    ).map((r) => r.name);
}

export function getTagsForFolderByPath(folderPath: string): FileTag[] {
    const folder = getFolderByPath(folderPath);
    if (!folder) return [];
    return getTagsForFolder(folder.id);
}

export function removeTagFromFolderByPath(
    folderPath: string,
    tagName: string,
): void {
    const folder = getFolderByPath(folderPath);
    if (!folder) return;
    const tag = getTagByName(tagName);
    if (!tag) return;
    removeTagFromFolder(folder.id, tag.id);
}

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

// Move a tracked file to a new path/folder in one go (used for in-app moves;
// the watcher is told to ignore the filesystem events). It now inherits the
// new folder's tags, and loses the old one's. `enforceNoes`: the user
// confirmed the new folder's rules winning: own tags its noes rule out come
// off, and own noes on tags it gives are cleared (Sweep seconds kept).
// Otherwise they stay (and show as a conflict).
export function moveFileRecord(
    fileId: number,
    newRelativePath: string,
    newFilename: string,
    folderId: number | null,
    enforceNoes = false,
): void {
    const db = getDb();
    db.transaction(() => {
        db.prepare(
            `UPDATE files SET path = ?, filename = ?, folder_id = ? WHERE id = ?`,
        ).run(newRelativePath, newFilename, folderId, fileId);
        dropTagsCoveredByInheritance({ fileId });
        if (enforceNoes) {
            enforceFolderNoes({ fileId });
            db.prepare(
                `UPDATE tag_checks AS c SET rejected = 0, passed = 0, updated_at = datetime('now')
                 WHERE c.file_id = ? AND (c.rejected = 1 OR c.passed = 1) AND ${FOLDER_GIVES}`,
            ).run(fileId);
        }
    })();
}

// ── Folder metadata queries ──────────────────────────────────────────────────

export function setFolderMetadata(
    folderId: number,
    fieldId: number,
    value: string,
): void {
    getDb()
        .prepare(
            `INSERT INTO folder_metadata (folder_id, field_id, value) VALUES (?, ?, ?)
             ON CONFLICT(folder_id, field_id) DO UPDATE SET value = excluded.value`,
        )
        .run(folderId, fieldId, value);
}

export function getFolderMetadata(
    folderId: number,
): (DbFolderMetadata & { field_name: string; field_type: string })[] {
    return getDb()
        .prepare(
            `SELECT fm.*, mf.name AS field_name, mf.type AS field_type
             FROM folder_metadata fm
             JOIN metadata_fields mf ON mf.id = fm.field_id
             WHERE fm.folder_id = ?`,
        )
        .all(folderId) as (DbFolderMetadata & {
        field_name: string;
        field_type: string;
    })[];
}

export function deleteFolderMetadata(folderId: number, fieldId: number): void {
    getDb()
        .prepare(
            `DELETE FROM folder_metadata WHERE folder_id = ? AND field_id = ?`,
        )
        .run(folderId, fieldId);
}

// ── Metadata field queries ───────────────────────────────────────────────────

export function upsertMetadataField(
    name: string,
    type: DbMetadataField["type"],
): DbMetadataField {
    const db = getDb();
    db.prepare(
        `INSERT INTO metadata_fields (name, type) VALUES (?, ?)
         ON CONFLICT(name) DO UPDATE SET type = excluded.type`,
    ).run(name, type);
    return db
        .prepare(`SELECT * FROM metadata_fields WHERE name = ?`)
        .get(name) as DbMetadataField;
}

export function getAllMetadataFields(): DbMetadataField[] {
    return getDb()
        .prepare(`SELECT * FROM metadata_fields ORDER BY name`)
        .all() as DbMetadataField[];
}

// Path-based wrappers for IPC layer
export function getFolderMetadataByPath(
    folderPath: string,
): { key: string; value: string; type: string }[] {
    const folder = getFolderByPath(folderPath);
    if (!folder) return [];
    return getFolderMetadata(folder.id).map((f) => ({
        key: f.field_name,
        value: f.value,
        type: f.field_type,
    }));
}

export function setFolderMetadataField(
    folderPath: string,
    key: string,
    value: string,
    type: DbMetadataField["type"] = "string",
): void {
    const folder = upsertFolder(folderPath, basename(folderPath));
    const field = upsertMetadataField(key, type);
    setFolderMetadata(folder.id, field.id, value);
}

export function deleteFolderMetadataField(
    folderPath: string,
    key: string,
): void {
    const folder = getFolderByPath(folderPath);
    if (!folder) return;
    const field = getDb()
        .prepare(`SELECT * FROM metadata_fields WHERE name = ?`)
        .get(key) as DbMetadataField | undefined;
    if (!field) return;
    deleteFolderMetadata(folder.id, field.id);
}

export function getAllMetadataFieldNames(): string[] {
    return getAllMetadataFields().map((f) => f.name);
}

export function setFolderProfileImageByPath(
    folderPath: string,
    hash: string | null,
): void {
    const folder = getFolderByPath(folderPath);
    if (!folder) return;
    setFolderProfileImage(folder.id, hash);
}

// ── Tag queries ──────────────────────────────────────────────────────────────

// Tag names are lowercased and trimmed, with single spaces inside ("Big  Cat "
// is "big cat"): the tag pointer's search takes two spaces in a row as a pick.
export function normalizeTagName(name: string): string {
    return name.trim().replace(/\s+/g, " ").toLowerCase();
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
            `INSERT INTO tag_checks (file_id, tag_id, seconds, rejected, passed, updated_at)
             SELECT file_id, ?, seconds, rejected, passed, updated_at
             FROM tag_checks WHERE tag_id = ?
             ON CONFLICT (file_id, tag_id) DO UPDATE SET
                 seconds  = max(seconds, excluded.seconds),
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
function mergeCaseDuplicateTags(db: Database.Database): void {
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

export function getTagByName(name: string): DbTag | undefined {
    return getDb()
        .prepare(`SELECT * FROM tags WHERE name = ?`)
        .get(normalizeTagName(name)) as DbTag | undefined;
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

// ── Tag implication queries ──────────────────────────────────────────────────
// "kitten" implies "cat": anything tagged kitten inherits cat (see
// file_effective_tags and dropTagsCoveredByInheritance).

export interface TagImplication {
    tag_id: number;
    implies_id: number;
}

export function getTagImplications(): TagImplication[] {
    return getDb()
        .prepare(`SELECT tag_id, implies_id FROM tag_implications`)
        .all() as TagImplication[];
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

export type TagImplicationResult = { ok: true } | { ok: false; error: string };

function tagName(id: number): string | undefined {
    return (
        getDb().prepare(`SELECT name FROM tags WHERE id = ?`).get(id) as
            | { name: string }
            | undefined
    )?.name;
}

// Why `tagId` can't imply `impliesId`, or null if it can.
function implicationError(tagId: number, impliesId: number): string | null {
    const tag = tagName(tagId);
    const implies = tagName(impliesId);
    if (tag === undefined || implies === undefined) return "That tag no longer exists.";
    if (tagId === impliesId) return "A tag can't imply itself.";
    const circular = getDb()
        .prepare(`SELECT 1 FROM tag_implied WHERE tag_id = ? AND implied_id = ?`)
        .get(impliesId, tagId);
    if (circular) {
        return `"${implies}" already implies "${tag}", so "${tag}" can't imply "${implies}".`;
    }
    return null;
}

function linkTags(tagId: number, impliesId: number): void {
    getDb()
        .prepare(
            `INSERT OR IGNORE INTO tag_implications (tag_id, implies_id) VALUES (?, ?)`,
        )
        .run(tagId, impliesId);
    rebuildTagImplied();
    dropTagsCoveredByInheritance();
}

function unlinkTags(tagId: number, impliesId: number): void {
    getDb()
        .prepare(`DELETE FROM tag_implications WHERE tag_id = ? AND implies_id = ?`)
        .run(tagId, impliesId);
    rebuildTagImplied();
}

// What a new link clashes with, worked out as it's applied. The link wins
// over folder rules it contradicts, and folder rules win over files:
//  (i)   a folder whose tag now implies one of its noes: that no comes off;
//  (ii)  a file's own no (hard or pass) on a tag it now inherits (from its
//        folder, or through a link from its own tags): the no is cleared
//        (Sweep seconds kept);
//  (iii) a file's own tag its folder's no now rules out: the tag comes off.
// Only what the link newly causes is touched: older conflicts (files moved
// in Finder) stay as they are.
interface LinkClashes {
    folderNoes: { folder: string; path: string; tag: string }[];
    noesCleared: { file_id: number; tag_id: number }[];
    tagsRemoved: { file_id: number; tag_id: number }[];
}

function linkWithRules(tagId: number, impliesId: number): LinkClashes {
    const db = getDb();
    const pairs = (sql: string) =>
        db.prepare(sql).all() as { file_id: number; tag_id: number }[];
    // Own noes on tags the file inherits (its folder's, or linked from its
    // own or its folder's tags).
    const noesUnderFolderTags = () =>
        pairs(
            `SELECT c.file_id, c.tag_id FROM tag_checks c
             WHERE (c.rejected = 1 OR c.passed = 1)
               AND EXISTS (SELECT 1 FROM file_effective_tags e
                           WHERE e.file_id = c.file_id AND e.tag_id = c.tag_id AND e.inherited = 1)`,
        );
    const ruledOutOwnTags = () =>
        pairs(
            `SELECT DISTINCT ft.file_id, ft.tag_id FROM file_tags ft
             JOIN file_folder_noes n ON n.file_id = ft.file_id AND n.tag_id = ft.tag_id`,
        );
    const key = (r: { file_id: number; tag_id: number }) => `${r.file_id}:${r.tag_id}`;
    const noesBefore = new Set(noesUnderFolderTags().map(key));
    const tagsBefore = new Set(ruledOutOwnTags().map(key));

    linkTags(tagId, impliesId);

    // (i) The folder's own contradictions: its no gives way.
    const contradictions = db
        .prepare(
            `SELECT DISTINCT n.folder_id, n.tag_id, fo.name AS folder, fo.path, t.name AS tag
             FROM folder_tags y
             JOIN folder_noes n ON n.folder_id = y.folder_id
             JOIN folders fo ON fo.id = n.folder_id
             JOIN tags t ON t.id = n.tag_id
             WHERE y.tag_id = n.tag_id OR EXISTS (
                 SELECT 1 FROM tag_implied ti
                 WHERE ti.tag_id = y.tag_id AND ti.implied_id = n.tag_id)
             ORDER BY fo.name, t.name`,
        )
        .all() as {
        folder_id: number;
        tag_id: number;
        folder: string;
        path: string;
        tag: string;
    }[];
    const dropNo = db.prepare(`DELETE FROM folder_noes WHERE folder_id = ? AND tag_id = ?`);
    for (const c of contradictions) dropNo.run(c.folder_id, c.tag_id);

    // (ii) Files' noes under what they now inherit.
    const noesCleared = noesUnderFolderTags().filter((r) => !noesBefore.has(key(r)));
    const clear = db.prepare(
        `UPDATE tag_checks SET rejected = 0, passed = 0, updated_at = datetime('now')
         WHERE file_id = ? AND tag_id = ?`,
    );
    for (const r of noesCleared) clear.run(r.file_id, r.tag_id);

    // (iii) Files' own tags their folder now rules out.
    const tagsRemoved = ruledOutOwnTags().filter((r) => !tagsBefore.has(key(r)));
    const del = db.prepare(`DELETE FROM file_tags WHERE file_id = ? AND tag_id = ?`);
    for (const r of tagsRemoved) del.run(r.file_id, r.tag_id);

    return {
        folderNoes: contradictions.map(({ folder, path, tag }) => ({ folder, path, tag })),
        noesCleared,
        tagsRemoved,
    };
}

// The confirm said what the link clears (see linkWithRules), so it's
// never refused for a clash.
export function addTagImplication(
    tagId: number,
    impliesId: number,
): TagImplicationResult {
    const error = implicationError(tagId, impliesId);
    if (error) return { ok: false, error };
    const db = getDb();
    db.transaction(() => linkWithRules(tagId, impliesId))();
    return { ok: true };
}

export function removeTagImplication(tagId: number, impliesId: number): void {
    const db = getDb();
    db.transaction(() => unlinkTags(tagId, impliesId))();
}

// What adding (or removing) a link would do, for the confirm dialog. Found
// by making the change and rolling it back, so it can't disagree with what
// actually happens.
export interface TagImplicationPreview {
    /** Active files that gain the implied tag (negative: lose it). */
    files: number;
    /** Active files whose own copy becomes inherited (adding only). */
    convertedFiles: number;
    /** Folders whose own copy becomes inherited (adding only). */
    convertedFolders: number;
    /** Folder noes taken off because the folder's tags now imply them. */
    folderNoes: { folder: string; path: string; tag: string }[];
    /** Files' noes cleared because their folder now gives the tag. */
    noesCleared: { name: string; files: number }[];
    noesClearedFiles: number;
    /** Files' own tags taken off because their folder now rules them out. */
    tagsRemoved: { name: string; files: number }[];
    tagsRemovedFiles: number;
    affected: AffectedFile[];
}

export function previewTagImplication(
    tagId: number,
    impliesId: number,
    action: "add" | "remove",
): TagImplicationPreview | { error: string } {
    if (action === "add") {
        const error = implicationError(tagId, impliesId);
        if (error) return { error };
    }
    const db = getDb();
    const count = (sql: string): number =>
        (db.prepare(sql).get(impliesId) as { n: number }).n;
    const measure = () => ({
        files: count(
            `SELECT COUNT(DISTINCT e.file_id) AS n FROM file_effective_tags e
             JOIN files f ON f.id = e.file_id
             WHERE e.tag_id = ? AND f.status = 'active'`,
        ),
        ownFiles: count(
            `SELECT COUNT(*) AS n FROM file_tags ft
             JOIN files f ON f.id = ft.file_id
             WHERE ft.tag_id = ? AND f.status = 'active'`,
        ),
        ownFolders: count(`SELECT COUNT(*) AS n FROM folder_tags WHERE tag_id = ?`),
    });
    const active = (rows: { file_id: number; tag_id: number }[]) => {
        const ok = db.prepare(`SELECT 1 FROM files WHERE id = ? AND status = 'active'`);
        return rows.filter((r) => ok.get(r.file_id));
    };
    const before = measure();
    let after = before;
    let clashes: LinkClashes = { folderNoes: [], noesCleared: [], tagsRemoved: [] };
    db.exec("SAVEPOINT preview_tag_implication");
    try {
        if (action === "add") clashes = linkWithRules(tagId, impliesId);
        else unlinkTags(tagId, impliesId);
        after = measure();
        clashes = {
            folderNoes: clashes.folderNoes,
            noesCleared: active(clashes.noesCleared),
            tagsRemoved: active(clashes.tagsRemoved),
        };
    } finally {
        db.exec("ROLLBACK TO preview_tag_implication");
        db.exec("RELEASE preview_tag_implication");
    }
    const noes = summarizeRemoved(clashes.noesCleared);
    const tags = summarizeRemoved(clashes.tagsRemoved);
    return {
        files: after.files - before.files,
        convertedFiles: before.ownFiles - after.ownFiles,
        convertedFolders: before.ownFolders - after.ownFolders,
        folderNoes: clashes.folderNoes,
        noesCleared: noes.removed,
        noesClearedFiles: noes.files,
        tagsRemoved: tags.removed,
        tagsRemovedFiles: tags.files,
        affected: affectedFiles(clashes.tagsRemoved, clashes.noesCleared),
    };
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

// ── File tag queries ─────────────────────────────────────────────────────────

// A tag on a file's (or folder's) tag list. `inherited`: it comes from the
// folder or is implied by another tag, so it's shown dimmed and can only be
// removed at its source. `inheritedVia`: the tag implying it, when it isn't
// from the folder.
// `conflict`: the file has the tag, but a no disagrees (a hard no while its
// folder gives the tag, or an own tag its folder rules out); says which.
export type FileTag = DbTag & { inherited: boolean; inheritedVia?: string; conflict?: string };

export function getTagsForFile(fileId: number): FileTag[] {
    const db = getDb();
    const rows = db
        .prepare(
            `SELECT t.*, MAX(ft.inherited) AS inherited,
                    MIN(CASE WHEN ft.source > 0 THEN ft.source END) AS source
             FROM tags t
             JOIN file_effective_tags ft ON ft.tag_id = t.id
             WHERE ft.file_id = ?
             GROUP BY t.id`,
        )
        .all(fileId) as (DbTag & { inherited: number; source: number | null })[];
    // For implied tags: the file's own or folder tag that implies it.
    const via = new Map(
        (
            db
                .prepare(
                    `SELECT ti.implied_id AS id, MIN(t.name) AS name
                     FROM tag_implied ti
                     JOIN tags t ON t.id = ti.tag_id
                     WHERE ti.tag_id IN (
                         SELECT tag_id FROM file_tags WHERE file_id = ?
                         UNION
                         SELECT fo.tag_id FROM files f
                         JOIN folder_tags fo ON fo.folder_id = f.folder_id
                         WHERE f.id = ?
                     )
                     GROUP BY ti.implied_id`,
                )
                .all(fileId, fileId) as { id: number; name: string }[]
        ).map((r) => [r.id, r.name]),
    );
    const conflicts = conflictsForFile(fileId);
    return rows.map(({ source, ...r }) => ({
        ...r,
        inherited: r.inherited === 1,
        ...(source === 2 && via.has(r.id) ? { inheritedVia: via.get(r.id) } : {}),
        ...(conflicts.has(r.id) ? { conflict: conflicts.get(r.id) } : {}),
    }));
}

// SQL (alias c = a tag_checks row): its file's folder gives it the tag.
const FOLDER_GIVES = `EXISTS (
    SELECT 1 FROM files cf JOIN folder_tags fo ON fo.folder_id = cf.folder_id
    WHERE cf.id = c.file_id
      AND (fo.tag_id = c.tag_id OR EXISTS (
          SELECT 1 FROM tag_implied ti
          WHERE ti.tag_id = fo.tag_id AND ti.implied_id = c.tag_id)))`;

// Conflicts, as (file_id, tag_id) pairs: a hard no on a tag the file's
// folder gives it (a batch no can't take that off), or a tag the file has
// from its own tags that its folder rules out (after a move kept it, or a
// tag link added later). `kind` 1 / 2 respectively.
const CONFLICTS_SQL = `
    SELECT c.file_id, c.tag_id, 1 AS kind,
           (SELECT cf.folder_id FROM files cf WHERE cf.id = c.file_id) AS folder_id
    FROM tag_checks c
    WHERE c.rejected = 1 AND ${FOLDER_GIVES}
    UNION
    SELECT n.file_id, n.tag_id, 2, n.folder_id FROM file_folder_noes n
    WHERE EXISTS (SELECT 1 FROM file_effective_tags e
                  WHERE e.file_id = n.file_id AND e.tag_id = n.tag_id)`;

function conflictsForFile(fileId: number): Map<number, string> {
    const rows = getDb()
        .prepare(
            `SELECT x.tag_id, x.kind, fo.name AS folder
             FROM (${CONFLICTS_SQL}) x
             LEFT JOIN folders fo ON fo.id = x.folder_id
             WHERE x.file_id = ?`,
        )
        .all(fileId) as { tag_id: number; kind: number; folder: string | null }[];
    const out = new Map<number, string>();
    for (const r of rows) {
        out.set(
            r.tag_id,
            r.kind === 1
                ? "Conflict: marked as no, but it comes from the folder"
                : `Conflict: not allowed in ${r.folder ?? "its folder"}`,
        );
    }
    return out;
}

/** A no shown on a file: its own (hard and/or from a pass, removable) or
 *  from its folder (`folder`; `via`: the folder no it follows from when
 *  the tag implies it). Tags the file has aren't listed (yes wins). */
export type FileNo = DbTag & {
    hard: boolean;
    pass: boolean;
    folder?: string;
    via?: string;
    /** Implied by the file's own no for this tag (kitten: the no for cat). */
    impliedBy?: string;
};

export function getNoesForFile(fileId: number): FileNo[] {
    const db = getDb();
    const has = `NOT EXISTS (SELECT 1 FROM file_effective_tags e
                             WHERE e.file_id = ? AND e.tag_id = t.id)`;
    const own = db
        .prepare(
            `SELECT t.*, c.rejected AS hard, c.passed AS pass FROM tag_checks c
             JOIN tags t ON t.id = c.tag_id
             WHERE c.file_id = ? AND (c.rejected = 1 OR c.passed = 1) AND ${has}`,
        )
        .all(fileId, fileId) as (DbTag & { hard: number; pass: number })[];
    const fromFolder = db
        .prepare(
            `SELECT t.*, fo.name AS folder, MIN(CASE WHEN n.no_tag_id != n.tag_id
                                                 THEN nt.name END) AS via,
                    MAX(n.no_tag_id = n.tag_id) AS direct
             FROM file_folder_noes n
             JOIN tags t ON t.id = n.tag_id
             JOIN tags nt ON nt.id = n.no_tag_id
             JOIN folders fo ON fo.id = n.folder_id
             WHERE n.file_id = ? AND ${has}
             GROUP BY t.id`,
        )
        .all(fileId, fileId) as (DbTag & { folder: string; via: string | null; direct: number })[];
    const implied = db
        .prepare(
            `SELECT t.*, MIN(nt.name) AS impliedBy
             FROM file_implied_noes n
             JOIN tags t ON t.id = n.tag_id
             JOIN tags nt ON nt.id = n.no_tag_id
             WHERE n.file_id = ? AND ${has}
             GROUP BY t.id`,
        )
        .all(fileId, fileId) as (DbTag & { impliedBy: string })[];
    const byId = new Map<number, FileNo>();
    for (const r of own) byId.set(r.id, { ...r, hard: r.hard === 1, pass: r.pass === 1 });
    for (const r of implied) {
        const prev = byId.get(r.id);
        byId.set(r.id, prev ? { ...prev, impliedBy: r.impliedBy } : { ...r, hard: false, pass: false });
    }
    for (const { via, direct, ...r } of fromFolder) {
        const prev = byId.get(r.id);
        const extra = { folder: r.folder, ...(direct ? {} : via ? { via } : {}) };
        byId.set(r.id, prev ? { ...prev, ...extra } : { ...r, hard: false, pass: false, ...extra });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Removing a no from a file (× in file view): no answer for that tag any
// more (hard no and pass no go). Noes from the folder are removed there.
export function clearFileNo(fileId: number, tagId: number): void {
    // The no goes; Sweep seconds stay (like a yes, or a folder rule clearing
    // a no): nothing watched is thrown away. A row left with nothing in it
    // goes too.
    const db = getDb();
    db.transaction(() => {
        db.prepare(
            `UPDATE tag_checks SET rejected = 0, passed = 0, updated_at = datetime('now')
             WHERE file_id = ? AND tag_id = ? AND (rejected = 1 OR passed = 1)`,
        ).run(fileId, tagId);
        db.prepare(`DELETE FROM tag_checks WHERE file_id = ? AND tag_id = ? AND seconds = 0`).run(fileId, tagId);
    })();
}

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
                       WHERE f.id IN (SELECT value FROM json_each(@ids)) AND f.status = 'active'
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
            `SELECT id FROM files WHERE status = 'active' AND id IN (SELECT value FROM json_each(?))`,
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
                 WHERE d.path = ? AND f.status = 'active'`,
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
            db.prepare(`SELECT COUNT(*) AS n FROM files WHERE folder_id = ? AND status = 'active'`).get(folderId) as {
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
            .prepare(`SELECT COUNT(*) AS n FROM files WHERE folder_id = ? AND status = 'active'`)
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


/** Files with a conflict for a tag (in a scope), and why. */
export function getConflictFiles(
    tagId: number,
    folderPrefixes: string[] | null = null,
    filter: FilterNode | null = null,
): (DbFile & { reason: string })[] {
    const scope = scopeSql(folderPrefixes, filter);
    const rows = getDb()
        .prepare(
            `SELECT f.*, MIN(x.kind) AS kind, MIN(fo.name) AS folderName
             FROM (${CONFLICTS_SQL}) x
             JOIN files f ON f.id = x.file_id
             LEFT JOIN folders fo ON fo.id = x.folder_id
             WHERE x.tag_id = ? AND ${scope.sql}
             GROUP BY f.id
             ORDER BY f.path`,
        )
        .all(tagId, ...scope.params) as (DbFile & { kind: number; folderName: string | null })[];
    const tag = tagName(tagId) ?? "?";
    // Names marked for the renderer: "tag", «folder».
    const where = (name: string | null) => (name ? `«${name}»` : "its folder");
    return rows.map(({ kind, folderName, ...f }) => ({
        ...f,
        reason:
            kind === 1
                ? `Marked as no for "${tag}", but ${where(folderName)} gives it`
                : `Has "${tag}", but it's not allowed in ${where(folderName)}`,
    }));
}

// No-op when the file already inherits the tag, or its folder rules the
// tag out (a folder no). Tags the new one implies
// become inherited, so the file's own copies of them go.
export function addTagToFile(fileId: number, tagId: number): void {
    const db = getDb();
    db.transaction(() => {
        db.prepare(
            `INSERT OR IGNORE INTO file_tags (file_id, tag_id)
             SELECT @fileId, @tagId
             WHERE NOT EXISTS (
                 SELECT 1 FROM files f
                 JOIN folder_tags fo ON fo.folder_id = f.folder_id
                 LEFT JOIN tag_implied ti ON ti.tag_id = fo.tag_id
                 WHERE f.id = @fileId AND @tagId IN (fo.tag_id, ti.implied_id)
             )
             AND NOT EXISTS (
                 SELECT 1 FROM file_tags b
                 JOIN tag_implied ti ON ti.tag_id = b.tag_id
                 WHERE b.file_id = @fileId AND ti.implied_id = @tagId
             )
             AND NOT EXISTS (
                 SELECT 1 FROM file_folder_noes n
                 WHERE n.file_id = @fileId AND n.tag_id = @tagId
             )`,
        ).run({ fileId, tagId });
        // The file now has the tag (and what it implies): its own noes on
        // those go, so it never holds a yes and a no for the same thing
        // (tagging kitten clears a no for cat). Sweep seconds stay. Only
        // these tags: older conflicts elsewhere on the file are left.
        db.prepare(
            `UPDATE tag_checks SET rejected = 0, passed = 0, updated_at = datetime('now')
             WHERE file_id = @fileId AND (rejected = 1 OR passed = 1)
               AND (tag_id = @tagId OR tag_id IN (SELECT implied_id FROM tag_implied WHERE tag_id = @tagId))
               AND EXISTS (SELECT 1 FROM file_effective_tags e
                           WHERE e.file_id = @fileId AND e.tag_id = tag_checks.tag_id)`,
        ).run({ fileId, tagId });
        dropTagsCoveredByInheritance({ fileId });
    })();
}

// Removes the file's own copy of a tag (inherited tags can't be removed
// here). Taking a tag off is a deliberate "no", so it's recorded as one.
export function removeTagFromFile(fileId: number, tagId: number): void {
    const db = getDb();
    db.transaction(() => {
        const { changes } = db
            .prepare(`DELETE FROM file_tags WHERE file_id = ? AND tag_id = ?`)
            .run(fileId, tagId);
        if (changes > 0) {
            db.prepare(
                `INSERT INTO tag_checks (file_id, tag_id, rejected)
                 SELECT ?, ?, 1 WHERE ${NOT_FOLDER_NO}
                 ON CONFLICT (file_id, tag_id)
                 DO UPDATE SET rejected = 1, updated_at = datetime('now')`,
            ).run(fileId, tagId, fileId, tagId);
        }
    })();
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

// Sweep: adds time each file spent on screen while this tag was up.
// Files or tags deleted meanwhile are skipped.
export function addTagCheckSeconds(
    tagId: number,
    entries: { fileId: number; seconds: number }[],
): void {
    const db = getDb();
    const upsert = db.prepare(
        `INSERT INTO tag_checks (file_id, tag_id, seconds)
         SELECT @fileId, @tagId, @seconds
         WHERE EXISTS (SELECT 1 FROM files WHERE id = @fileId)
           AND EXISTS (SELECT 1 FROM tags WHERE id = @tagId)
         ON CONFLICT (file_id, tag_id)
         DO UPDATE SET seconds = seconds + excluded.seconds,
                       updated_at = datetime('now')`,
    );
    db.transaction(() => {
        for (const { fileId, seconds } of entries) {
            if (seconds > 0) upsert.run({ fileId, tagId, seconds });
        }
    })();
}

// Conditions limiting files (alias f) to a scope: folders and/or a tag
// filter, as Sweep and Browse use them. Active files only.
export function scopeSql(
    folderPrefixes: string[] | null,
    filter: FilterNode | null,
): { sql: string; params: unknown[] } {
    const conds = [`f.status = 'active'`];
    const params: unknown[] = [];
    const inFolders = folderScopeSql(folderPrefixes);
    if (inFolders) {
        conds.push(inFolders.sql);
        params.push(...inFolders.params);
    }
    const tagFilter = filterSql(filter);
    if (tagFilter) {
        conds.push(tagFilter.sql);
        params.push(...tagFilter.params);
    }
    return { sql: conds.join(" AND "), params };
}

// Coverage: for each tag, what's needed to count files settled yes or no,
// over the library or a scope (folders and/or a tag filter). Yes: the file
// has the tag (own or inherited). Firm no: the tag was taken off the
// file (by hand or a batch no), stepped past untagged in a pass, or ruled
// out by its folder. Seen (a soft no): neither,
// but it was on screen in Sweep with the tag up for at least the threshold
// (a setting, 1–30 s). The threshold is applied in the renderer, so Sweep
// time comes grouped by whole second (capped at 30): a file counts as seen
// at threshold T when its bucket is ≥ T. Yes beats no; firm beats seen.
export function getTagCoverage(
    folderPrefixes: string[] | null = null,
    filter: FilterNode | null = null,
): {
    files: number;
    tags: {
        tagId: number;
        yes: number;
        firmNo: number;
        seen: [number, number][];
        conflicts: number;
    }[];
} {
    const db = getDb();
    const scope = scopeSql(folderPrefixes, filter);
    const files = (
        db.prepare(`SELECT COUNT(*) AS n FROM files f WHERE ${scope.sql}`).get(...scope.params) as {
            n: number;
        }
    ).n;
    const yes = db
        .prepare(
            `SELECT e.tag_id AS tagId, COUNT(DISTINCT e.file_id) AS n
             FROM file_effective_tags e
             JOIN files f ON f.id = e.file_id
             WHERE ${scope.sql}
             GROUP BY e.tag_id`,
        )
        .all(...scope.params) as { tagId: number; n: number }[];
    // Untagged checks: firm noes (taken off, a pass, or ruled out by the
    // folder), else bucketed by seconds.
    const firm = `SELECT file_id, tag_id FROM tag_checks WHERE rejected = 1 OR passed = 1
                  UNION SELECT file_id, tag_id FROM file_derived_noes`;
    const untagged = (alias: string) => `NOT EXISTS (
        SELECT 1 FROM file_effective_tags e
        WHERE e.file_id = ${alias}.file_id AND e.tag_id = ${alias}.tag_id)`;
    const firmRows = db
        .prepare(
            `SELECT c.tag_id AS tagId, -1 AS bucket, COUNT(*) AS n
             FROM (${firm}) c
             JOIN files f ON f.id = c.file_id
             WHERE ${scope.sql} AND ${untagged("c")}
             GROUP BY c.tag_id`,
        )
        .all(...scope.params) as { tagId: number; bucket: number; n: number }[];
    const seenRows = db
        .prepare(
            `SELECT c.tag_id AS tagId, CAST(MIN(c.seconds, 30) AS INTEGER) AS bucket,
                    COUNT(*) AS n
             FROM tag_checks c
             JOIN files f ON f.id = c.file_id
             WHERE ${scope.sql}
               AND c.rejected = 0 AND c.passed = 0 AND c.seconds >= 1
               AND NOT EXISTS (SELECT 1 FROM file_folder_noes n
                               WHERE n.file_id = c.file_id AND n.tag_id = c.tag_id)
               AND ${untagged("c")}
             GROUP BY c.tag_id, bucket`,
        )
        .all(...scope.params) as { tagId: number; bucket: number; n: number }[];
    const checks = [...firmRows, ...seenRows];
    const conflictBy = new Map(
        (
            db
                .prepare(
                    `SELECT x.tag_id AS tagId, COUNT(DISTINCT x.file_id) AS n
                     FROM (${CONFLICTS_SQL}) x
                     JOIN files f ON f.id = x.file_id
                     WHERE ${scope.sql}
                     GROUP BY x.tag_id`,
                )
                .all(...scope.params) as { tagId: number; n: number }[]
        ).map((r) => [r.tagId, r.n]),
    );
    const yesBy = new Map(yes.map((r) => [r.tagId, r.n]));
    const firmNoBy = new Map<number, number>();
    const seenBy = new Map<number, [number, number][]>();
    for (const r of checks) {
        if (r.bucket < 0) firmNoBy.set(r.tagId, r.n);
        else seenBy.set(r.tagId, [...(seenBy.get(r.tagId) ?? []), [r.bucket, r.n]]);
    }
    const tagIds = (db.prepare(`SELECT id FROM tags`).all() as { id: number }[]).map(
        (r) => r.id,
    );
    return {
        files,
        tags: tagIds.map((tagId) => ({
            tagId,
            yes: yesBy.get(tagId) ?? 0,
            firmNo: firmNoBy.get(tagId) ?? 0,
            seen: seenBy.get(tagId) ?? [],
            conflicts: conflictBy.get(tagId) ?? 0,
        })),
    };
}

/** The Model's duplicates: every pair in these files is set aside. */
export function ignoreDuplicates(fileIds: number[]): void {
    const ids = [...new Set(fileIds)].sort((x, y) => x - y);
    const add = getDb().prepare(`INSERT OR IGNORE INTO duplicate_ignores (a, b) VALUES (?, ?)`);
    getDb().transaction(() => {
        for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) add.run(ids[i], ids[j]);
    })();
}

/** Pairs set aside, as "a:b" (a < b). */
export function getDuplicateIgnores(): string[] {
    return (getDb().prepare(`SELECT a, b FROM duplicate_ignores`).all() as { a: number; b: number }[]).map(
        (r) => `${r.a}:${r.b}`,
    );
}

// ── Search refinements ──

/** Search words as marks are kept by: lower case, spaces evened. */
export const searchKey = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

/** A search's marks, newest first; files gone from the library left out. */
export function getSearchMarks(text: string): { fileId: number; kind: "yes" | "no" }[] {
    return (getDb()
        .prepare(
            `SELECT m.file_id AS fileId, m.kind FROM search_marks m JOIN files f ON f.id = m.file_id
             WHERE m.query = ? AND f.status = 'active' ORDER BY m.at DESC`,
        )
        .all(searchKey(text)) as { fileId: number; kind: "yes" | "no" }[]);
}

/** Marks a file for a search (null: takes the mark off). */
export function setSearchMark(text: string, fileId: number, kind: "yes" | "no" | null): void {
    const db = getDb();
    if (kind) {
        db.prepare(
            `INSERT INTO search_marks (query, file_id, kind, at) VALUES (?, ?, ?, ?)
             ON CONFLICT (query, file_id) DO UPDATE SET kind = excluded.kind, at = excluded.at`,
        ).run(searchKey(text), fileId, kind, Date.now());
    } else db.prepare(`DELETE FROM search_marks WHERE query = ? AND file_id = ?`).run(searchKey(text), fileId);
}

export function clearSearchMarks(text: string): void {
    getDb().prepare(`DELETE FROM search_marks WHERE query = ?`).run(searchKey(text));
}

/** A search, with how many files it has marked "not this" / "more like this". */
export interface SearchEntry {
    text: string;
    no: number;
    yes: number;
}

const markCounts = `
    (SELECT COUNT(*) FROM search_marks m JOIN files f ON f.id = m.file_id
     WHERE m.query = q.query AND m.kind = 'no' AND f.status = 'active') AS no,
    (SELECT COUNT(*) FROM search_marks m JOIN files f ON f.id = m.file_id
     WHERE m.query = q.query AND m.kind = 'yes' AND f.status = 'active') AS yes`;

/** Kept: the most recent searches; older ones go. */
const HISTORY_KEEP = 50;

export function recordSearch(text: string): void {
    const clean = text.trim().replace(/\s+/g, " ");
    if (!clean) return;
    const db = getDb();
    db.prepare(
        `INSERT INTO search_history (query, text, at) VALUES (?, ?, ?)
         ON CONFLICT (query) DO UPDATE SET text = excluded.text, at = excluded.at`,
    ).run(searchKey(clean), clean, Date.now());
    db.prepare(
        `DELETE FROM search_history WHERE query NOT IN (SELECT query FROM search_history ORDER BY at DESC LIMIT ?)`,
    ).run(HISTORY_KEEP);
}

/** Recent searches, newest first. */
export function getSearchHistory(limit = 20): SearchEntry[] {
    return getDb()
        .prepare(`SELECT q.text, ${markCounts} FROM search_history q ORDER BY q.at DESC LIMIT ?`)
        .all(limit) as SearchEntry[];
}

export function removeSearchHistory(text: string): void {
    getDb().prepare(`DELETE FROM search_history WHERE query = ?`).run(searchKey(text));
}

export function clearSearchHistory(): void {
    getDb().prepare(`DELETE FROM search_history`).run();
}

/** Every search with marks (on files still here), most recently marked first. */
export function getRefinedSearches(): SearchEntry[] {
    return (getDb()
        .prepare(
            `SELECT COALESCE(h.text, q.query) AS text, ${markCounts}
             FROM (SELECT m.query, MAX(m.at) AS last FROM search_marks m
                   JOIN files f ON f.id = m.file_id AND f.status = 'active' GROUP BY m.query) q
             LEFT JOIN search_history h ON h.query = q.query
             ORDER BY q.last DESC`,
        )
        .all() as SearchEntry[]);
}

export function clearAllSearchMarks(): void {
    getDb().prepare(`DELETE FROM search_marks`).run();
}

/** A tag's description for the Model (empty: none). */
export function setTagDescription(tagId: number, text: string): void {
    const clean = text.trim().replace(/\s+/g, " ").slice(0, 120);
    getDb().prepare(`UPDATE tags SET description = ? WHERE id = ?`).run(clean || null, tagId);
}

/** A model round's "yes, here": the tag is at `t` seconds in the file. */
export function setTagMoment(fileId: number, tagId: number, t: number): void {
    const db = getDb();
    const f = db.prepare(`SELECT content_hash FROM files WHERE id = ?`).get(fileId) as { content_hash: string } | undefined;
    if (!f || !isFinite(t) || t < 0) return;
    db.prepare(
        `INSERT INTO tag_moments (file_id, tag_id, t, content_hash) VALUES (?, ?, ?, ?)
         ON CONFLICT(file_id, tag_id) DO UPDATE SET t = excluded.t, content_hash = excluded.content_hash`,
    ).run(fileId, tagId, t, f.content_hash);
}

/** A tag's moments on files that still have it, unchanged since. */
export function getTagMoments(tagId: number): Record<number, number> {
    const rows = getDb()
        .prepare(
            `SELECT m.file_id AS f, m.t AS t FROM tag_moments m
             JOIN files ON files.id = m.file_id AND files.content_hash = m.content_hash
             WHERE m.tag_id = ? AND EXISTS (
                 SELECT 1 FROM file_effective_tags e WHERE e.file_id = m.file_id AND e.tag_id = m.tag_id)`,
        )
        .all(tagId) as { f: number; t: number }[];
    return Object.fromEntries(rows.map((r) => [r.f, r.t]));
}

/** Every tag's answers among active files, as Coverage counts them: yes =
 *  has it from any source; no = a firm no (taken off, a pass, or ruled out
 *  by the folder) on a file that doesn't have it. For the Model's learning. */
export function getTagAnswers(): { tagId: number; yes: number[]; no: number[] }[] {
    const db = getDb();
    const by = new Map<number, { yes: number[]; no: number[] }>();
    const get = (id: number) => {
        let r = by.get(id);
        if (!r) by.set(id, (r = { yes: [], no: [] }));
        return r;
    };
    for (const r of db
        .prepare(
            `SELECT DISTINCT e.tag_id AS t, e.file_id AS f FROM file_effective_tags e
             JOIN files ON files.id = e.file_id WHERE files.status = 'active'`,
        )
        .all() as { t: number; f: number }[]) {
        get(r.t).yes.push(r.f);
    }
    for (const r of db
        .prepare(
            `SELECT DISTINCT c.tag_id AS t, c.file_id AS f FROM (
                 SELECT file_id, tag_id FROM tag_checks WHERE rejected = 1 OR passed = 1
                 UNION SELECT file_id, tag_id FROM file_derived_noes) c
             JOIN files ON files.id = c.file_id
             WHERE files.status = 'active' AND NOT EXISTS (
                 SELECT 1 FROM file_effective_tags e WHERE e.file_id = c.file_id AND e.tag_id = c.tag_id)`,
        )
        .all() as { t: number; f: number }[]) {
        get(r.t).no.push(r.f);
    }
    return [...by].map(([tagId, r]) => ({ tagId, ...r }));
}

// Ids of files passing a tag filter (see tagFilter.ts), any status.
export function getFileIdsByFilter(tree: FilterNode | null): number[] {
    const filter = filterSql(tree);
    if (!filter) return [];
    const rows = getDb()
        .prepare(`SELECT f.id FROM files f WHERE ${filter.sql}`)
        .all(...filter.params) as { id: number }[];
    return rows.map((r) => r.id);
}

// ── File queries ─────────────────────────────────────────────────────────────

export function upsertFile(
    file: Omit<
        DbFile,
        "id" | "elo_score" | "comparison_count" | "score_sd" | "settled" | "date_indexed" | "rotation" | "crop" | "format"
    >,
): DbFile {
    const db = getDb();
    const existing = db
        .prepare(`SELECT * FROM files WHERE content_hash = ?`)
        .get(file.content_hash) as DbFile | undefined;

    if (existing) {
        if (
            existing.path !== file.path ||
            existing.filename !== file.filename ||
            existing.mtime !== file.mtime ||
            existing.size !== file.size ||
            existing.status !== file.status ||
            existing.folder_id !== file.folder_id
        ) {
            db.prepare(
                `UPDATE files
                 SET path = ?, filename = ?, mtime = ?, size = ?,
                     status = ?, missing_since = ?, folder_id = ?
                 WHERE content_hash = ?`,
            ).run(
                file.path,
                file.filename,
                file.mtime,
                file.size,
                file.status,
                file.missing_since,
                file.folder_id,
                file.content_hash,
            );
        }

        // It may have moved into a folder that now gives it some tags.
        dropTagsCoveredByInheritance({ fileId: existing.id });

        return { ...existing, ...file };
    }

    const result = db
        .prepare(
            `INSERT INTO files (content_hash, path, filename, media_type, mtime, size, folder_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
            file.content_hash,
            file.path,
            file.filename,
            file.media_type,
            file.mtime,
            file.size,
            file.folder_id,
        );

    const inserted = db
        .prepare(`SELECT * FROM files WHERE id = ?`)
        .get(result.lastInsertRowid) as DbFile;

    return inserted;
}

/** Adds a quarter turn counter-clockwise to a file's rotation setting
 *  (wraps at 4). Returns the fresh record. */
export function addFileTurn(fileId: number): DbFile | undefined {
    const db = getDb();
    db.prepare(`UPDATE files SET rotation = (rotation + 1) % 4 WHERE id = ?`).run(fileId);
    return db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as DbFile | undefined;
}

/** Sets a file's edits (Edit mode's Done). Returns the fresh record. */
export function setFileEdits(
    fileId: number,
    edits: { rotation: number; crop: string | null; format: string | null },
): DbFile | undefined {
    const db = getDb();
    db.prepare(`UPDATE files SET rotation = ?, crop = ?, format = ? WHERE id = ?`).run(
        ((Math.round(edits.rotation) % 4) + 4) % 4,
        edits.crop,
        edits.format,
        fileId,
    );
    return db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as DbFile | undefined;
}

// ── Exports ──────────────────────────────────────────────────────────────────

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

export function getFileByPath(relativePath: string): DbFile | undefined {
    return getDb()
        .prepare(`SELECT * FROM files WHERE path = ? AND status = 'active'`)
        .get(relativePath) as DbFile | undefined;
}

export function getFileByHash(hash: string): DbFile | undefined {
    return getDb()
        .prepare(
            `SELECT * FROM files WHERE content_hash = ? AND status = 'active'`,
        )
        .get(hash) as DbFile | undefined;
}

export function getFileById(fileId: number): DbFile | undefined {
    return getDb()
        .prepare(`SELECT * FROM files WHERE id = ?`)
        .get(fileId) as DbFile | undefined;
}

export function getFileByPathAny(relativePath: string): DbFile | undefined {
    return getDb()
        .prepare(`SELECT * FROM files WHERE path = ?`)
        .get(relativePath) as DbFile | undefined;
}

export function getFileByHashAny(hash: string): DbFile | undefined {
    return getDb()
        .prepare(`SELECT * FROM files WHERE content_hash = ?`)
        .get(hash) as DbFile | undefined;
}

export function updateFilePath(
    hash: string,
    newRelativePath: string,
    newFilename: string,
    mtime: number,
): void {
    getDb()
        .prepare(
            `UPDATE files SET path = ?, filename = ?, mtime = ? WHERE content_hash = ?`,
        )
        .run(newRelativePath, newFilename, mtime, hash);
}

export function getAllFiles(): DbFile[] {
    return getDb()
        .prepare(`SELECT * FROM files ORDER BY elo_score DESC`)
        .all() as DbFile[];
}

// Files sitting directly in the library folder (not in any subfolder).
export function getRootFiles(): DbFile[] {
    return getDb()
        .prepare(
            `SELECT * FROM files WHERE status = 'active' AND instr(path, '/') = 0
             ORDER BY elo_score DESC`,
        )
        .all() as DbFile[];
}

export function countRootFiles(): number {
    return (
        getDb()
            .prepare(
                `SELECT COUNT(*) AS n FROM files WHERE status = 'active' AND instr(path, '/') = 0`,
            )
            .get() as { n: number }
    ).n;
}

export function getAllActiveFiles(): DbFile[] {
    return getDb()
        .prepare(
            `SELECT * FROM files WHERE status = 'active' ORDER BY elo_score DESC`,
        )
        .all() as DbFile[];
}

// LIKE pattern matching everything inside a folder (not sibling folders that
// merely share a name prefix, e.g. "cats" must not match "cats2/…").
// Use with `ESCAPE '\\'`.
export function folderLikePattern(folderRelPath: string): string {
    const escaped = folderRelPath.replace(/[\\%_]/g, (c) => `\\${c}`);
    return `${escaped}/%`;
}

/** The collection selection as a WHERE condition on `f.path`: null = all
 *  collections (no condition), [] = none selected (matches nothing). ""
 *  is Unsorted: files directly in the library folder. */
export function folderScopeSql(
    folderPrefixes: string[] | null,
): { sql: string; params: string[] } | null {
    if (folderPrefixes === null) return null;
    if (folderPrefixes.length === 0) return { sql: "0", params: [] };
    const folders = folderPrefixes.filter((p) => p !== "");
    const conds = folders.map(() => "f.path LIKE ? ESCAPE '\\'");
    if (folders.length < folderPrefixes.length) conds.push("f.path NOT LIKE '%/%'");
    return { sql: `(${conds.join(" OR ")})`, params: folders.map(folderLikePattern) };
}

export function getFilesByFolder(folderRelPath: string): DbFile[] {
    return getDb()
        .prepare(
            `SELECT * FROM files WHERE path LIKE ? ESCAPE '\\' AND status = 'active' ORDER BY elo_score DESC`,
        )
        .all(
            folderLikePattern(folderRelPath),
        ) as DbFile[];
}

export function getFilesByPathPrefix(prefix: string): DbFile[] {
    return getDb()
        .prepare(
            `SELECT * FROM files
             WHERE (path = ? OR path LIKE ? ESCAPE '\\') AND status = 'active'`,
        )
        .all(prefix, folderLikePattern(prefix)) as DbFile[];
}

export function getUnindexedCount(): number {
    const result = getDb()
        .prepare(
            `SELECT COUNT(*) as count FROM files
             WHERE comparison_count = 0 AND status = 'active'`,
        )
        .get() as { count: number };
    return result.count;
}

export function renameFolderPaths(oldPrefix: string, newPrefix: string): void {
    const db = getDb();
    db.transaction(() => {
        db.prepare(
            `UPDATE files
             SET path = ? || substr(path, ?)
             WHERE path = ? OR path LIKE ? ESCAPE '\\'`,
        ).run(
            newPrefix,
            oldPrefix.length + 1,
            oldPrefix,
            folderLikePattern(oldPrefix),
        );
    })();
}

export function deleteFileByPath(relativePath: string): void {
    getDb().prepare(`DELETE FROM files WHERE path = ?`).run(relativePath);
}

export function updateFileFolderAndPath(
    hash: string,
    newRelativePath: string,
    newFilename: string,
    mtime: number,
    folderId: number | null,
): void {
    getDb()
        .prepare(
            `UPDATE files SET path = ?, filename = ?, mtime = ?, folder_id = ? WHERE content_hash = ?`,
        )
        .run(newRelativePath, newFilename, mtime, folderId, hash);
    const moved = getFileByHashAny(hash);
    if (moved) dropTagsCoveredByInheritance({ fileId: moved.id });
}

export function getActiveFilesByFilter(
    tree: FilterNode | null,
    folderPath?: string,
): DbFile[] {
    const filter = filterSql(tree);
    if (!filter) return [];
    const folderClause = folderPath ? `AND f.path LIKE ? ESCAPE '\\'` : "";
    const folderParams = folderPath ? [folderLikePattern(folderPath)] : [];
    return getDb()
        .prepare(
            `SELECT f.* FROM files f
             WHERE f.status = 'active' AND ${filter.sql} ${folderClause}
             ORDER BY f.elo_score DESC`,
        )
        .all(...filter.params, ...folderParams) as DbFile[];
}

// ── File status + cleanup ────────────────────────────────────────────────────

export function setFileStatus(
    hash: string,
    status: "active" | "missing",
): void {
    getDb()
        .prepare(
            `UPDATE files
             SET status = ?,
                 missing_since = CASE WHEN ? = 'missing' THEN datetime('now') ELSE NULL END
             WHERE content_hash = ?`,
        )
        .run(status, status, hash);
}

export function markFileMissing(relativePath: string): void {
    getDb()
        .prepare(
            `UPDATE files
             SET status = 'missing', missing_since = datetime('now')
             WHERE path = ? AND status = 'active'`,
        )
        .run(relativePath);
}

export function markFileMissingById(fileId: number): void {
    getDb()
        .prepare(
            `UPDATE files
             SET status = 'missing', missing_since = datetime('now')
             WHERE id = ? AND status = 'active'`,
        )
        .run(fileId);
}

export function getMissingFiles(): DbFile[] {
    return getDb()
        .prepare(`SELECT * FROM files WHERE status = 'missing'`)
        .all() as DbFile[];
}

/**
 * Every ranked file's place in the whole library, best = 1. Files never
 * compared are left out (they all sit at the starting score, so a place
 * would mean nothing) and don't push anyone down. Ties share a place.
 */
export function getLibraryRanks(): { ranks: [number, number][]; total: number } {
    const rows = getDb()
        .prepare(
            `SELECT id, RANK() OVER (ORDER BY elo_score DESC) AS place
             FROM files
             WHERE status = 'active' AND comparison_count > 0`,
        )
        .all() as { id: number; place: number }[];
    return { ranks: rows.map((r) => [r.id, r.place]), total: rows.length };
}

export function countMissingFiles(): number {
    return (
        getDb()
            .prepare(`SELECT COUNT(*) AS n FROM files WHERE status = 'missing'`)
            .get() as { n: number }
    ).n;
}

/**
 * Forgets files that are no longer in the library. Their tags and every
 * comparison they were in go with them (ON DELETE CASCADE), but the picks
 * stay as evidence for the files they were against (kept_comparisons).
 * A file put back afterwards is indexed as new.
 */
export function deleteMissingFiles(): number {
    const db = getDb();
    return db.transaction(() => {
        db.exec(
            `INSERT OR IGNORE INTO kept_comparisons (id, winner_id, loser_id, outside, weight)
             SELECT id, winner_id, loser_id, outside, weight FROM comparisons
             WHERE winner_id IN (SELECT id FROM files WHERE status = 'missing')
                OR loser_id IN (SELECT id FROM files WHERE status = 'missing')`,
        );
        return db.prepare(`DELETE FROM files WHERE status = 'missing'`).run().changes;
    })();
}

export function reconcileMissingFiles(rootPath: string): void {
    const active = getDb()
        .prepare(`SELECT * FROM files WHERE status = 'active'`)
        .all() as DbFile[];

    for (const file of active) {
        const absPath = join(rootPath, file.path);
        try {
            statSync(absPath);
        } catch {
            markFileMissing(file.path);
        }
    }
}

// ── Elo queries ──────────────────────────────────────────────────────────────

export function updateEloScores(
    winnerId: number,
    loserId: number,
    winner: { score: number; sd: number; settled: number },
    loser: { score: number; sd: number; settled: number },
    outside: boolean,
    weight: number,
    domainPath: string,
): number {
    const db = getDb();
    const scoreOf = db.prepare(`SELECT elo_score FROM files WHERE id = ?`);
    const updateScore = db.prepare(
        `UPDATE files SET elo_score = ?, score_sd = ?, settled = ?, comparison_count = comparison_count + 1 WHERE id = ?`,
    );
    const insertComparison = db.prepare(
        `INSERT INTO comparisons (winner_id, loser_id, domain_path, winner_score_before, loser_score_before, outside, weight)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    return db.transaction(() => {
        const winnerBefore = (scoreOf.get(winnerId) as { elo_score: number })
            .elo_score;
        const loserBefore = (scoreOf.get(loserId) as { elo_score: number })
            .elo_score;
        updateScore.run(winner.score, winner.sd, winner.settled, winnerId);
        updateScore.run(loser.score, loser.sd, loser.settled, loserId);
        const info = insertComparison.run(
            winnerId,
            loserId,
            domainPath,
            winnerBefore,
            loserBefore,
            outside ? 1 : 0,
            weight,
        );
        return Number(info.lastInsertRowid);
    })();
}

// Reverts a comparison: puts both files back to their scores from before it
// and removes the record. Returns false if it can't be undone (unknown id, or
// an old row recorded before pre-comparison scores were stored).
export function undoComparison(comparisonId: number): boolean {
    const db = getDb();
    const row = db
        .prepare(`SELECT * FROM comparisons WHERE id = ?`)
        .get(comparisonId) as DbComparison | undefined;
    if (
        !row ||
        row.winner_score_before == null ||
        row.loser_score_before == null
    ) {
        return false;
    }
    const restore = db.prepare(
        `UPDATE files SET elo_score = ?, comparison_count = MAX(comparison_count - 1, 0) WHERE id = ?`,
    );
    db.transaction(() => {
        restore.run(row.winner_score_before, row.winner_id);
        restore.run(row.loser_score_before, row.loser_id);
        db.prepare(`DELETE FROM comparisons WHERE id = ?`).run(comparisonId);
    })();
    return true;
}

export function getRankedFiles(folderRelPath?: string): DbFile[] {
    if (folderRelPath) {
        return getDb()
            .prepare(
                `SELECT * FROM files WHERE path LIKE ? ESCAPE '\\' AND status = 'active' ORDER BY elo_score DESC`,
            )
            .all(folderLikePattern(folderRelPath)) as DbFile[];
    }
    return getDb()
        .prepare(
            `SELECT * FROM files WHERE status = 'active' ORDER BY elo_score DESC`,
        )
        .all() as DbFile[];
}
