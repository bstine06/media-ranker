import { describe, expect, it } from "vitest";
import { readdirSync } from "fs";
import { initDb, closeDb, getDb, addTagToFile, getTagsForFile } from "../src/main/db";
import { newLibrary, addFile, tag } from "./helpers";

// Opening a library made by an older version upgrades it, backed up first,
// without losing anything that's still used.

const version = () => getDb().pragma("user_version", { simple: true }) as number;
const backups = (dir: string) => readdirSync(dir).filter((n) => n.includes(".pre-migration."));

/** Pretends the library was last opened by an older version, and reopens it. */
function reopenAs(dir: string, oldVersion: number) {
    getDb().pragma(`user_version = ${oldVersion}`);
    closeDb();
    initDb(dir);
}

describe("migrations", () => {
    it("a new library is at the current version", () => {
        newLibrary();
        expect(version()).toBe(3);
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
        const ins = getDb().prepare(
            `INSERT INTO tag_checks (file_id, tag_id, seconds, rejected, passed) VALUES (?, ?, ?, ?, ?)`,
        );
        ins.run(f.id, cat, 12.5, 0, 0); // seconds only: goes
        ins.run(f.id, dog, 4, 1, 0); // a hard no: stays, seconds zeroed
        ins.run(f.id, owl, 0, 0, 1); // a pass no: stays
        const before = backups(dir).length;
        reopenAs(dir, 2);
        expect(backups(dir).length).toBe(before + 1);
        expect(version()).toBe(3);
        const left = getDb()
            .prepare(`SELECT tag_id, seconds, rejected, passed FROM tag_checks ORDER BY tag_id`)
            .all();
        expect(left).toEqual([
            { tag_id: dog, seconds: 0, rejected: 1, passed: 0 },
            { tag_id: owl, seconds: 0, rejected: 0, passed: 1 },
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
});
