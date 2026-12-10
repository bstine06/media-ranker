import { describe, expect, it } from "vitest";
import { readdirSync } from "fs";
import path from "path";
import { initDb, closeDb, getDb, addTagToFile, getTagsForFile, upsertTagCategory } from "../src/main/db";
import { recordPick } from "../src/main/elo";
import { newLibrary, addFile, tag } from "./helpers";

// Opening a library made by an older version upgrades it, backed up first,
// without losing anything that's still used.

const version = () => getDb().pragma("user_version", { simple: true }) as number;
/** The version a library is at after opening (schema.ts SCHEMA_VERSION). */
const CURRENT = 7;
const backups = (dir: string) =>
    readdirSync(path.join(dir, "_sift", "backups")).filter((n) => n.includes(".pre-migration."));

/** Puts back the columns version 4 dropped, as an older library has them. */
function addOldColumns() {
    getDb().exec(`
        ALTER TABLE tag_checks ADD COLUMN seconds REAL NOT NULL DEFAULT 0;
        ALTER TABLE tag_categories ADD COLUMN quick_tags INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE comparisons ADD COLUMN domain_path TEXT NOT NULL DEFAULT '';
        ALTER TABLE comparisons ADD COLUMN winner_score_before REAL;
        ALTER TABLE comparisons ADD COLUMN loser_score_before REAL;
    `);
}
const columns = (table: string) => (getDb().pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);

/** Pretends the library was last opened by an older version, and reopens it. */
function reopenAs(dir: string, oldVersion: number) {
    getDb().pragma(`user_version = ${oldVersion}`);
    closeDb();
    initDb(dir);
}

describe("migrations", () => {
    it("a new library is at the current version", () => {
        newLibrary();
        expect(version()).toBe(CURRENT);
    });

    it("an up-to-date library opens without a new backup, data intact", () => {
        const dir = newLibrary();
        const f = addFile("a.jpg");
        addTagToFile(f.id, tag("cat"));
        const before = backups(dir).length;
        closeDb();
        initDb(dir);
        expect(backups(dir).length).toBe(before);
        expect(getTagsForFile(f.id).map((t) => t.name)).toEqual(["cat"]);
    });

    it("v3: Sweep's tag seconds are cleared, real noes kept, backup made", () => {
        const dir = newLibrary();
        const f = addFile("a.jpg");
        const [cat, dog, owl] = [tag("cat"), tag("dog"), tag("owl")];
        addOldColumns();
        const ins = getDb().prepare(
            `INSERT INTO tag_checks (file_id, tag_id, seconds, rejected, passed) VALUES (?, ?, ?, ?, ?)`,
        );
        ins.run(f.id, cat, 12.5, 0, 0); // seconds only: goes
        ins.run(f.id, dog, 4, 1, 0); // a hard no: stays, seconds zeroed
        ins.run(f.id, owl, 0, 0, 1); // a pass no: stays
        const before = backups(dir).length;
        reopenAs(dir, 2);
        expect(backups(dir).length).toBe(before + 1);
        expect(version()).toBe(CURRENT);
        const left = getDb().prepare(`SELECT tag_id, rejected, passed FROM tag_checks ORDER BY tag_id`).all();
        expect(left).toEqual([
            { tag_id: dog, rejected: 1, passed: 0 },
            { tag_id: owl, rejected: 0, passed: 1 },
        ]);
    });

    it("v2: tags differing only by case become one, files keep it", () => {
        const dir = newLibrary();
        const f = addFile("a.jpg");
        const g = addFile("b.jpg");
        const db = getDb();
        const upper = Number(db.prepare(`INSERT INTO tags (name) VALUES ('Cat')`).run().lastInsertRowid);
        const lower = Number(db.prepare(`INSERT INTO tags (name) VALUES ('cat')`).run().lastInsertRowid);
        db.prepare(`INSERT INTO file_tags (file_id, tag_id) VALUES (?, ?)`).run(f.id, upper);
        db.prepare(`INSERT INTO file_tags (file_id, tag_id) VALUES (?, ?)`).run(g.id, lower);
        reopenAs(dir, 1);
        const names = (getDb().prepare(`SELECT name FROM tags`).all() as { name: string }[]).map((r) => r.name);
        expect(names).toEqual(["cat"]);
        expect(getTagsForFile(f.id).map((t) => t.name)).toEqual(["cat"]);
        expect(getTagsForFile(g.id).map((t) => t.name)).toEqual(["cat"]);
    });

    it("reopening twice doesn't run a migration again", () => {
        const dir = newLibrary();
        reopenAs(dir, 2);
        const n = backups(dir).length;
        closeDb();
        initDb(dir);
        expect(backups(dir).length).toBe(n);
    });

    it("v4: unused columns dropped, everything else kept, backup made", () => {
        const dir = newLibrary();
        const [a, b, c] = [addFile("a.jpg"), addFile("b.jpg"), addFile("c.jpg")];
        const cat = tag("cat");
        const cats = upsertTagCategory("Animals", "#fff", "paw").id;
        recordPick([a.id, b.id]);
        recordPick([c.id, a.id]);
        addOldColumns();
        const db = getDb();
        db.prepare(`UPDATE comparisons SET domain_path = '/lib', winner_score_before = 1000, loser_score_before = 990`).run();
        const ins = db.prepare(`INSERT INTO tag_checks (file_id, tag_id, seconds, rejected, passed) VALUES (?, ?, ?, ?, ?)`);
        ins.run(a.id, cat, 3, 1, 0); // a hard no with old seconds: kept
        ins.run(b.id, cat, 9, 0, 0); // only seconds: goes
        const picks = db.prepare(`SELECT id, winner_id, loser_id, outside, weight, timestamp FROM comparisons ORDER BY id`).all();
        const files = db.prepare(`SELECT * FROM files ORDER BY id`).all();
        const before = backups(dir).length;
        reopenAs(dir, 3);
        expect(version()).toBe(CURRENT);
        expect(backups(dir).length).toBe(before + 1);
        expect(columns("tag_checks")).not.toContain("seconds");
        expect(columns("tag_categories")).not.toContain("quick_tags");
        for (const col of ["domain_path", "winner_score_before", "loser_score_before"]) {
            expect(columns("comparisons")).not.toContain(col);
        }
        expect(getDb().prepare(`SELECT id, winner_id, loser_id, outside, weight, timestamp FROM comparisons ORDER BY id`).all()).toEqual(picks);
        expect(getDb().prepare(`SELECT * FROM files ORDER BY id`).all()).toEqual(files);
        expect(getDb().prepare(`SELECT file_id, tag_id, rejected, passed FROM tag_checks`).all()).toEqual([
            { file_id: a.id, tag_id: cat, rejected: 1, passed: 0 },
        ]);
        expect(getDb().prepare(`SELECT name FROM tag_categories WHERE id = ?`).get(cats)).toEqual({ name: "Animals" });
    });

    it("v4 on a library that never had those columns is fine", () => {
        const dir = newLibrary();
        reopenAs(dir, 3);
        expect(version()).toBe(CURRENT);
        recordPick([addFile("a.jpg").id, addFile("b.jpg").id]);
        expect(getDb().prepare(`SELECT COUNT(*) AS n FROM comparisons`).get()).toEqual({ n: 1 });
    });

    it("v5: saved feeds dropped (and v6 then clears the recent filters)", () => {
        const dir = newLibrary();
        const db = getDb();
        // As an older library has them.
        db.exec(`
            DROP TABLE feed_history;
            CREATE TABLE feeds (
                id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, tree TEXT NOT NULL,
                order_index INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE TABLE feed_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT, feed_id INTEGER REFERENCES feeds(id) ON DELETE CASCADE,
                tree TEXT, used_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
        `);
        const saved = JSON.stringify({ kind: "tag", id: 1 });
        const plain = JSON.stringify({ kind: "tag", id: 2 });
        db.prepare(`INSERT INTO feeds (name, tree) VALUES ('Beach', ?)`).run(saved);
        db.prepare(`INSERT INTO feed_history (feed_id, used_at) VALUES (1, '2026-01-02')`).run();
        db.prepare(`INSERT INTO feed_history (tree, used_at) VALUES (?, '2026-01-01')`).run(plain);
        const before = backups(dir).length;
        reopenAs(dir, 4);
        expect(version()).toBe(CURRENT);
        expect(backups(dir).length).toBe(before + 1);
        const tables = (getDb().prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name);
        expect(tables).not.toContain("feeds");
        expect(columns("feed_history")).not.toContain("feed_id");
        expect(getDb().prepare(`SELECT tree FROM feed_history`).all()).toEqual([]);
    });

    it("v6: recent filters cleared (the filter builder is gone)", () => {
        const dir = newLibrary();
        getDb().prepare(`INSERT INTO feed_history (tree) VALUES (?)`).run(JSON.stringify({ kind: "tag", id: 1 }));
        reopenAs(dir, 5);
        expect(version()).toBe(CURRENT);
        expect(getDb().prepare(`SELECT tree FROM feed_history`).all()).toEqual([]);
        // Filters used after that are kept.
        getDb().prepare(`INSERT INTO feed_history (tree) VALUES (?)`).run(JSON.stringify({ kind: "tag", id: 2 }));
        reopenAs(dir, 6);
        expect(getDb().prepare(`SELECT tree FROM feed_history`).all()).toHaveLength(1);
    });

    it("v5: \"more like this\" search marks go, \"not this\" stays", () => {
        const dir = newLibrary();
        const [a, b] = [addFile("a.jpg"), addFile("b.jpg")];
        const ins = getDb().prepare(`INSERT INTO search_marks (query, file_id, kind, at) VALUES ('cat', ?, ?, 1)`);
        ins.run(a.id, "no");
        ins.run(b.id, "yes");
        reopenAs(dir, 4);
        const rows = getDb().prepare(`SELECT file_id, kind FROM search_marks`).all();
        expect(rows).toEqual([{ file_id: a.id, kind: "no" }]);
    });

    it("v5 on a library that never had feeds is fine", () => {
        const dir = newLibrary();
        reopenAs(dir, 4);
        expect(version()).toBe(CURRENT);
        expect(columns("feed_history")).toEqual(["id", "tree", "used_at"]);
    });
    it("v7 drops the old folder metadata, values and all, after a backup", () => {
        const dir = newLibrary();
        getDb().exec(`
            CREATE TABLE metadata_fields (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, type TEXT NOT NULL);
            CREATE TABLE folder_metadata (id INTEGER PRIMARY KEY, folder_id INTEGER, field_id INTEGER, value TEXT);
            INSERT INTO metadata_fields (id, name, type) VALUES (1, 'Source', 'string');
            INSERT INTO folder_metadata (folder_id, field_id, value) VALUES (1, 1, 'x');
        `);
        const before = backups(dir).length;
        reopenAs(dir, 6);
        expect(version()).toBe(CURRENT);
        expect(backups(dir).length).toBe(before + 1);
        const tables = (getDb().prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map(
            (t) => t.name,
        );
        expect(tables).not.toContain("folder_metadata");
        expect(tables).not.toContain("metadata_fields");
        expect(tables).toContain("collection_fields");
    });
});
