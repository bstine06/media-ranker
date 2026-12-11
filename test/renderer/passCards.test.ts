import { describe, expect, it } from "vitest";
import {
    cardAt,
    groupTail,
    lockedEnd,
    normalizeCards,
    pullOut,
    snapToSpot,
    stepAfter,
    stepBefore,
    unpack,
    type MultiCard,
} from "@renderer/lib/passCards";
import { noCutoff } from "../../src/main/modelCutoff";

// Multi cards: six likely noes to a card, one step; pull-outs come right
// after the card; Space unpacks; grouping deals cards evenly and never
// near the current spot.

const list = (...ids: number[]) => ids.map((id) => ({ id }));
const ids = (fs: { id: number }[]) => fs.map((f) => f.id);

describe("spots", () => {
    const files = list(1, 2, 3, 4, 5, 6, 7, 8, 9);
    const cards: MultiCard[] = [{ id: 1, slots: [3, 4, 5, 6, 7, 8] }];
    it("a card is one step, forward and back", () => {
        expect(stepAfter(files, cards, 1)).toBe(2);
        expect(cardAt(files, cards, 2)?.id).toBe(1);
        expect(stepAfter(files, cards, 2)).toBe(8);
        expect(stepBefore(files, cards, 8)).toBe(2);
        expect(stepBefore(files, cards, 2)).toBe(1);
        expect(snapToSpot(files, cards, 5)).toBe(2);
        expect(cardAt(files, cards, 3)).toBeUndefined();
    });
});

describe("pulling out", () => {
    it("the file comes right after the card; the newest pull is nearest", () => {
        const files = list(1, 2, 3, 4, 5, 6, 7, 8);
        let cards: MultiCard[] = [{ id: 1, slots: [2, 3, 4, 5, 6, 7] }];
        let r = pullOut(files, cards, 1, 3);
        expect(ids(r.files)).toEqual([1, 2, 4, 5, 6, 7, 3, 8]);
        expect(r.cards[0].slots).toEqual([2, null, 4, 5, 6, 7]);
        cards = r.cards;
        r = pullOut(r.files, cards, 1, 6);
        expect(ids(r.files)).toEqual([1, 2, 4, 5, 7, 6, 3, 8]);
        expect(r.cards[0].slots).toEqual([2, null, 4, 5, null, 7]);
        expect(stepAfter(r.files, r.cards, 1)).toBe(5);
    });
    it("the first file pulled: the card starts at the next one", () => {
        const files = list(1, 2, 3, 4, 5, 6, 7);
        const r = pullOut(files, [{ id: 1, slots: [2, 3, 4, 5, 6, 7] }], 1, 2);
        expect(ids(r.files)).toEqual([1, 3, 4, 5, 6, 7, 2]);
        expect(cardAt(r.files, r.cards, 1)?.id).toBe(1);
    });
    it("the last file pulled: the card goes", () => {
        const files = list(1, 2);
        const r = pullOut(files, [{ id: 1, slots: [1, null, null, null, null, null] }], 1, 1);
        expect(r.cards).toEqual([]);
        expect(ids(r.files)).toEqual([1, 2]);
    });
    it("unpacking leaves the files where they are", () => {
        const cards: MultiCard[] = [{ id: 1, slots: [1, 2, 3, 4, 5, 6] }, { id: 2, slots: [7, 8, 9, 10, 11, 12] }];
        expect(unpack(cards, 1).map((c) => c.id)).toEqual([2]);
    });
});

describe("keeping cards right", () => {
    it("a gone file empties its spot; files out of order dissolve the card", () => {
        const cards: MultiCard[] = [{ id: 1, slots: [2, 3, 4, 5, 6, 7] }];
        expect(normalizeCards(list(1, 2, 4, 5, 6, 7), cards)![0].slots).toEqual([2, null, 4, 5, 6, 7]);
        expect(normalizeCards(list(1, 2, 3, 9, 4, 5, 6, 7), cards)).toEqual([]);
        const same = normalizeCards(list(1, 2, 3, 4, 5, 6, 7), cards);
        expect(same).toBe(cards);
    });
});

describe("grouping", () => {
    let n = 0;
    const nextId = () => ++n;
    it("six to a card, spread evenly, leftovers single", () => {
        const tail = Array.from({ length: 30 }, (_, i) => i + 1);
        const noes = [30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17];
        const { order, cards } = groupTail(tail, noes, nextId);
        expect(cards.length).toBe(2);
        expect(cards[0].slots).toEqual([30, 29, 28, 27, 26, 25]);
        expect(cards[1].slots).toEqual([24, 23, 22, 21, 20, 19]);
        expect([...order].sort((a, b) => a - b)).toEqual(tail);
        // The leftover noes (18, 17) stay single, in their own order.
        const firstCard = order.indexOf(30);
        const secondCard = order.indexOf(24);
        expect(firstCard).toBeGreaterThan(0);
        expect(secondCard).toBeGreaterThan(firstCard + 6);
        expect(secondCard).toBeLessThan(order.length - 6);
    });
    it("fewer than six: nothing changes", () => {
        expect(groupTail([1, 2, 3], [1, 2], nextId)).toEqual({ order: [1, 2, 3], cards: [] });
    });
    it("the locked spots: counted in steps from the current one", () => {
        const files = list(...Array.from({ length: 40 }, (_, i) => i + 1));
        expect(lockedEnd(files, undefined, 3, 21)).toBe(24);
        expect(lockedEnd(files, undefined, -1, 21)).toBe(21);
        const cards: MultiCard[] = [{ id: 1, slots: [5, 6, 7, 8, 9, 10] }];
        expect(lockedEnd(files, cards, 0, 21)).toBe(26);
    });
});

describe("how sure", () => {
    it("the cutoff sits below the noes, clear of tested yeses", () => {
        const noes = Array.from({ length: 40 }, (_, i) => -4 + i * 0.1);
        const yes = Array.from({ length: 20 }, (_, i) => 1 + i * 0.1);
        const cut = noCutoff(yes, noes, 1 / 60);
        expect(cut).toBeGreaterThan(-4);
        expect(cut).toBeLessThan(1);
    });
    it("no separation: nowhere is sure", () => {
        const both = Array.from({ length: 20 }, (_, i) => i);
        expect(noCutoff(both, both, 1 / 60)).toBe(-Infinity);
    });
});
