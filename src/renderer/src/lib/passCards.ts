// Multi cards in a tag round: files the Model is sure are noes for the tag
// come six to a card (CARD_FILES, a 3 × 2 grid). Passing the card says no
// to every file still on it. A file pulled out (a click, or Shift with
// Q W E / A S D) leaves an empty spot on the card and comes up right after
// it, as a single card; Space unpacks the whole card into singles.
//
// A round keeps its files in one list, as without cards; a card is the
// files of its slots, next to each other in that list, in slot order. The
// list's spots are its single files and each card's first file; a card is
// one step. Anything that breaks that (a folder rule taking a file out,
// files coming back in another order) dissolves the card into singles
// (normalizeCards), so the list always reads right.
//
// Cards are made by the Model in batches (groupTail), never near the
// current spot: the next LOCK_AHEAD spots stay as they are.

export const CARD_FILES = 6;
/** Spots ahead of the current one that grouping never touches: more than
 *  the lane shows, with room to keep going meanwhile. */
export const LOCK_AHEAD = 6 + 15;
/** A regroup, every this many steps in a round. */
export const REGROUP_STEPS = 30;

export interface MultiCard {
    id: number;
    /** File ids in grid order (left to right, top row first); null: pulled
     *  out (an empty spot). */
    slots: (number | null)[];
}

type Ided = { id: number };

const remaining = (c: MultiCard): number[] => c.slots.filter((s): s is number => s != null);

/** The card a file is on, if any. */
export const cardOf = (cards: MultiCard[] | undefined, fileId: number): MultiCard | undefined =>
    cards?.find((c) => c.slots.includes(fileId));

/** Cards as the list has them now: slots of files gone from it emptied,
 *  cards with nothing left dropped, and any whose files aren't together
 *  in slot order dissolved. */
export function normalizeCards(files: Ided[], cards: MultiCard[] | undefined): MultiCard[] | undefined {
    if (!cards || cards.length === 0) return cards;
    const at = new Map(files.map((f, i) => [f.id, i]));
    const out: MultiCard[] = [];
    let changed = false;
    for (const c of cards) {
        const slots = c.slots.map((s) => (s != null && at.has(s) ? s : null));
        const left = slots.filter((s): s is number => s != null);
        const together = left.every((id, k) => k === 0 || at.get(id) === at.get(left[0])! + k);
        if (left.length === 0 || !together) {
            changed = true;
            continue;
        }
        if (slots.some((s, k) => s !== c.slots[k])) {
            changed = true;
            out.push({ ...c, slots });
        } else out.push(c);
    }
    return changed ? out : cards;
}

/** The card whose first file is at `pos`, if any. */
export function cardAt(files: Ided[], cards: MultiCard[] | undefined, pos: number): MultiCard | undefined {
    const f = files[pos];
    if (!f) return undefined;
    const c = cardOf(cards, f.id);
    return c && remaining(c)[0] === f.id ? c : undefined;
}

/** The spot after `pos` (a card is one step): may be files.length. */
export function stepAfter(files: Ided[], cards: MultiCard[] | undefined, pos: number): number {
    const c = cardAt(files, cards, pos);
    return pos + (c ? remaining(c).length : 1);
}

/** The spot before `pos` (inside a card: its start); -1 before the first. */
export function stepBefore(files: Ided[], cards: MultiCard[] | undefined, pos: number): number {
    return snapToSpot(files, cards, pos - 1);
}

/** `pos` itself if it's a spot, else the start of the card it's inside. */
export function snapToSpot(files: Ided[], cards: MultiCard[] | undefined, pos: number): number {
    const f = files[pos];
    if (!f) return pos;
    const c = cardOf(cards, f.id);
    if (!c) return pos;
    return pos - remaining(c).indexOf(f.id);
}

/** A file pulled off its card: its spot empties and it comes right after
 *  the card (before anything pulled from it earlier). The card goes once
 *  nothing's left on it. */
export function pullOut<F extends Ided>(
    files: F[],
    cards: MultiCard[],
    cardId: number,
    fileId: number,
): { files: F[]; cards: MultiCard[] } {
    const card = cards.find((c) => c.id === cardId);
    if (!card || !card.slots.includes(fileId)) return { files, cards };
    const left = remaining(card);
    const start = files.findIndex((f) => f.id === left[0]);
    const from = files.findIndex((f) => f.id === fileId);
    if (start < 0 || from < 0) return { files, cards };
    const moved = files[from];
    const rest = files.filter((_, i) => i !== from);
    const end = start + left.length - 1;
    const next = [...rest.slice(0, end), moved, ...rest.slice(end)];
    const slots = card.slots.map((s) => (s === fileId ? null : s));
    const nextCards = slots.some((s) => s != null)
        ? cards.map((c) => (c.id === cardId ? { ...c, slots } : c))
        : cards.filter((c) => c.id !== cardId);
    return { files: next, cards: nextCards };
}

/** Space: the card's files become single cards, where they are. */
export const unpack = (cards: MultiCard[], cardId: number): MultiCard[] => cards.filter((c) => c.id !== cardId);

/** The list index LOCK_AHEAD spots on from `pos` (-1: the start card),
 *  counting `pos`'s own spot: grouping starts there. */
export function lockedEnd(files: Ided[], cards: MultiCard[] | undefined, pos: number, ahead = LOCK_AHEAD): number {
    let at = Math.max(0, pos);
    for (let i = 0; i < ahead && at < files.length; i++) at = stepAfter(files, cards, at);
    return at;
}

/** The tail of a round's list (file ids, in order) with the Model's
 *  likely noes (surest first) dealt six to a card, the cards spread evenly
 *  among the files left single. Fewer than six left over stay single. */
export function groupTail(
    tail: number[],
    noes: number[],
    nextId: () => number,
): { order: number[]; cards: MultiCard[] } {
    const inTail = new Set(tail);
    const sure = noes.filter((id) => inTail.has(id));
    const n = Math.floor(sure.length / CARD_FILES);
    if (n === 0) return { order: tail, cards: [] };
    const carded = sure.slice(0, n * CARD_FILES);
    const onCards = new Set(carded);
    const singles = tail.filter((id) => !onCards.has(id));
    const total = singles.length + n;
    // Card k goes at about (k + ½) of the way through.
    const places = new Set(Array.from({ length: n }, (_, k) => Math.min(total - 1, Math.floor(((k + 0.5) * total) / n))));
    // (Two cards can't share a place: the rare clash goes one further.)
    while (places.size < n) {
        for (let p = 0; p < total && places.size < n; p++) places.add(p);
    }
    const order: number[] = [];
    const cards: MultiCard[] = [];
    let s = 0;
    let c = 0;
    for (let p = 0; p < total; p++) {
        if (places.has(p) && c < n) {
            const slots = carded.slice(c * CARD_FILES, (c + 1) * CARD_FILES);
            cards.push({ id: nextId(), slots });
            order.push(...slots);
            c++;
        } else if (s < singles.length) order.push(singles[s++]);
    }
    while (s < singles.length) order.push(singles[s++]);
    return { order, cards };
}
