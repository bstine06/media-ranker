import type { FilterNode } from "@renderer/shared/types/types";

// The top bar's rules, kept apart so they can be tested: the filter as a
// row of pieces (its top-level AND items), and what the words in the box
// suggest.

/** The filter's pieces: the items it ANDs together. null: it isn't an AND
 *  of items (an OR, a WITHOUT group), so it shows as one Advanced piece. */
export function filterPieces(filter: FilterNode | null): FilterNode[] | null {
    if (!filter) return [];
    if (filter.kind === "group") return filter.op === "and" && !filter.without ? filter.items : null;
    return [filter];
}

/** A filter from pieces (null: none). */
export function fromPieces(items: FilterNode[]): FilterNode | null {
    if (items.length === 0) return null;
    if (items.length === 1 && items[0].kind !== "group") return items[0];
    return { kind: "group", op: "and", items };
}

/** The filter with one more piece. A tag already there (in any state) or
 *  a measurer already there is replaced, not added twice. A filter that
 *  isn't an AND of items joins as one item. */
export function addPiece(filter: FilterNode | null, piece: FilterNode): FilterNode | null {
    const items = filterPieces(filter) ?? (filter ? [filter] : []);
    const same = (n: FilterNode) =>
        (piece.kind === "tag" && n.kind === "tag" && n.id === piece.id) ||
        (piece.kind === "measure" && n.kind === "measure" && n.measurer === piece.measurer);
    return fromPieces([...items.filter((n) => !same(n)), piece]);
}

/** The filter without the piece at `index` (of filterPieces). */
export function removePiece(filter: FilterNode | null, index: number): FilterNode | null {
    const items = filterPieces(filter);
    if (!items) return null;
    return fromPieces(items.filter((_, i) => i !== index));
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
 *  that something's name holds, those names (starting with it first), then
 *  shorter runs. Each name once, at its longest match. */
export function suggest<K extends string>(text: string, candidates: Candidate<K>[], limit = 8): Suggestion<K>[] {
    const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const out: Suggestion<K>[] = [];
    const seen = new Set<string>();
    for (let n = Math.min(words.length, 4); n >= 1 && out.length < limit; n--) {
        const tail = words.slice(-n).join(" ");
        const hits = candidates
            .filter((c) => !seen.has(c.kind + c.key) && c.name.toLowerCase().includes(tail))
            .sort((a, b) => {
                const as = a.name.toLowerCase().startsWith(tail) ? 0 : 1;
                const bs = b.name.toLowerCase().startsWith(tail) ? 0 : 1;
                return as - bs || a.name.length - b.name.length || a.name.localeCompare(b.name);
            });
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
