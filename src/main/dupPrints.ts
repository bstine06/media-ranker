// main/dupPrints.ts
// What the duplicate check keeps between checks (modelLearner.ts), in its
// own file in the library (_sift/duplicates.db): the files' prints
// (dupMath.ts), so a file is decoded once, and the pairs already looked at.
// All of it can be made again; deleting the file only makes the next check
// slower.

import Database from "better-sqlite3";
import { printsOf, type Prints } from "./dupMath";

/** Raised when prints or the matching change: everything kept is redone. */
const VERSION = 1;
/** Prints held in memory during a check, at most (bytes). */
const HELD_MAX = 256 * 1024 * 1024;

export interface DupStore {
    /** A file's prints, if kept. */
    get(id: number): Prints | null;
    /** Keeps a file's prints. `keep` false: only for this check. */
    put(id: number, key: string, side: number, data: Uint8Array, keep: boolean): Prints;
    /** What a look at this pair said (a < b), if both are as they were. */
    looked(a: number, b: number): boolean | null;
    setLooked(a: number, b: number, same: boolean): void;
    close(): void;
}

/** `keys`: the files there are now, each with what its prints depend on
 *  (contents, crop, turns). Prints of files gone or changed are dropped,
 *  with their pairs. */
export function openDupStore(file: string, keys: Map<number, string>): DupStore {
    const db = new Database(file);
    db.pragma("journal_mode = WAL");
    if (db.pragma("user_version", { simple: true }) !== VERSION) {
        db.exec(`DROP TABLE IF EXISTS prints; DROP TABLE IF EXISTS pairs;`);
        db.pragma(`user_version = ${VERSION}`);
    }
    db.exec(`
        CREATE TABLE IF NOT EXISTS prints (
            file_id INTEGER PRIMARY KEY,
            key     TEXT    NOT NULL,
            side    INTEGER NOT NULL,
            data    BLOB    NOT NULL
        );
        CREATE TABLE IF NOT EXISTS pairs (
            a    INTEGER NOT NULL,
            b    INTEGER NOT NULL,
            same INTEGER NOT NULL,
            PRIMARY KEY (a, b)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS pairs_b ON pairs(b);
    `);
    const dropPrints = db.prepare(`DELETE FROM prints WHERE file_id = ?`);
    const dropPairs = db.prepare(`DELETE FROM pairs WHERE a = ? OR b = ?`);
    db.transaction(() => {
        for (const r of db.prepare(`SELECT file_id, key FROM prints`).all() as { file_id: number; key: string }[]) {
            if (keys.get(r.file_id) === r.key) continue;
            dropPrints.run(r.file_id);
            dropPairs.run(r.file_id, r.file_id);
        }
    })();

    const read = db.prepare(`SELECT side, data FROM prints WHERE file_id = ?`);
    const write = db.prepare(`INSERT OR REPLACE INTO prints (file_id, key, side, data) VALUES (?, ?, ?, ?)`);
    const readPair = db.prepare(`SELECT same FROM pairs WHERE a = ? AND b = ?`);
    const writePair = db.prepare(`INSERT OR REPLACE INTO pairs (a, b, same) VALUES (?, ?, ?)`);

    // The least recently used go first; ones that couldn't be kept on disk
    // stay, or they'd be decoded again.
    const held = new Map<number, { prints: Prints; kept: boolean }>();
    let bytes = 0;
    const sizeOf = (p: Prints) => p.data.length * 3;
    const hold = (id: number, prints: Prints, kept: boolean): Prints => {
        held.set(id, { prints, kept });
        bytes += sizeOf(prints);
        for (const [other, h] of held) {
            if (bytes <= HELD_MAX) break;
            if (other === id || !h.kept) continue;
            held.delete(other);
            bytes -= sizeOf(h.prints);
        }
        return prints;
    };

    return {
        get(id) {
            const h = held.get(id);
            if (h) {
                held.delete(id);
                held.set(id, h);
                return h.prints;
            }
            const r = read.get(id) as { side: number; data: Buffer } | undefined;
            return r ? hold(id, printsOf(r.data, r.side), true) : null;
        },
        put(id, key, side, data, keep) {
            if (keep) write.run(id, key, side, data);
            return hold(id, printsOf(data, side), keep);
        },
        looked(a, b) {
            const r = readPair.get(a, b) as { same: number } | undefined;
            return r ? r.same === 1 : null;
        },
        setLooked(a, b, same) {
            writePair.run(a, b, same ? 1 : 0);
        },
        close() {
            db.close();
        },
    };
}
