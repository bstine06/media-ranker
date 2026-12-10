import type { FilterNode } from "@renderer/shared/types/types";
import { searchTags } from "./tagSearch";

// The top bar's rules, kept apart so they can be tested: the filter as a
// row of pieces (its top-level AND items), and what the words in the box
// suggest.

/** The filter as rows: each row's pieces AND together, and the rows OR
 *  together. null: a shape rows can't show (groups inside groups, WITHOUT
 *  on a group), which the bar never makes. No filter is one empty row. */
export function filterRows(filter: FilterNode | null): FilterNode[][] | null {
    if (!filter) return [[]];
    const rowOf = (n: FilterNode): FilterNode[] | null => {
        if (n.kind !== "group") return [n];
        if (n.op !== "and" || n.without) return null;
        return n.items.every((i) => i.kind !== "group") ? n.items : null;
    };
    if (filter.kind === "group" && filter.op === "or" && !filter.without) {
        const rows = filter.items.map(rowOf);
        return rows.every((r) => r !== null) ? (rows as FilterNode[][]) : null;
    }
    const row = rowOf(filter);
    return row ? [row] : null;
}

/** A filter from rows (empty rows dropped; null: nothing left). */
export function fromRows(rows: FilterNode[][]): FilterNode | null {
    const kept = rows.filter((r) => r.length > 0);
    const and = (r: FilterNode[]): FilterNode => (r.length === 1 ? r[0] : { kind: "group", op: "and", items: r });
    if (kept.length === 0) return null;
    if (kept.length === 1) return and(kept[0]);
    return { kind: "group", op: "or", items: kept.map(and) };
}

/** Whether two pieces are about the same thing (one tag, one measurer,
 *  one count's tags, one field's date range or word), so a row holds it
 *  once. */
export function samePiece(a: FilterNode, b: FilterNode): boolean {
    if (a.kind === "tag" && b.kind === "tag") return a.id === b.id;
    if (a.kind === "measure" && b.kind === "measure") return a.measurer === b.measurer;
    if (a.kind === "count" && b.kind === "count") return a.from === b.from;
    // A date range: one per field. Words, sites and values: each once.
    if (a.kind === "field" && b.kind === "field") {
        if (a.field !== b.field || a.by !== b.by) return false;
        if (a.by === "date") return true;
        return a.by === "site" ? a.site === b.site : a.text === b.text;
    }
    return false;
}

/** A row with a piece put in: in place of one about the same thing (or
 *  of the one at `at`), else at the end. */
export function withPiece(row: FilterNode[], piece: FilterNode, at: number | null = null): FilterNode[] {
    const i = at ?? row.findIndex((n) => samePiece(n, piece));
    if (i < 0 || i >= row.length) return [...row.filter((n) => !samePiece(n, piece)), piece];
    return row.map((n, k) => (k === i ? piece : n)).filter((n, k) => k === i || !samePiece(n, piece));
}

/** Rows with row `i` set (`i` = rows.length: a new row at the end). */
export function setRow(rows: FilterNode[][], i: number, row: FilterNode[]): FilterNode[][] {
    return i >= rows.length ? [...rows, row] : rows.map((r, k) => (k === i ? row : r));
}

/** Which state a tag gets from the keys held on the second Space: plain =
 *  has; ⇧ = without it (marked no or unanswered); ⌥ = marked no; ⇧⌥ =
 *  unanswered. */
export function tagPiece(id: number, keys: { shift: boolean; alt: boolean }): FilterNode {
    if (keys.shift && keys.alt) return { kind: "tag", id, state: "unanswered" };
    if (keys.alt) return { kind: "tag", id, state: "no" };
    if (keys.shift) return { kind: "tag", id, without: true };
    return { kind: "tag", id };
}

export interface Candidate<K extends string = string> {
    kind: K;
    key: string;
    name: string;
}

export interface Suggestion<K extends string = string> extends Candidate<K> {
    /** How many of the box's last words it matched (they leave on a pick). */
    words: number;
}

/** What the box's last words suggest: for the longest run of last words
 *  that matches names (the app's forgiving search: typos, word starts),
 *  those, best first, then shorter runs. Each name once, at its longest
 *  match. */
export function suggest<K extends string>(
    text: string,
    candidates: Candidate<K>[],
    limit = 8,
    weight?: (c: Candidate<K>) => number,
): Suggestion<K>[] {
    const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out: Suggestion<K>[] = [];
    const seen = new Set<string>();
    for (let n = Math.min(words.length, 4); n >= 1 && out.length < limit; n--) {
        const tail = words.slice(-n).join(" ");
        const hits = searchTags(
            tail,
            candidates.filter((c) => !seen.has(c.kind + c.key)),
            limit,
            weight,
        );
        for (const c of hits) {
            if (out.length >= limit) break;
            seen.add(c.kind + c.key);
            out.push({ ...c, words: n });
        }
    }
    return out;
}

/** The box after a pick: its last `n` words gone. */
export function dropLastWords(text: string, n: number): string {
    const words = text.trim().split(/\s+/).filter(Boolean);
    return words.slice(0, Math.max(0, words.length - n)).join(" ");
}

/** A list summarized: the first name, then "+N more". */
export function summarize(names: string[]): string {
    if (names.length <= 2) return names.join(", ");
    return `${names[0]} +${names.length - 1} more`;
}
