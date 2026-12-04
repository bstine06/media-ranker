import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import Database from "better-sqlite3";
import { initDb, closeDb } from "../src/main/db";
import { APP_DIR, dbPath, modelDbPath, moveIntoAppFolder, thumbDir } from "../src/main/libraryDir";

// A library's own files live in one visible _sift folder; an older
// library's loose ones move in on opening, and never over anything.

const lib = () => mkdtempSync(path.join(tmpdir(), "sift-lib-"));
const put = (root: string, rel: string, text = rel) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
};
const read = (root: string, rel: string) => readFileSync(path.join(root, rel), "utf-8");
const rootNames = (root: string) => readdirSync(root).filter((n) => n !== ".DS_Store").sort();

describe("the _sift folder", () => {
    it("an older library's loose files all move in; media stays", () => {
        const root = lib();
        put(root, "_media_index.db", "db");
        put(root, "_media_index.db-wal", "wal");
        put(root, "_media_index.pre-migration.2026-12-01T00-00-00-000Z.db", "backup");
        put(root, "_model_index.db", "model");
        put(root, "_thumbnails/abc.jpg", "thumb");
        put(root, "_exports/cat (edited).jpg", "export");
        put(root, ".sift-undo/123-held.jpg", "held");
        put(root, "beach/a.jpg", "photo");
        moveIntoAppFolder(root);
        expect(rootNames(root)).toEqual([APP_DIR, "beach"]);
        expect(read(root, "_sift/library.db")).toBe("db");
        expect(read(root, "_sift/library.db-wal")).toBe("wal");
        expect(read(root, "_sift/backups/library.pre-migration.2026-12-01T00-00-00-000Z.db")).toBe("backup");
        expect(read(root, "_sift/model.db")).toBe("model");
        expect(read(root, "_sift/thumbnails/abc.jpg")).toBe("thumb");
        expect(read(root, "_sift/Exports/cat (edited).jpg")).toBe("export");
        expect(read(root, "_sift/undo/123-held.jpg")).toBe("held");
        expect(read(root, "beach/a.jpg")).toBe("photo");
    });

    it("cut short: the next open moves what's left", () => {
        const root = lib();
        put(root, "_sift/library.db", "db");
        put(root, "_media_index.db-wal", "wal");
        moveIntoAppFolder(root);
        expect(read(root, "_sift/library.db-wal")).toBe("wal");
        expect(existsSync(path.join(root, "_media_index.db-wal"))).toBe(false);
    });

    it("never over something already in _sift (an older app's fresh database stays put)", () => {
        const root = lib();
        put(root, "_sift/library.db", "ours");
        put(root, "_media_index.db", "fresh from an old version");
        moveIntoAppFolder(root);
        expect(read(root, "_sift/library.db")).toBe("ours");
        expect(read(root, "_media_index.db")).toBe("fresh from an old version");
    });

    it("opening an older library: the database is read from its new place, exports re-pointed", () => {
        const root = lib();
        // A real old database at the root, with an export row.
        initDb(root);
        closeDb();
        const old = new Database(dbPath(root));
        old.prepare(
            `INSERT INTO exports (source_name, path, filename, media_type, content_hash, edits_key) VALUES ('a.jpg', '_exports/a (edited).jpg', 'a (edited).jpg', 'photo', 'h', 'k')`,
        ).run();
        old.close();
        // Put it back the old way.
        renameSync(dbPath(root), path.join(root, "_media_index.db"));
        for (const ext of ["-wal", "-shm"]) if (existsSync(dbPath(root) + ext)) rmSync(dbPath(root) + ext);
        const db = initDb(root);
        expect(existsSync(path.join(root, "_media_index.db"))).toBe(false);
        expect(db.name).toBe(dbPath(root));
        expect((db.prepare(`SELECT path FROM exports`).get() as { path: string }).path).toBe("_sift/Exports/a (edited).jpg");
        closeDb();
        expect(thumbDir(root)).toBe(path.join(root, "_sift", "thumbnails"));
        expect(modelDbPath(root)).toBe(path.join(root, "_sift", "model.db"));
    });
});
