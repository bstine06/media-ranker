import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import sharp from "sharp";
import { parseDuration, rankByColor, readColors, type FileColors } from "../src/main/colors";
import { SIDE, layoutGrid, palette, pixelsToLab } from "../src/main/colorMath";

// Color search: reading a file's colors and ranking files by them.

type RGB = [number, number, number];
const WHITE: RGB = [255, 255, 255];
const BLUE: RGB = [30, 60, 200];
const RED: RGB = [210, 30, 30];

/** One frame: `inner` in the middle half, `outer` around it. */
function framed(inner: RGB, outer: RGB): Uint8Array {
    const px = new Uint8Array(SIDE * SIDE * 3);
    for (let y = 0; y < SIDE; y++) {
        for (let x = 0; x < SIDE; x++) {
            const mid = x >= SIDE / 4 && x < (SIDE * 3) / 4 && y >= SIDE / 4 && y < (SIDE * 3) / 4;
            px.set(mid ? inner : outer, (y * SIDE + x) * 3);
        }
    }
    return px;
}

/** A file's colors from its frames (a picture: one). */
function colorsOf(frames: Uint8Array[], times?: number[]): FileColors {
    const labs = frames.map((f) => pixelsToLab(f));
    const all = new Float32Array(labs.reduce((n, l) => n + l.length, 0));
    let at = 0;
    for (const l of labs) {
        all.set(l, at);
        at += l.length;
    }
    return { palette: palette(all), grids: labs.map((l) => layoutGrid(l)), times: times ?? frames.map(() => 0) };
}

describe("ranking by color", () => {
    const target = { colors: colorsOf([framed(WHITE, BLUE)]), rotation: 0 };

    it("layout: same places first, the colors swapped round later, unread last", () => {
        const { order } = rankByColor(
            target,
            [
                { id: 1, colors: colorsOf([framed(BLUE, WHITE)]), rotation: 0 },
                { id: 2, colors: null, rotation: 0 },
                { id: 3, colors: colorsOf([framed(WHITE, BLUE)]), rotation: 0 },
                { id: 4, colors: colorsOf([framed(RED, RED)]), rotation: 0 },
            ],
            "layout",
        );
        expect(order[0]).toBe(3);
        expect(order[order.length - 1]).toBe(2);
    });

    it("palette: where the colors are doesn't matter, how much of each does", () => {
        const { order } = rankByColor(
            target,
            [
                { id: 1, colors: colorsOf([framed(RED, RED)]), rotation: 0 },
                // Middle half white, rest blue: a quarter white. Swapped:
                // three quarters white, so further.
                { id: 2, colors: colorsOf([framed(BLUE, WHITE)]), rotation: 0 },
                { id: 3, colors: colorsOf([framed(WHITE, BLUE)]), rotation: 0 },
            ],
            "palette",
        );
        expect(order).toEqual([3, 2, 1]);
    });

    it("a video matches by its best frame, and that frame is its moment", () => {
        const video = colorsOf([framed(RED, RED), framed(WHITE, BLUE), framed(BLUE, WHITE)], [0, 12.5, 30]);
        const { order, moments } = rankByColor(
            target,
            [
                { id: 1, colors: colorsOf([framed(BLUE, WHITE)]), rotation: 0 },
                { id: 2, colors: video, rotation: 0 },
            ],
            "layout",
        );
        expect(order[0]).toBe(2);
        expect(moments[2]).toBe(12.5);
        // A picture has no moment.
        expect(moments[1]).toBeUndefined();
    });

    it("a file's rotation setting turns its layout", () => {
        // Left half white, right half blue; and one that matches it turned.
        const left = new Uint8Array(SIDE * SIDE * 3);
        const top = new Uint8Array(SIDE * SIDE * 3);
        for (let y = 0; y < SIDE; y++) {
            for (let x = 0; x < SIDE; x++) {
                left.set(x < SIDE / 2 ? WHITE : BLUE, (y * SIDE + x) * 3);
                // Bottom half white: turned three quarter turns left (one
                // right), the white comes round to the left, like `left`.
                top.set(y >= SIDE / 2 ? WHITE : BLUE, (y * SIDE + x) * 3);
            }
        }
        const t = { colors: colorsOf([left]), rotation: 0 };
        const unturned = rankByColor(t, [{ id: 1, colors: colorsOf([top]), rotation: 0 }], "layout");
        const turned = rankByColor(
            t,
            [
                { id: 1, colors: colorsOf([top]), rotation: 0 },
                { id: 2, colors: colorsOf([top]), rotation: 3 },
            ],
            "layout",
        );
        expect(unturned.order).toEqual([1]);
        expect(turned.order[0]).toBe(2);
    });
});

describe("reading colors", () => {
    it("a picture: from its thumbnail when there is one", async () => {
        const root = mkdtempSync(path.join(tmpdir(), "sift-colors-"));
        mkdirSync(path.join(root, "_sift", "thumbnails"), { recursive: true });
        // The file itself red, its thumbnail blue: the thumbnail is read.
        await sharp({ create: { width: 300, height: 200, channels: 3, background: "#d21e1e" } })
            .jpeg()
            .toFile(path.join(root, "a.jpg"));
        await sharp({ create: { width: 120, height: 80, channels: 3, background: "#1e3cc8" } })
            .jpeg()
            .toFile(path.join(root, "_sift", "thumbnails", "abc1.jpg"));
        const c = await readColors(root, { hash: "abc1", path: "a.jpg", type: "photo" });
        expect(c).not.toBeNull();
        expect(c!.grids).toHaveLength(1);
        expect(c!.palette.weights[0]).toBeCloseTo(1, 1);
        // Blue: b well below zero.
        expect(c!.palette.colors[2]).toBeLessThan(-40);
    });

    it("no thumbnail: the picture itself", async () => {
        const root = mkdtempSync(path.join(tmpdir(), "sift-colors-"));
        await sharp({ create: { width: 300, height: 200, channels: 3, background: "#d21e1e" } })
            .png()
            .toFile(path.join(root, "b.png"));
        const c = await readColors(root, { hash: "none", path: "b.png", type: "photo" });
        // Red: a well above zero.
        expect(c!.palette.colors[1]).toBeGreaterThan(40);
    });

    it("unreadable: null", async () => {
        const root = mkdtempSync(path.join(tmpdir(), "sift-colors-"));
        expect(await readColors(root, { hash: "x", path: "missing.jpg", type: "photo" })).toBeNull();
    });

    it("a video's length from ffmpeg's report", () => {
        expect(parseDuration("  Duration: 00:01:02.50, start: 0.000000, bitrate: 1200 kb/s")).toBe(62.5);
        expect(parseDuration("  Duration: N/A, bitrate: N/A")).toBeNull();
    });
});
