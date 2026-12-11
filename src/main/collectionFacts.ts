import { getDb } from "./db";
import { settleClasses } from "./scores";
import { waitingByFolder } from "./hearts";

// Facts about each collection, worked out from its files (read-only): how
// many and of what kind, their size, where they rank, how settled they are,
// stamped files waiting for Compare, and how much of the full-coverage
// tagging is answered. Unsorted (files in no collection) gets them too.

export interface CollectionFacts {
    /** The collection's folder path (null: Unsorted). */
    path: string | null;
    files: number;
    photos: number;
    videos: number;
    gifs: number;
    /** Bytes. */
    size: number;
    /** The average place of its compared files in the library (best = 1). */
    averageRank: number | null;
    /** Its place among collections by that average (best = 1; Unsorted
     *  has none), out of `places`. */
    place: number | null;
    places: number;
    unseen: number;
    /** Compared but not settled (close ones too). */
    rough: number;
    settled: number;
    /** Stamped and waiting for Compare. */
    stamped: number;
    /** Of every full-coverage tag on every file, the share answered (yes
     *  or a firm no). null: no files, or no full-coverage tags. */
    answered: number | null;
}

export function getCollectionFacts(): CollectionFacts[] {
    const db = getDb();
    const folders = db
        .prepare(`SELECT id, path FROM folders WHERE instr(path, '/') = 0`)
        .all() as { id: number; path: string }[];
    const files = db
        .prepare(
            `SELECT id, folder_id, media_type, size, elo_score, comparison_count FROM files WHERE status = 'active' AND held = 0`,
        )
        .all() as {
        id: number;
        folder_id: number | null;
        media_type: "photo" | "video" | "gif";
        size: number;
        elo_score: number;
        comparison_count: number;
    }[];

    // Places among compared files, best first (ties share the better place).
    const scores = files
        .filter((f) => f.comparison_count > 0)
        .map((f) => f.elo_score)
        .sort((a, b) => b - a);
    const rankOf = (score: number): number => {
        let lo = 0;
        let hi = scores.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (scores[mid] > score) lo = mid + 1;
            else hi = mid;
        }
        return lo + 1;
    };
    const { classes } = settleClasses();
    const waiting = waitingByFolder();
    const answeredBy = answeredByFolder();

    const empty = (path: string | null): CollectionFacts => ({
        path,
        files: 0,
        photos: 0,
        videos: 0,
        gifs: 0,
        size: 0,
        averageRank: null,
        place: null,
        places: 0,
        unseen: 0,
        rough: 0,
        settled: 0,
        stamped: 0,
        answered: null,
    });
    const byId = new Map<number | null, CollectionFacts>();
    for (const fo of folders) byId.set(fo.id, empty(fo.path));
    byId.set(null, empty(null));
    const rankSums = new Map<number | null, { sum: number; n: number }>();
    for (const f of files) {
        const facts = byId.get(f.folder_id ?? null);
        if (!facts) continue;
        facts.files++;
        facts.size += f.size;
        if (f.media_type === "photo") facts.photos++;
        else if (f.media_type === "video") facts.videos++;
        else facts.gifs++;
        const cls = classes.get(f.id)?.cls;
        if (cls === "unseen") facts.unseen++;
        else if (cls === "settled") facts.settled++;
        else if (cls) facts.rough++;
        if (f.comparison_count > 0) {
            const r = rankSums.get(f.folder_id ?? null) ?? { sum: 0, n: 0 };
            r.sum += rankOf(f.elo_score);
            r.n++;
            rankSums.set(f.folder_id ?? null, r);
        }
    }
    for (const [id, facts] of byId) {
        const r = rankSums.get(id);
        if (r) facts.averageRank = r.sum / r.n;
        facts.stamped = waiting.get(id) ?? 0;
        const a = answeredBy.get(id);
        facts.answered = a && a.of > 0 ? a.answered / a.of : null;
    }
    // Places among collections (not Unsorted) by average rank.
    const ranked = [...byId.values()]
        .filter((f) => f.path !== null && f.averageRank !== null)
        .sort((a, b) => a.averageRank! - b.averageRank!);
    ranked.forEach((f, i) => {
        f.place = i + 1;
    });
    for (const f of byId.values()) f.places = ranked.length;
    return [...byId.values()];
}

/** Per collection: answered (file, full-coverage tag) pairs, of all. */
function answeredByFolder(): Map<number | null, { answered: number; of: number }> {
    const db = getDb();
    // Meant for full coverage: on itself and in its category (renderer
    // lib/fullCoverage.ts).
    const fullTags = `SELECT t.id FROM tags t LEFT JOIN tag_categories c ON c.id = t.category_id
                      WHERE t.sweep = 1 AND (t.category_id IS NULL OR c.sweep = 1)`;
    const tagCount = (db.prepare(`SELECT COUNT(*) AS n FROM (${fullTags})`).get() as { n: number }).n;
    const out = new Map<number | null, { answered: number; of: number }>();
    if (tagCount === 0) return out;
    const counts = db
        .prepare(`SELECT folder_id AS folder, COUNT(*) AS n FROM files WHERE status = 'active' AND held = 0 GROUP BY folder_id`)
        .all() as { folder: number | null; n: number }[];
    for (const c of counts) out.set(c.folder, { answered: 0, of: c.n * tagCount });
    // Yes (has it, own or inherited) or a firm no (taken off, a pass, the
    // folder's); yes wins, so each pair counts once.
    const rows = db
        .prepare(
            `SELECT f.folder_id AS folder, COUNT(*) AS n FROM (
                 SELECT file_id, tag_id FROM file_effective_tags
                 UNION SELECT file_id, tag_id FROM tag_checks WHERE rejected = 1 OR passed = 1
                 UNION SELECT file_id, tag_id FROM file_derived_noes
             ) a
             JOIN files f ON f.id = a.file_id
             WHERE f.status = 'active' AND f.held = 0 AND a.tag_id IN (${fullTags})
             GROUP BY f.folder_id`,
        )
        .all() as { folder: number | null; n: number }[];
    for (const r of rows) {
        const o = out.get(r.folder);
        if (o) o.answered = r.n;
    }
    return out;
}
