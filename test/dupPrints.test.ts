import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, describe, expect, it } from "vitest";
import { VIDEO_SIDE, alikePairs, printsOf, sameFile, type Prints } from "../src/main/dupMath";
import { openDupStore } from "../src/main/dupPrints";

// The duplicate check: which videos and photos are copies, and what it keeps.

/** A made-up clip: a fixed room, and a person (a shirt-colored block) moving
 *  through it. `path`: where they are at a frame. `shift`: added to every
 *  color (a re-encode). */
function clip(frames: number, shirt: number[], path: (t: number) => number, from = 0, shift = 0): Prints {
    const S = VIDEO_SIDE;
    const data = new Uint8Array(frames * S * S * 3);
    for (let f = 0; f < frames; f++)
        for (let y = 0; y < S; y++)
            for (let x = 0; x < S; x++) {
                const left = Math.round(path(f + from));
                const person = x >= left && x < left + 4 && y >= 4 && y < 12;
                for (let c = 0; c < 3; c++)
                    data[(f * S * S + y * S + x) * 3 + c] = (person ? shirt[c] : 90 + ((x * 5 + y * 3 + c * 11) % 40)) + shift;
            }
    return printsOf(data, S);
}
const BLUE = [30, 60, 170];
const RED = [170, 40, 40];
const walk = (t: number) => 6 + 5 * Math.sin(t * 0.45);
const otherWalk = (t: number) => 6 + 5 * Math.sin(t * 0.31 + 2);

describe("copies", () => {
    const original = clip(80, BLUE, walk);
    it("a re-encode, and copies trimmed at either end or both", () => {
        expect(sameFile(original, clip(80, BLUE, walk, 0, 4))).toBe(true);
        expect(sameFile(original, clip(30, BLUE, walk, 25, 4))).toBe(true);
        expect(sameFile(clip(65, BLUE, walk), clip(65, BLUE, walk, 15))).toBe(true);
    });
    it("same room and person, other clothes: not a copy", () => {
        expect(sameFile(original, clip(80, RED, walk))).toBe(false);
    });
    it("same room, person and clothes, other movement: not a copy", () => {
        expect(sameFile(original, clip(80, BLUE, otherWalk))).toBe(false);
    });
    it("one moment of a video isn't a copy of it; a short clip and its re-encode are", () => {
        expect(sameFile(original, clip(1, BLUE, walk, 20))).toBe(false);
        expect(sameFile(clip(5, BLUE, walk), clip(6, BLUE, walk, 0, 4))).toBe(true);
    });
    it("a file that couldn't be read matches nothing", () => {
        const none = printsOf(new Uint8Array(0), VIDEO_SIDE);
        expect(sameFile(none, none)).toBe(false);
    });
});

it("alikePairs compares every pair, however many are alike", () => {
    const n = 450;
    const vecs = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) vecs[i * 6 + (i === 7 ? 5 : 0)] = 1;
    const pairs = alikePairs(vecs, 6, 0.9);
    expect(pairs.length).toBe(((n - 1) * (n - 2)) / 2);
    expect(pairs.some(([a, b]) => a === 7 || b === 7)).toBe(false);
});

describe("what's kept between checks", () => {
    let dir = "";
    afterEach(() => rmSync(dir, { recursive: true, force: true }));
    it("prints and looks stay until a file changes or goes", () => {
        dir = mkdtempSync(join(tmpdir(), "sift-dup-"));
        const file = join(dir, "duplicates.db");
        const data = new Uint8Array(2 * 2 * 3).fill(7);
        const keys = new Map([1, 2, 3, 4].map((id) => [id, `k${id}`]));
        let s = openDupStore(file, keys);
        for (const id of [1, 2, 3]) s.put(id, `k${id}`, 2, data, true);
        s.put(4, "k4", 2, data, false);
        s.setLooked(1, 2, true);
        s.setLooked(1, 3, false);
        s.setLooked(2, 3, false);
        s.close();

        s = openDupStore(file, keys);
        expect(s.get(1)?.count).toBe(1);
        expect(Array.from(s.get(1)!.data)).toEqual(Array.from(data));
        expect(s.get(4)).toBe(null);
        expect([s.looked(1, 2), s.looked(1, 3)]).toEqual([true, false]);
        s.close();

        // 3 was cropped: its prints and pairs go, the others' stay.
        s = openDupStore(file, new Map(keys).set(3, "k3 cropped"));
        expect(s.get(3)).toBe(null);
        expect([s.looked(1, 2), s.looked(1, 3), s.looked(2, 3)]).toEqual([true, null, null]);
        s.close();

        // 2 left the library.
        s = openDupStore(file, new Map([[1, "k1"]]));
        expect(s.get(2)).toBe(null);
        expect(s.looked(1, 2)).toBe(null);
        s.close();
    });
});
