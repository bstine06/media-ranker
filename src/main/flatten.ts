// Subfolders inside collections. The app is built on flat collections, with
// tags doing what subfolders did (in more than one dimension at once), so it
// offers to flatten: the files move up into their collection's folder and
// each subfolder's name can become a tag on the files that were in it. It
// never flattens without asking. A collection whose subfolders were kept
// (keep_subfolders) isn't asked again; Flatten stays in its menu.
//
// Only media counts: a subfolder holding nothing but other files (notes,
// project files) isn't one here. Sidecars go with their files (sidecars.ts).
// One undo step puts everything back: files, sidecars, tags and the
// emptied subfolders.

import fs from "fs/promises";
import { existsSync } from "fs";
import path from "path";
import {
    addTagToFile,
    getDb,
    moveFileRecord,
    normalizeTagName,
    upsertFolder,
    upsertTag,
    type DbFile,
} from "./db";
import { beginStep, type Step } from "./undo";
import { findSidecars, moveSidecars, sidecarDest } from "./sidecars";
import { INTERNAL_NAMES } from "./config";

/** One subfolder name, as it'd become a tag (the same name at any depth or
 *  in more than one place is one row). */
export interface SubfolderName {
    /** The tag name it makes (lower case, single spaces). */
    key: string;
    /** As it's written on disk (the first seen). */
    name: string;
    /** Files in a subfolder of that name (at any depth). */
    files: number;
    /** A name that says nothing (New Folder, misc, a number…): unticked. */
    vague: boolean;
}

export interface SubfolderReport {
    /** The collection's folder name. */
    folder: string;
    /** Files in its subfolders. */
    files: number;
    names: SubfolderName[];
    /** Files that'd get a new name moving up (one of that name is there). */
    renames: number;
    /** Its subfolders were kept when asked. */
    kept: boolean;
}

const VAGUE =
    /^(new folder|untitled folder|folder|misc|miscellaneous|other|others|stuff|temp|tmp|new|old|copies|copy|export|exports|download|downloads|\d+)( \(?\d+\)?)?$/i;

/** Files in subfolders (deeper than a collection's own folder), active. */
function nestedFiles(folder?: string): DbFile[] {
    const all = getDb()
        .prepare(
            `SELECT * FROM files WHERE status = 'active' AND path LIKE '%/%/%' ${folder != null ? "AND path LIKE ? ESCAPE '\\'" : ""}
             ORDER BY path`,
        )
        .all(...(folder != null ? [`${folder.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`] : [])) as DbFile[];
    return all.filter((f) => {
        const top = f.path.split("/")[0];
        return !top.startsWith(".") && !INTERNAL_NAMES.has(top);
    });
}

/** The subfolder names between a file's collection and the file. */
const subfoldersOf = (rel: string): string[] => rel.split("/").slice(1, -1);

const stemExt = (name: string): [string, string] => {
    const ext = path.extname(name);
    return [name.slice(0, name.length - ext.length), ext];
};

/** A name not in `taken` (lower case: the disk ignores case): "a.jpg",
 *  else "a (2).jpg", "a (3).jpg"… (as moves into a collection do). */
/** A name not taken, for the file and its Live Photo clip (`liveExt`) alike. */
function freeName(name: string, taken: Set<string>, liveExt: string | null = null): string {
    const [stem, ext] = stemExt(name);
    const free = (s: string) => !taken.has((s + ext).toLowerCase()) && !(liveExt && taken.has((s + liveExt).toLowerCase()));
    if (free(stem)) return name;
    for (let i = 2; ; i++) {
        if (free(`${stem} (${i})`)) return `${stem} (${i})${ext}`;
    }
}

/** Names already used directly in a collection's folder, on disk. */
async function namesIn(dir: string): Promise<Set<string>> {
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    return new Set(names.map((n) => n.toLowerCase()));
}

/** Every collection with files in subfolders, and what flattening it would do. */
export async function subfolderReports(root: string): Promise<SubfolderReport[]> {
    const byFolder = new Map<string, DbFile[]>();
    for (const f of nestedFiles()) {
        const top = f.path.split("/")[0];
        const list = byFolder.get(top) ?? [];
        list.push(f);
        byFolder.set(top, list);
    }
    const kept = new Set(
        (getDb().prepare(`SELECT path FROM folders WHERE keep_subfolders = 1`).all() as { path: string }[]).map(
            (r) => r.path,
        ),
    );
    const out: SubfolderReport[] = [];
    for (const [folder, files] of byFolder) {
        const names = new Map<string, SubfolderName>();
        for (const f of files) {
            // A file counts once per name, however deep.
            for (const sub of new Set(subfoldersOf(f.path))) {
                const key = normalizeTagName(sub);
                if (!key) continue;
                const row = names.get(key) ?? { key, name: sub, files: 0, vague: VAGUE.test(key) };
                row.files++;
                names.set(key, row);
            }
        }
        const taken = await namesIn(path.join(root, folder));
        let renames = 0;
        for (const f of files) {
            const name = freeName(f.filename, taken);
            if (name !== f.filename) renames++;
            taken.add(name.toLowerCase());
        }
        out.push({
            folder,
            files: files.length,
            names: [...names.values()].sort((a, b) => b.files - a.files || a.key.localeCompare(b.key)),
            renames,
            kept: kept.has(folder),
        });
    }
    return out.sort((a, b) => a.folder.localeCompare(b.folder));
}

/** Remembers that a collection's subfolders stay (not asked again), or
 *  forgets it (`keep` false). */
export function keepSubfolders(folder: string, keep: boolean): void {
    getDb().prepare(`UPDATE folders SET keep_subfolders = ? WHERE path = ?`).run(keep ? 1 : 0, folder);
}

/** What a flatten touches outside: keeping the watcher off the paths it
 *  moves, and telling the views. */
export interface FlattenHost {
    ignore: (paths: string[]) => void;
    renamed: (file: DbFile, oldRel: string, newRel: string) => void;
}

export interface FlattenResult {
    moved: number;
    renamed: number;
    tagged: number;
    errors: string[];
}

/**
 * Flattens `folder`: every file in its subfolders moves up into it (a clash
 * gets " (2)"…), its sidecars with it, and gets a tag for each of its
 * subfolders' names `tags` says to (key → tag name; missing or null: no
 * tag). Emptied subfolders are removed. One undo step.
 */
export async function flattenCollection(
    root: string,
    folder: string,
    tags: Record<string, string | null>,
    host: FlattenHost,
): Promise<FlattenResult> {
    const result: FlattenResult = { moved: 0, renamed: 0, tagged: 0, errors: [] };
    const files = nestedFiles(folder);
    const dir = path.join(root, folder);
    if (files.length === 0 || !existsSync(dir)) return result;
    const step = beginStep(`Flattened ${folder}`);
    try {
        const folderRow = upsertFolder(folder, folder);
        const taken = await namesIn(dir);
        const leaving = new Set(files.map((f) => path.join(root, f.path)));
        const tagIds = new Map<string, number>();
        for (const f of files) {
            const src = path.join(root, f.path);
            try {
                if (!existsSync(src)) throw new Error("not found");
                const cars = await findSidecars(src, leaving, f.live_ext ?? null);
                const name = freeName(f.filename, taken, f.live_ext ?? null);
                taken.add(name.toLowerCase());
                if (f.live_ext) taken.add((stemExt(name)[0] + f.live_ext).toLowerCase());
                const dest = path.join(dir, name);
                host.ignore([src, dest]);
                await fs.rename(src, dest);
                step.disk({ kind: "move", from: src, to: dest, fileId: f.id });
                await moveSidecars(cars, (c) => sidecarDest(c, dest), step);
                const newRel = `${folder}/${name}`;
                step.db(() => {
                    moveFileRecord(f.id, newRel, name, folderRow.id, false);
                    for (const sub of new Set(subfoldersOf(f.path))) {
                        const tagName = tags[normalizeTagName(sub)];
                        if (!tagName || !normalizeTagName(tagName)) continue;
                        let id = tagIds.get(tagName);
                        if (id == null) {
                            id = upsertTag(normalizeTagName(tagName)).id;
                            tagIds.set(tagName, id);
                        }
                        addTagToFile(f.id, id);
                        result.tagged++;
                    }
                });
                result.moved++;
                if (name !== f.filename) result.renamed++;
                host.renamed(f, f.path, newRel);
            } catch (err) {
                console.error("Flatten: couldn't move", f.path, err);
                result.errors.push(`Couldn't move ${f.path}`);
            }
        }
        await removeEmptied(dir, step);
    } finally {
        step.commit();
    }
    // Flattened: subfolders that turn up later are asked about again.
    keepSubfolders(folder, false);
    return result;
}

/** Removes the subfolders under `dir` left empty (bar .DS_Store), deepest
 *  first, each recorded so undo makes it again. */
async function removeEmptied(dir: string, step: Step): Promise<void> {
    const walk = async (d: string): Promise<boolean> => {
        const entries = await fs.readdir(d, { withFileTypes: true }).catch(() => null);
        if (!entries) return false;
        let empty = true;
        for (const e of entries) {
            if (e.isDirectory()) {
                if (!(await walk(path.join(d, e.name)))) empty = false;
            } else if (e.name !== ".DS_Store") empty = false;
        }
        if (d === dir || !empty) return false;
        await fs.rm(path.join(d, ".DS_Store"), { force: true });
        await fs.rmdir(d);
        step.disk({ kind: "rmdir", path: d });
        return true;
    };
    await walk(dir);
}
