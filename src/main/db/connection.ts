import Database from "better-sqlite3";

// The open library database (initDb in schema.ts opens it).

let db: Database.Database | null = null;

export function getDb(): Database.Database {
    if (!db) throw new Error("Database not initialized. Call initDb() first.");
    return db;
}

export function closeDb(): void {
    if (db) {
        db.close();
        db = null;
    }
}

/** The open connection, if any (initDb). */
export const peekDb = (): Database.Database | null => db;

/** Makes this the open connection (initDb). */
export function setDb(next: Database.Database): void {
    db = next;
}
