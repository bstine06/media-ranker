// main/tagFilter.ts
// The tag part of a file filter (Browse, Compare, Sweep), as SQL.
//
// A filter is a tree, mirrored in the renderer's shared types:
//   group  items joined by AND or OR (one word per group; mixing needs a
//          nested group)
//   tag    files that have the tag; with `state`, files marked no for it
//          (a no of their own, from their folder or through links, and
//          not tagged), or unanswered (neither tagged nor marked no)
//   count  files with < / = / > N tags, from all categories, one category
//          or uncategorized tags
//   measure  files whose measurement (a measurer's number, measurers.ts) is
//          between min and max (null: open-ended); unmeasured files and
//          measurers switched off or gone match nothing
//   files  exactly these files (a text search's matches; `label` is the
//          words, for showing)
//   field  files in collections with a field value: by a word of a text
//          value, a link's site, one exact value, or a date range (FieldBy);
//          a field with several values matches if any value does
// Any node can be WITHOUT, which inverts it. Tags are a file's effective
// tags: its own, its folder's and implied ones (file_effective_tags).
// Empty groups are ignored; an empty tree is no filter.

export type CountFrom = "all" | "uncategorized" | number;

/** A tag item's state: tagged (the default), marked no, or neither. */
export type TagState = "no" | "unanswered";

export type FilterNode =
    | { kind: "group"; op: "and" | "or"; items: FilterNode[]; without?: boolean }
    | { kind: "tag"; id: number; state?: TagState; without?: boolean }
    | { kind: "count"; op: "<" | "=" | ">"; n: number; from: CountFrom; without?: boolean }
    | { kind: "measure"; measurer: string; min: number | null; max: number | null; without?: boolean }
    | { kind: "files"; ids: number[]; label: string; without?: boolean }
    | FieldNode;

/** How a field piece matches a value: one of its words (`text`, lower
 *  case), a link matched by a site (`site`), exactly `text`, or a date in
 *  min–max (partial dates, either open). */
export type FieldBy = "word" | "site" | "value" | "date";
export type FieldNode = {
    kind: "field";
    field: number;
    by: FieldBy;
    text?: string;
    site?: number;
    min?: string | null;
    max?: string | null;
    without?: boolean;
};

type Sql = { sql: string; params: unknown[] };

/** A measurer the filter can use: on, and which media types it measures. */
export interface MeasurerRef {
    on: boolean;
    types: string[];
}
// Set by measurers.ts (kept out of here: this file stays plain SQL).
let lookupMeasurer: (id: string) => MeasurerRef | null = () => null;
export function setMeasurerLookup(fn: (id: string) => MeasurerRef | null): void {
    lookupMeasurer = fn;
}
export const measurerRef = (id: string): MeasurerRef | null => lookupMeasurer(id);
// The collections a field piece matches (folder ids), set by
// db/collectionFields.ts.
let lookupFieldFolders: (node: FieldNode) => number[] = () => [];
export function setFieldLookup(fn: (node: FieldNode) => number[]): void {
    lookupFieldFolders = fn;
}
const PARTIAL_DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

const MAX_DEPTH = 20;
const MAX_NODES = 500;
/** A files item's most ids (a library's worth). */
const MAX_IDS = 1_000_000;

/**
 * A filter tree from the renderer, checked: right shape, integer ids and
 * counts, bounded size. Unknown keys are dropped. Throws when malformed;
 * null/undefined is no filter.
 */
export function validateFilter(value: unknown): FilterNode | null {
    if (value == null) return null;
    let nodes = 0;
    const walk = (v: unknown, depth: number): FilterNode => {
        if (++nodes > MAX_NODES) throw new Error("Filter is too large");
        if (depth > MAX_DEPTH) throw new Error("Filter is nested too deeply");
        if (typeof v !== "object" || v === null) throw new Error("Bad filter node");
        const o = v as Record<string, unknown>;
        const without = o.without === true ? { without: true } : {};
        if (o.kind === "group") {
            if (o.op !== "and" && o.op !== "or") throw new Error("Bad group op");
            if (!Array.isArray(o.items)) throw new Error("Bad group items");
            return {
                kind: "group",
                op: o.op,
                items: o.items.map((i) => walk(i, depth + 1)),
                ...without,
            };
        }
        if (o.kind === "tag") {
            if (!Number.isInteger(o.id)) throw new Error("Bad tag id");
            if (o.state != null && o.state !== "no" && o.state !== "unanswered") throw new Error("Bad tag state");
            const state = o.state ? { state: o.state as TagState } : {};
            return { kind: "tag", id: o.id as number, ...state, ...without };
        }
        if (o.kind === "count") {
            if (o.op !== "<" && o.op !== "=" && o.op !== ">") throw new Error("Bad count op");
            if (!Number.isInteger(o.n) || (o.n as number) < 0) throw new Error("Bad count");
            const from = o.from;
            if (from !== "all" && from !== "uncategorized" && !Number.isInteger(from)) {
                throw new Error("Bad count category");
            }
            return { kind: "count", op: o.op, n: o.n as number, from: from as CountFrom, ...without };
        }
        if (o.kind === "measure") {
            if (typeof o.measurer !== "string" || o.measurer.length === 0 || o.measurer.length > 200) {
                throw new Error("Bad measurer");
            }
            const bound = (b: unknown): number | null => {
                if (b == null) return null;
                if (typeof b !== "number" || !Number.isFinite(b)) throw new Error("Bad measurement bound");
                return b;
            };
            return { kind: "measure", measurer: o.measurer, min: bound(o.min), max: bound(o.max), ...without };
        }
        if (o.kind === "files") {
            if (!Array.isArray(o.ids) || o.ids.length > MAX_IDS || !o.ids.every((i) => Number.isInteger(i))) {
                throw new Error("Bad file ids");
            }
            if (typeof o.label !== "string") throw new Error("Bad files label");
            return { kind: "files", ids: o.ids as number[], label: o.label.slice(0, 300), ...without };
        }
        if (o.kind === "field") {
            if (!Number.isInteger(o.field)) throw new Error("Bad field id");
            const date = (b: unknown): string | null => {
                if (b == null) return null;
                if (typeof b !== "string" || !PARTIAL_DATE.test(b)) throw new Error("Bad date bound");
                return b;
            };
            const text = (t: unknown): string => {
                if (typeof t !== "string" || t.length === 0 || t.length > 2000) throw new Error("Bad field text");
                return t;
            };
            const base = { kind: "field" as const, field: o.field as number };
            if (o.by === "word") return { ...base, by: "word", text: text(o.text).toLowerCase(), ...without };
            if (o.by === "value") return { ...base, by: "value", text: text(o.text), ...without };
            if (o.by === "site") {
                if (!Number.isInteger(o.site)) throw new Error("Bad site id");
                return { ...base, by: "site", site: o.site as number, ...without };
            }
            if (o.by === "date") return { ...base, by: "date", min: date(o.min), max: date(o.max), ...without };
            throw new Error("Bad field match");
        }
        throw new Error("Bad filter node");
    };
    return walk(value, 0);
}

/** Files whose tag count (in scope) passes `having`, e.g. ">= 3". */
function countedFiles(from: CountFrom, having: string, n: number): Sql {
    const scope =
        from === "all" ? "" : from === "uncategorized" ? "WHERE t.category_id IS NULL" : "WHERE t.category_id = ?";
    return {
        sql: `SELECT eft.file_id FROM file_effective_tags eft
              JOIN tags t ON t.id = eft.tag_id
              ${scope}
              GROUP BY eft.file_id
              HAVING COUNT(DISTINCT eft.tag_id) ${having} ?`,
        params: [...(typeof from === "number" ? [from] : []), n],
    };
}

// Files with no tags in scope have no rows to count, so "< n" and "= 0"
// are built as NOT IN the opposite set: that way they include them.
function countSql(node: Extract<FilterNode, { kind: "count" }>, fileCol: string): Sql {
    const { op, n, from } = node;
    let inSet: Sql;
    let negate: boolean;
    if (op === ">") {
        inSet = countedFiles(from, ">", n);
        negate = false;
    } else if (op === "<") {
        if (n <= 0) return { sql: "0", params: [] };
        inSet = countedFiles(from, ">=", n);
        negate = true;
    } else if (n === 0) {
        inSet = countedFiles(from, ">=", 1);
        negate = true;
    } else {
        inSet = countedFiles(from, "=", n);
        negate = false;
    }
    return { sql: `${fileCol} ${negate ? "NOT IN" : "IN"} (${inSet.sql})`, params: inSet.params };
}

function measureSql(node: Extract<FilterNode, { kind: "measure" }>, fileCol: string): Sql {
    if (!lookupMeasurer(node.measurer)?.on) return { sql: "0", params: [] };
    const conds = ["m.measurer = ?", "m.value IS NOT NULL"];
    const params: unknown[] = [node.measurer];
    if (node.min != null) {
        conds.push("m.value >= ?");
        params.push(node.min);
    }
    if (node.max != null) {
        conds.push("m.value <= ?");
        params.push(node.max);
    }
    return {
        sql: `${fileCol} IN (SELECT mf.id FROM files mf JOIN measurements m ON m.content_hash = mf.content_hash
              WHERE ${conds.join(" AND ")})`,
        params,
    };
}

/** Files tagged, marked no, or neither for a tag. A no: the file's own
 *  (taken off, or a pass), its folder's, or one through links; a tag the
 *  file has wins over any no (as coverage counts them). */
function tagSql(node: Extract<FilterNode, { kind: "tag" }>, fileCol: string): Sql {
    const has = `${fileCol} IN (SELECT file_id FROM file_effective_tags WHERE tag_id = ?)`;
    if (!node.state) return { sql: has, params: [node.id] };
    const no = `${fileCol} IN (
        SELECT file_id FROM tag_checks WHERE tag_id = ? AND (rejected = 1 OR passed = 1)
        UNION SELECT file_id FROM file_derived_noes WHERE tag_id = ?)`;
    return node.state === "no"
        ? { sql: `(NOT ${has} AND ${no})`, params: [node.id, node.id, node.id] }
        : { sql: `(NOT ${has} AND NOT ${no})`, params: [node.id, node.id, node.id] };
}

/** The measurers a filter uses. */
export function filterMeasurers(filter: FilterNode | null): Set<string> {
    const out = new Set<string>();
    const walk = (n: FilterNode) => {
        if (n.kind === "measure") out.add(n.measurer);
        else if (n.kind === "group") n.items.forEach(walk);
    };
    if (filter) walk(filter);
    return out;
}

function nodeSql(node: FilterNode, fileCol: string): Sql | null {
    let out: Sql | null;
    if (node.kind === "tag") {
        out = tagSql(node, fileCol);
    } else if (node.kind === "files") {
        out = { sql: `${fileCol} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(node.ids)] };
    } else if (node.kind === "count") {
        out = countSql(node, fileCol);
    } else if (node.kind === "measure") {
        out = measureSql(node, fileCol);
    } else if (node.kind === "field") {
        out = {
            sql: `${fileCol} IN (SELECT ff.id FROM files ff WHERE ff.folder_id IN (SELECT value FROM json_each(?)))`,
            params: [JSON.stringify(lookupFieldFolders(node))],
        };
    } else {
        const parts = node.items
            .map((i) => nodeSql(i, fileCol))
            .filter((p): p is Sql => p !== null);
        out =
            parts.length === 0
                ? null
                : {
                      sql: `(${parts.map((p) => p.sql).join(node.op === "and" ? " AND " : " OR ")})`,
                      params: parts.flatMap((p) => p.params),
                  };
    }
    if (out && node.without) out = { sql: `NOT (${out.sql})`, params: out.params };
    return out;
}

/**
 * A WHERE fragment matching files that pass the filter, or null when there's
 * no filter (null, or only empty groups). `fileCol` is the file id column
 * of the outer query.
 */
export function filterSql(filter: FilterNode | null | undefined, fileCol = "f.id"): Sql | null {
    return filter ? nodeSql(filter, fileCol) : null;
}

/** The filter with tag `from` replaced by `to` (a tag merge). */
export function replaceTagInFilter(filter: FilterNode, from: number, to: number): FilterNode {
    if (filter.kind === "tag") return filter.id === from ? { ...filter, id: to } : filter;
    if (filter.kind !== "group") return filter;
    return { ...filter, items: filter.items.map((i) => replaceTagInFilter(i, from, to)) };
}
