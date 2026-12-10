import { basename } from "path";
import { type CollectionFieldType, type DbCollectionField, type DbLinkSite } from "./types";
import { getDb } from "./connection";
import { upsertFolder } from "./folders";
import { setFieldLookup, type FieldNode } from "../tagFilter";
import {
    dateInRange,
    normalizeLink,
    parseDate,
    patternError,
    siteFor,
    wordsOf,
} from "../../renderer/src/lib/collectionValues";

// Collection fields: what collections (top-level folders) can have values
// for, defined once for the library: a name (one per name, any case), a
// type (date, link or text), whether a collection holds several values in
// order, and whether every collection's panel shows it empty. Plus the
// sites that show links their own way. Values and fields are library data
// (undo-tracked); each change here runs inside one undo step.

export const FIELD_TYPES: CollectionFieldType[] = ["date", "link", "text"];
const MAX_NAME = 80;
const MAX_VALUE = 2000;
const MAX_VALUES = 200;
const MAX_ICON = 100_000;

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

// ── Fields ──────────────────────────────────────────────────────────────────

export function listFields(): DbCollectionField[] {
    return getDb().prepare(`SELECT * FROM collection_fields ORDER BY position, id`).all() as DbCollectionField[];
}

function fieldById(id: number): DbCollectionField | undefined {
    return getDb().prepare(`SELECT * FROM collection_fields WHERE id = ?`).get(id) as DbCollectionField | undefined;
}

function nameError(name: string, except: number | null): string | null {
    if (!name) return "A field needs a name";
    if (name.length > MAX_NAME) return "That name is too long";
    const clash = getDb()
        .prepare(`SELECT name FROM collection_fields WHERE name = ? COLLATE NOCASE AND id IS NOT ?`)
        .get(name, except) as { name: string } | undefined;
    return clash ? `There's already a field named "${clash.name}"` : null;
}

export function createField(input: {
    name: string;
    type: CollectionFieldType;
    multi: boolean;
    everywhere: boolean;
}): Result<{ field: DbCollectionField }> {
    const name = input.name.trim().replace(/\s+/g, " ");
    const err = nameError(name, null);
    if (err) return { ok: false, error: err };
    if (!FIELD_TYPES.includes(input.type)) return { ok: false, error: "Unknown field type" };
    const db = getDb();
    const { next } = db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS next FROM collection_fields`).get() as {
        next: number;
    };
    const info = db
        .prepare(`INSERT INTO collection_fields (name, type, multi, everywhere, position) VALUES (?, ?, ?, ?, ?)`)
        .run(name, input.type, input.multi ? 1 : 0, input.everywhere ? 1 : 0, next);
    return { ok: true, field: fieldById(Number(info.lastInsertRowid))! };
}

export function renameField(id: number, name: string): Result {
    name = name.trim().replace(/\s+/g, " ");
    if (!fieldById(id)) return { ok: false, error: "That field is gone" };
    const err = nameError(name, id);
    if (err) return { ok: false, error: err };
    getDb().prepare(`UPDATE collection_fields SET name = ? WHERE id = ?`).run(name, id);
    return { ok: true };
}

export function setFieldEverywhere(id: number, everywhere: boolean): void {
    getDb().prepare(`UPDATE collection_fields SET everywhere = ? WHERE id = ?`).run(everywhere ? 1 : 0, id);
}

/** Fields in this order (ids not given keep their places after). */
export function reorderFields(ids: number[]): void {
    const db = getDb();
    const rest = listFields()
        .map((f) => f.id)
        .filter((id) => !ids.includes(id));
    const set = db.prepare(`UPDATE collection_fields SET position = ? WHERE id = ?`);
    [...ids, ...rest].forEach((id, i) => set.run(i, id));
}

/** How many collections have a value for the field. */
export function fieldUsage(id: number): number {
    return (
        getDb().prepare(`SELECT COUNT(DISTINCT folder_id) AS n FROM collection_values WHERE field_id = ?`).get(id) as {
            n: number;
        }
    ).n;
}

export function deleteField(id: number): void {
    const db = getDb();
    db.prepare(`DELETE FROM collection_values WHERE field_id = ?`).run(id);
    db.prepare(`DELETE FROM collection_fields WHERE id = ?`).run(id);
}

/** A value as another type, or null when it doesn't convert. */
export function convertValue(value: string, from: CollectionFieldType, to: CollectionFieldType): string | null {
    if (from === to || to === "text") return value;
    if (to === "date") {
        const d = parseDate(value);
        return "value" in d ? d.value : null;
    }
    return normalizeLink(value);
}

interface ValueRow {
    id: number;
    folder_id: number;
    field_id: number;
    position: number;
    value: string;
    path: string;
}

/** What changing a field's type or "several values" would do: values that
 *  don't convert (or don't fit one value) are dropped. */
function planChange(
    id: number,
    type: CollectionFieldType,
    multi: boolean,
): { field: DbCollectionField; keep: Map<number, string>; dropped: { collection: string; value: string }[] } | null {
    const field = fieldById(id);
    if (!field) return null;
    const rows = getDb()
        .prepare(
            `SELECT v.*, fo.path FROM collection_values v JOIN folders fo ON fo.id = v.folder_id
             WHERE v.field_id = ? ORDER BY fo.path, v.position, v.id`,
        )
        .all(id) as ValueRow[];
    const keep = new Map<number, string>();
    const dropped: { collection: string; value: string }[] = [];
    const filled = new Set<number>();
    for (const r of rows) {
        const v = convertValue(r.value, field.type, type);
        if (v === null || (!multi && filled.has(r.folder_id))) {
            dropped.push({ collection: r.path, value: r.value });
            continue;
        }
        filled.add(r.folder_id);
        keep.set(r.id, v);
    }
    return { field, keep, dropped };
}

export function fieldChangePreview(
    id: number,
    type: CollectionFieldType,
    multi: boolean,
): { dropped: { collection: string; value: string }[] } {
    return { dropped: planChange(id, type, multi)?.dropped ?? [] };
}

/** A field's type and "several values" changed: values that convert are
 *  kept (converted), the rest dropped (see fieldChangePreview). */
export function changeField(id: number, type: CollectionFieldType, multi: boolean): Result {
    if (!FIELD_TYPES.includes(type)) return { ok: false, error: "Unknown field type" };
    const plan = planChange(id, type, multi);
    if (!plan) return { ok: false, error: "That field is gone" };
    const db = getDb();
    const rows = db.prepare(`SELECT id, value FROM collection_values WHERE field_id = ?`).all(id) as {
        id: number;
        value: string;
    }[];
    const drop = db.prepare(`DELETE FROM collection_values WHERE id = ?`);
    const set = db.prepare(`UPDATE collection_values SET value = ? WHERE id = ?`);
    for (const r of rows) {
        const v = plan.keep.get(r.id);
        if (v === undefined) drop.run(r.id);
        else if (v !== r.value) set.run(v, r.id);
    }
    db.prepare(`UPDATE collection_fields SET type = ?, multi = ? WHERE id = ?`).run(type, multi ? 1 : 0, id);
    return { ok: true };
}

// ── Values ──────────────────────────────────────────────────────────────────

/** How many fields a collection has values for. */
export function countFolderFields(folderId: number): number {
    return (
        getDb().prepare(`SELECT COUNT(DISTINCT field_id) AS n FROM collection_values WHERE folder_id = ?`).get(folderId) as {
            n: number;
        }
    ).n;
}

export interface CollectionValues {
    /** The collection (its folder path). */
    path: string;
    fieldId: number;
    /** In the collection's order. */
    values: string[];
}

/** Every collection's values, one entry per collection and field. */
export function allValues(): CollectionValues[] {
    const rows = getDb()
        .prepare(
            `SELECT v.*, fo.path FROM collection_values v JOIN folders fo ON fo.id = v.folder_id
             ORDER BY fo.path, v.field_id, v.position, v.id`,
        )
        .all() as ValueRow[];
    const out: CollectionValues[] = [];
    for (const r of rows) {
        const last = out[out.length - 1];
        if (last && last.path === r.path && last.fieldId === r.field_id) last.values.push(r.value);
        else out.push({ path: r.path, fieldId: r.field_id, values: [r.value] });
    }
    return out;
}

/** Values as stored for a field's type: dates as partial ISO, links with a
 *  scheme, text trimmed; empty ones left out. An error names the first
 *  that can't be stored. */
export function cleanValues(field: DbCollectionField, values: string[]): Result<{ values: string[] }> {
    const out: string[] = [];
    for (const raw of values) {
        const s = String(raw).trim();
        if (!s) continue;
        if (s.length > MAX_VALUE) return { ok: false, error: "That value is too long" };
        if (field.type === "date") {
            const d = parseDate(s);
            if ("error" in d) return { ok: false, error: d.error };
            out.push(d.value);
        } else if (field.type === "link") {
            const link = normalizeLink(s);
            if (!link) return { ok: false, error: `"${s.length > 30 ? s.slice(0, 30) + "…" : s}" isn't a link` };
            out.push(link);
        } else {
            out.push(s);
        }
    }
    if (!field.multi && out.length > 1) return { ok: false, error: `${field.name} holds one value` };
    if (out.length > MAX_VALUES) return { ok: false, error: "Too many values" };
    return { ok: true, values: out };
}

/** A collection's values for a field, replaced by these (in this order;
 *  none clears it). Only collections (top-level folders) have fields. */
export function setCollectionValues(path: string, fieldId: number, values: string[]): Result<{ values: string[] }> {
    if (!path || path.includes("/")) return { ok: false, error: "Only collections have fields" };
    const field = fieldById(fieldId);
    if (!field) return { ok: false, error: "That field is gone" };
    const clean = cleanValues(field, values);
    if (!clean.ok) return clean;
    const db = getDb();
    const folder = upsertFolder(path, basename(path));
    const before = (
        db
            .prepare(`SELECT value FROM collection_values WHERE folder_id = ? AND field_id = ? ORDER BY position, id`)
            .all(folder.id, fieldId) as { value: string }[]
    ).map((r) => r.value);
    if (before.length === clean.values.length && before.every((v, i) => v === clean.values[i])) return clean;
    db.prepare(`DELETE FROM collection_values WHERE folder_id = ? AND field_id = ?`).run(folder.id, fieldId);
    const add = db.prepare(`INSERT INTO collection_values (folder_id, field_id, position, value) VALUES (?, ?, ?, ?)`);
    clean.values.forEach((v, i) => add.run(folder.id, fieldId, i, v));
    return clean;
}

// ── Sites ───────────────────────────────────────────────────────────────────

export function listSites(): DbLinkSite[] {
    return getDb().prepare(`SELECT * FROM link_sites ORDER BY position, id`).all() as DbLinkSite[];
}

export interface SiteInput {
    name: string;
    pattern: string;
    display: string;
    icon: string | null;
}

function cleanSite(input: SiteInput): Result<{ site: SiteInput }> {
    const name = String(input.name ?? "").trim();
    const pattern = String(input.pattern ?? "").trim();
    const display = String(input.display ?? "").trim();
    const icon = input.icon ? String(input.icon).trim() : null;
    if (!name) return { ok: false, error: "A site needs a name" };
    if (name.length > MAX_NAME) return { ok: false, error: "That name is too long" };
    const bad = patternError(pattern);
    if (bad) return { ok: false, error: bad };
    if (display.length > 200) return { ok: false, error: "That display is too long" };
    if (icon && (icon.length > MAX_ICON || !/^<svg[\s>]/i.test(icon))) return { ok: false, error: "The icon isn't an SVG" };
    return { ok: true, site: { name, pattern, display: display || name, icon: icon || null } };
}

export function createSite(input: SiteInput): Result<{ site: DbLinkSite }> {
    const clean = cleanSite(input);
    if (!clean.ok) return clean;
    const db = getDb();
    const { next } = db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS next FROM link_sites`).get() as {
        next: number;
    };
    const s = clean.site;
    const info = db
        .prepare(`INSERT INTO link_sites (name, pattern, display, icon, position) VALUES (?, ?, ?, ?, ?)`)
        .run(s.name, s.pattern, s.display, s.icon, next);
    return { ok: true, site: db.prepare(`SELECT * FROM link_sites WHERE id = ?`).get(info.lastInsertRowid) as DbLinkSite };
}

export function updateSite(id: number, input: SiteInput): Result {
    const clean = cleanSite(input);
    if (!clean.ok) return clean;
    const s = clean.site;
    const info = getDb()
        .prepare(`UPDATE link_sites SET name = ?, pattern = ?, display = ?, icon = ? WHERE id = ?`)
        .run(s.name, s.pattern, s.display, s.icon, id);
    return info.changes ? { ok: true } : { ok: false, error: "That site is gone" };
}

export function deleteSite(id: number): void {
    getDb().prepare(`DELETE FROM link_sites WHERE id = ?`).run(id);
}

export function reorderSites(ids: number[]): void {
    const db = getDb();
    const rest = listSites()
        .map((s) => s.id)
        .filter((id) => !ids.includes(id));
    const set = db.prepare(`UPDATE link_sites SET position = ? WHERE id = ?`);
    [...ids, ...rest].forEach((id, i) => set.run(i, id));
}

// ── The top bar's field pieces ──────────────────────────────────────────────

/** The collections (folder ids) a field piece matches: any of a
 *  collection's values for the field will do. */
export function fieldFolderIds(node: FieldNode): number[] {
    const db = getDb();
    const rows = db.prepare(`SELECT folder_id, value FROM collection_values WHERE field_id = ?`).all(node.field) as {
        folder_id: number;
        value: string;
    }[];
    let test: (value: string) => boolean;
    if (node.by === "word") {
        const word = (node.text ?? "").toLowerCase();
        test = (v) => wordsOf(v).includes(word);
    } else if (node.by === "value") {
        test = (v) => v === node.text;
    } else if (node.by === "site") {
        const sites = listSites();
        test = (v) => siteFor(v, sites)?.site.id === node.site;
    } else {
        test = (v) => dateInRange(v, node.min ?? null, node.max ?? null);
    }
    const out = new Set<number>();
    for (const r of rows) if (!out.has(r.folder_id) && test(r.value)) out.add(r.folder_id);
    return [...out];
}

setFieldLookup(fieldFolderIds);
