import Database from "better-sqlite3";
import { join } from "path";
import { mkdirSync } from "fs";
import { getDb, closeDb, peekDb, setDb } from "./connection";
import { dropTagsCoveredByInheritance, rebuildTagImplied } from "./inheritance";
import { OUTSIDE } from "./picks";
import { normalizeFolderIds } from "./folders";
import { mergeCaseDuplicateTags } from "./tags";
import { backupsDir, dbPath as libraryDbPath, dropRetired, moveIntoAppFolder } from "../libraryDir";

// Opening a library: the tables, the views, the migrations (old
// columns added, data versions with a backup first). The top layer:
// nothing imports it but index.ts.

export function initDb(rootPath: string): Database.Database {
    const dbPath = libraryDbPath(rootPath);

    const open = peekDb();
    if (open && open.name === dbPath) return open;
    closeDb();
    // An older library: its loose files into _sift first.
    const moved = moveIntoAppFolder(rootPath);
    if (moved.length > 0) console.log(`Moved ${moved.length} of the library's own files into _sift`);
    dropRetired(rootPath);

    const db = new Database(dbPath);
    setDb(db);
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

        CREATE TABLE IF NOT EXISTS folders (
            id                 INTEGER PRIMARY KEY AUTOINCREMENT,
            path               TEXT    NOT NULL UNIQUE,
            name               TEXT    NOT NULL,
            profile_image_hash TEXT,
            date_added         TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        -- Collection fields (collectionFields.ts): defined once for the
        -- library. name: one per name in any case. multi: a collection holds
        -- an ordered list. everywhere: an empty slot in every panel.
        -- position: the one order for fields (table columns, panels).
        CREATE TABLE IF NOT EXISTS collection_fields (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            name       TEXT    NOT NULL UNIQUE COLLATE NOCASE,
            type       TEXT    NOT NULL CHECK(type IN ('date', 'link', 'text')),
            multi      INTEGER NOT NULL DEFAULT 0,
            everywhere INTEGER NOT NULL DEFAULT 0,
            position   INTEGER NOT NULL DEFAULT 0
        );

        -- A collection's values for a field, in its order (position). A date
        -- is partial ISO (yyyy, yyyy-mm, yyyy-mm-dd); a link the full URL.
        CREATE TABLE IF NOT EXISTS collection_values (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
            field_id  INTEGER NOT NULL REFERENCES collection_fields(id) ON DELETE CASCADE,
            position  INTEGER NOT NULL DEFAULT 0,
            value     TEXT    NOT NULL
        );

        -- Sites: how the links they match show (pattern + display template,
        -- an optional SVG icon). Shared by every link field; the first in
        -- position order that matches a link wins.
        CREATE TABLE IF NOT EXISTS link_sites (
            id       INTEGER PRIMARY KEY AUTOINCREMENT,
            name     TEXT    NOT NULL,
            pattern  TEXT    NOT NULL,
            display  TEXT    NOT NULL,
            icon     TEXT,
            position INTEGER NOT NULL DEFAULT 0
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
            timestamp   TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        -- Each file's own noes for each tag. rejected: the user removed
        -- that tag from the file (a hard no). passed: stepped past it
        -- untagged in a pass (a pass no). A yes isn't stored: it's having
        -- the tag.
        CREATE TABLE IF NOT EXISTS tag_checks (
            file_id    INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            tag_id     INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
            rejected   INTEGER NOT NULL DEFAULT 0,
            passed     INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT    NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (file_id, tag_id)
        );

        -- Hearts (S, or a click in Sweep): "place this one properly". A
        -- hearted file is in Compare's queue until it has had 3 picks since
        -- (comparison_count >= base_count + 3) and is settled; then placed
        -- = 1 and it stays out, even if it falls out of settled, until
        -- hearted again. sessions: how many app sessions hearted it
        -- (the queue goes most-hearted first). Library data (undoable).
        -- (placed is added by a migration below, for older libraries.)
        CREATE TABLE IF NOT EXISTS hearts (
            file_id      INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
            base_count   INTEGER NOT NULL DEFAULT 0,
            sessions     INTEGER NOT NULL DEFAULT 1,
            last_session TEXT    NOT NULL DEFAULT '',
            hearted_at   TEXT    NOT NULL DEFAULT (datetime('now'))
        );

        -- Sweep: each file's time on screen without a heart, weighted by the
        -- share of the screen it took up (a skip). The feed shows files with
        -- little of it first. Not undoable.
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

        -- Filters applied recently, newest first by used_at, as JSON trees
        -- (see tagFilter.ts, filters.ts). (The name is from when filters
        -- could be saved as feeds.)
        CREATE TABLE IF NOT EXISTS feed_history (
            id      INTEGER PRIMARY KEY AUTOINCREMENT,
            tree    TEXT    NOT NULL,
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
        CREATE INDEX IF NOT EXISTS idx_collection_values ON collection_values(folder_id, field_id, position);
        CREATE INDEX IF NOT EXISTS idx_collection_values_field ON collection_values(field_id);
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
    // carry tags, field values or a profile image (older versions let you
    // open a subfolder and edit it) are kept untouched.
    db.exec(`
        DELETE FROM folders
        WHERE instr(path, '/') > 0
          AND profile_image_hash IS NULL
          AND id NOT IN (SELECT folder_id FROM folder_tags)
          AND id NOT IN (SELECT folder_id FROM folder_noes)
          AND id NOT IN (SELECT folder_id FROM collection_values)
    `);
    // Both idempotent and cheap, so they also run on every open to repair
    // anything that drifted (e.g. a subfolder moved in Finder).
    normalizeFolderIds();
    if (migrate) {
        // Version 2: tags differing only by case/spaces become one tag.
        if (version < 2) mergeCaseDuplicateTags(db);
        // Version 3: Sweep's per-tag screen seconds are gone (Sweep no
        // longer tags); real noes (rejected, passed) stay.
        if (version < 3) db.exec(`DELETE FROM tag_checks WHERE rejected = 0 AND passed = 0`);
        // Version 4: columns nothing reads any more are dropped: Sweep's
        // tag seconds, Quick tags' switch, and what each pick used to keep
        // for an older undo (its scores before, a domain path). Rows left
        // with no no in them go too.
        if (version < 4) {
            for (const [table, column] of DROPPED_COLUMNS) {
                const cols = (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
                if (cols.includes(column)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
            }
            db.exec(`DELETE FROM tag_checks WHERE rejected = 0 AND passed = 0`);
        }
        // Version 5: saved feeds are gone. A recent entry that was a feed
        // keeps its filter as a plain one; then the feeds table goes, and
        // the recent filters lose their link to it.
        // "More like this" search marks go too ("not this" stays).
        if (version < 5) {
            dropFeeds(db);
            db.exec(`DELETE FROM search_marks WHERE kind = 'yes'`);
        }
        // Version 6: the filter builder is gone (the top bar's rows
        // replace it); recent filters made with it go.
        if (version < 6) db.exec(`DELETE FROM feed_history`);
        // Version 7: the old free-form folder metadata is gone, values and
        // all (collection fields replace it; nothing carries over).
        if (version < 7) db.exec(`DROP TABLE IF EXISTS folder_metadata; DROP TABLE IF EXISTS metadata_fields;`);
        dropTagsCoveredByInheritance();
        if (version < SCHEMA_VERSION) db.pragma(`user_version = ${SCHEMA_VERSION}`);
    }

    return db;
}

// Data migrations done so far (PRAGMA user_version). 1: inherited folder
// tags. 2: merged case-duplicate tags. 3: Sweep's tag seconds cleared.
// 4: unused columns dropped (DROPPED_COLUMNS). 5: saved feeds and "more
// like this" search marks dropped. 6: recent filters cleared. 7: the old
// folder metadata dropped (collection fields replace it).
const SCHEMA_VERSION = 7;

/** Columns version 4 drops (older libraries have them). */
const DROPPED_COLUMNS: [string, string][] = [
    ["tag_checks", "seconds"],
    ["tag_categories", "quick_tags"],
    ["comparisons", "domain_path"],
    ["comparisons", "winner_score_before"],
    ["comparisons", "loser_score_before"],
];

/** Version 5: saved feeds dropped. A recent filter that was a feed keeps
 *  the feed's filter; the feeds table goes, and feed_history is rebuilt
 *  without its link to it. Safe to run again (and on a new library). */
function dropFeeds(db: Database.Database): void {
    const tables = new Set(
        (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map(
            (r) => r.name,
        ),
    );
    const cols = (db.pragma(`table_info(feed_history)`) as { name: string }[]).map((c) => c.name);
    if (!tables.has("feeds") && !cols.includes("feed_id")) return;
    db.pragma("foreign_keys = OFF");
    try {
        db.transaction(() => {
            if (tables.has("feeds") && cols.includes("feed_id")) {
                db.exec(`
                    UPDATE feed_history SET tree = (SELECT tree FROM feeds WHERE feeds.id = feed_history.feed_id)
                    WHERE feed_id IS NOT NULL
                `);
            }
            if (cols.includes("feed_id")) {
                db.exec(`
                    CREATE TABLE feed_history_new (
                        id      INTEGER PRIMARY KEY AUTOINCREMENT,
                        tree    TEXT    NOT NULL,
                        used_at TEXT    NOT NULL DEFAULT (datetime('now'))
                    );
                    INSERT INTO feed_history_new (id, tree, used_at)
                        SELECT id, tree, used_at FROM feed_history WHERE tree IS NOT NULL;
                    DROP TABLE feed_history;
                    ALTER TABLE feed_history_new RENAME TO feed_history;
                `);
            }
            db.exec(`DROP TABLE IF EXISTS feeds`);
        })();
    } finally {
        db.pragma("foreign_keys = ON");
    }
}

// Copies the database next to it, before a migration that deletes data.
// Never overwrites an earlier backup. Returns false if it couldn't be made.
function backupDb(db: Database.Database, rootPath: string, label: string): boolean {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    mkdirSync(backupsDir(rootPath), { recursive: true });
    const backup = join(backupsDir(rootPath), `library.${label}.${stamp}.db`);
    try {
        db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
        return true;
    } catch (err) {
        console.error("Database backup failed:", err);
        return false;
    }
}

/** A copy of the database next to it, before all scores are reset. */
export const backupBeforeReset = (rootPath: string): boolean => backupDb(getDb(), rootPath, "before-score-reset");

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

    // Migration 6b: tags get an order within their category. Existing tags
    // start alphabetical, the order they showed in.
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

    const comparisonCols = new Set(
        (db.prepare(`PRAGMA table_info(comparisons)`).all() as { name: string }[]).map((c) => c.name),
    );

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
    // Live Photos (livePhoto.ts): the clip's extension (".MOV") beside a photo
    // of the same name, which is one file with it.
    if (!fileCols.has("live_ext")) db.exec(`ALTER TABLE files ADD COLUMN live_ext TEXT`);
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
    // Exports moved into _sift/Exports with the rest (libraryDir.ts).
    db.prepare(
        `UPDATE exports SET path = '_sift/Exports/' || substr(path, 10) WHERE path LIKE '!_exports/%' ESCAPE '!'`,
    ).run();

    // Migration 14: duplicate groups set aside (the Model's "Ignore"), as
    // pairs of files (a < b).
    db.exec(`
        CREATE TABLE IF NOT EXISTS duplicate_ignores (
            a INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            b INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            PRIMARY KEY (a, b)
        )
    `);

    // Migration 14: search "not this" marks, per search words (lower case,
    // spaces evened). Not undo-tracked: the search's "left out" line is
    // where they're taken back. (kind 'yes', "more like this", is no longer
    // made; version 5 dropped those.)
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

    // Migration 16: a stamped file, once placed, stays out of Compare's
    // queue until it's stamped again (it used to come back whenever it
    // fell out of settled).
    if (!(db.prepare(`PRAGMA table_info(hearts)`).all() as { name: string }[]).some((c) => c.name === "placed")) {
        db.exec(`ALTER TABLE hearts ADD COLUMN placed INTEGER NOT NULL DEFAULT 0`);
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

    // Migration 16: a collection whose subfolders were kept when the app
    // offered to flatten them (it doesn't ask again; see flatten.ts).
    const folderCols = new Set(
        (db.prepare(`PRAGMA table_info(folders)`).all() as { name: string }[]).map((c) => c.name),
    );
    if (!folderCols.has("keep_subfolders")) {
        db.exec(`ALTER TABLE folders ADD COLUMN keep_subfolders INTEGER NOT NULL DEFAULT 0`);
    }

    // Migration 18: a tag's description switched off (kept, but not given to
    // the Model; see tagDescription in db/tags.ts).
    if (!(db.prepare(`PRAGMA table_info(tags)`).all() as { name: string }[]).some((c) => c.name === "description_off")) {
        db.exec(`ALTER TABLE tags ADD COLUMN description_off INTEGER NOT NULL DEFAULT 0`);
    }

    // Migration 20: measurers' numbers (measurers.ts), by content hash and
    // measurer (its folder's name); null: nothing to measure. A cache like
    // loudness: not undo-tracked.
    db.exec(`
        CREATE TABLE IF NOT EXISTS measurements (
            content_hash TEXT NOT NULL,
            measurer     TEXT NOT NULL,
            value        REAL,
            PRIMARY KEY (content_hash, measurer)
        );
    `);
    // Loudness had a table of its own for a while: its numbers move over
    // (the built-in Loudness measurer).
    const hadLoudness = db
        .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'loudness'`)
        .get();
    if (hadLoudness) {
        db.exec(`
            INSERT OR IGNORE INTO measurements (content_hash, measurer, value)
                SELECT content_hash, 'loudness', lufs FROM loudness;
            DROP TABLE loudness;
        `);
    }

    // Migration 17: a cull round under way (one, like pass_run: a bookmark,
    // not undo-tracked), so it outlasts a restart.
    db.exec(`
        CREATE TABLE IF NOT EXISTS cull_round (
            id         INTEGER PRIMARY KEY CHECK (id = 1),
            state      TEXT    NOT NULL,
            updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
        );
    `);

    // Migration 18: cull first (held.ts). A held file is in the library
    // but left out of everything but its folder in Browse and its cull: no
    // embeddings, no measuring. A folder can hold every file that arrives
    // from outside. Each folder's cull of its held files is saved (a
    // bookmark, not undo-tracked); "" is Unsorted.
    const heldCols = new Set((db.pragma("table_info(files)") as { name: string }[]).map((c) => c.name));
    if (!heldCols.has("held")) db.exec(`ALTER TABLE files ADD COLUMN held INTEGER NOT NULL DEFAULT 0`);
    const holdCols = new Set((db.pragma("table_info(folders)") as { name: string }[]).map((c) => c.name));
    if (!holdCols.has("hold_new")) db.exec(`ALTER TABLE folders ADD COLUMN hold_new INTEGER NOT NULL DEFAULT 0`);
    db.exec(`
        CREATE INDEX IF NOT EXISTS idx_files_held ON files(held) WHERE held = 1;
        CREATE TABLE IF NOT EXISTS held_culls (
            folder     TEXT    PRIMARY KEY,
            state      TEXT    NOT NULL,
            updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
        );
    `);

    // Migration 21: answers looked at again in a Doubts round (db/doubts.ts):
    // the answer then (1 yes, 0 no) and the file's content. While both
    // still hold, the Model doesn't doubt that answer again. Not
    // undo-tracked: undoing the answer changes it, which is enough.
    db.exec(`
        CREATE TABLE IF NOT EXISTS doubt_checks (
            file_id      INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
            tag_id       INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
            answer       INTEGER NOT NULL,
            content_hash TEXT    NOT NULL,
            PRIMARY KEY (file_id, tag_id)
        );
    `);

    // Migration 22: words for Taste (taste.ts): every word search ever made
    // (search history keeps only the latest; Clear history clears these too),
    // and phrases added to test (own = 1, kept until removed). Started with
    // the searches history still has.
    if (!(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'taste_words'`).get())) {
        db.exec(`
            CREATE TABLE taste_words (
                key  TEXT    PRIMARY KEY,
                text TEXT    NOT NULL,
                own  INTEGER NOT NULL DEFAULT 0,
                at   INTEGER NOT NULL
            );
            INSERT OR IGNORE INTO taste_words (key, text, own, at) SELECT query, text, 0, at FROM search_history;
        `);
    }
}
