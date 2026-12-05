import { describe, expect, it } from "vitest";
import { steadied } from "@renderer/media/steady";

// A spot's player settings stay the same object while only functions'
// identities change, so the media layer doesn't redraw every player.

const standIns = new Map<string, () => void>();
const standIn = (k: string) => {
    if (!standIns.has(k)) standIns.set(k, () => {});
    return standIns.get(k)!;
};

describe("steadied", () => {
    it("new functions, same data: the same object", () => {
        const a = steadied<{ muted: boolean; onClick: () => number }>(null, { muted: true, onClick: () => 1 }, standIn);
        const b = steadied(a, { muted: true, onClick: () => 2 }, standIn);
        expect(b).toBe(a);
        expect(a.onClick).toBe(standIn("onClick"));
    });
    it("a value changes: a new object", () => {
        const a = steadied(null, { focused: false, onClick: () => 1 }, standIn);
        const b = steadied(a, { focused: true, onClick: () => 1 }, standIn);
        expect(b).not.toBe(a);
        expect(b.focused).toBe(true);
    });
    it("a function coming or going: a new object", () => {
        const a = steadied<{ onClick?: () => void }>(null, {}, standIn);
        const b = steadied(a, { onClick: () => {} }, standIn);
        expect(b).not.toBe(a);
        expect(steadied(b, {}, standIn)).not.toBe(b);
    });
    it("the same ref object: unchanged", () => {
        const ref = { current: null };
        const a = steadied(null, { controlsRef: ref }, standIn);
        expect(steadied(a, { controlsRef: ref }, standIn)).toBe(a);
        expect(steadied(a, { controlsRef: { current: null } }, standIn)).not.toBe(a);
    });
});
