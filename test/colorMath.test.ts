import { describe, expect, it } from "vitest";
import {
    GRID,
    SIDE,
    bytesToGrid,
    bytesToPalette,
    gridToBytes,
    layoutDistance,
    layoutGrid,
    palette,
    paletteDistance,
    paletteToBytes,
    pixelsToLab,
    rgbToLab,
    turnGrid,
} from "../src/main/colorMath";

// Color search's sums: Lab, palettes, layouts and how far apart they are.

type RGB = [number, number, number];

/** A SIDE × SIDE image: `inner` in the middle half, `outer` around it. */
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

/** Left half one color, right half another. */
function halves(left: RGB, right: RGB): Uint8Array {
    const px = new Uint8Array(SIDE * SIDE * 3);
    for (let y = 0; y < SIDE; y++) {
        for (let x = 0; x < SIDE; x++) px.set(x < SIDE / 2 ? left : right, (y * SIDE + x) * 3);
    }
    return px;
}

/** `share` of the pixels one color, the rest another (in rows). */
function mix(a: RGB, b: RGB, share: number): Uint8Array {
    const px = new Uint8Array(SIDE * SIDE * 3);
    const n = SIDE * SIDE;
    for (let i = 0; i < n; i++) px.set(i < n * share ? a : b, i * 3);
    return px;
}

const WHITE: RGB = [255, 255, 255];
const BLUE: RGB = [30, 60, 200];
const NAVY: RGB = [20, 40, 160];
const RED: RGB = [210, 30, 30];
const GREEN: RGB = [30, 160, 60];

describe("Lab", () => {
    it("white, black and a pure red", () => {
        const [L, a, b] = rgbToLab(255, 255, 255);
        expect(L).toBeCloseTo(100, 0);
        expect(Math.abs(a)).toBeLessThan(0.5);
        expect(Math.abs(b)).toBeLessThan(0.5);
        expect(rgbToLab(0, 0, 0)[0]).toBeCloseTo(0, 1);
        const red = rgbToLab(255, 0, 0);
        expect(red[0]).toBeCloseTo(53.2, 0);
        expect(red[1]).toBeCloseTo(80.1, 0);
        expect(red[2]).toBeCloseTo(67.2, 0);
    });
});

describe("layout", () => {
    it("white in the middle, blue at the edges: matches itself, not the other way round", () => {
        const a = layoutGrid(pixelsToLab(framed(WHITE, BLUE)));
        const same = layoutGrid(pixelsToLab(framed(WHITE, NAVY)));
        const swapped = layoutGrid(pixelsToLab(framed(BLUE, WHITE)));
        expect(layoutDistance(a, a)).toBe(0);
        expect(layoutDistance(a, same)).toBeLessThan(layoutDistance(a, swapped) / 4);
    });

    it("a turned file's grid turns with it", () => {
        const g = layoutGrid(pixelsToLab(halves(WHITE, BLUE)));
        // A quarter turn counter-clockwise: the right half goes to the top.
        const t = turnGrid(g, 1);
        const topRow = t.slice(0, 3);
        const bottomRow = t.slice((GRID - 1) * GRID * 3, (GRID - 1) * GRID * 3 + 3);
        expect(Array.from(topRow).map(Math.round)).toEqual(Array.from(rgbToLab(...BLUE)).map(Math.round));
        expect(Array.from(bottomRow).map(Math.round)).toEqual(Array.from(rgbToLab(...WHITE)).map(Math.round));
        expect(layoutDistance(turnGrid(g, 4), g)).toBe(0);
        expect(layoutDistance(turnGrid(turnGrid(g, 1), 3), g)).toBeCloseTo(0, 4);
    });

    it("survives being kept as bytes", () => {
        const g = layoutGrid(pixelsToLab(framed(RED, GREEN)));
        expect(layoutDistance(bytesToGrid(gridToBytes(g)), g)).toBeLessThan(1);
    });
});

describe("palette", () => {
    it("finds the colors and how much of the picture each covers", () => {
        const p = palette(pixelsToLab(mix(WHITE, BLUE, 0.75)));
        expect(p.weights.length).toBe(2);
        expect(p.weights[0]).toBeCloseTo(0.75, 2);
        expect(p.colors[0]).toBeCloseTo(100, 0);
        // The same picture, the same palette.
        expect(Array.from(palette(pixelsToLab(mix(WHITE, BLUE, 0.75))).colors)).toEqual(Array.from(p.colors));
    });

    it("how much of each color counts, not just which colors", () => {
        const mostlyWhite = palette(pixelsToLab(mix(WHITE, BLUE, 0.9)));
        const alsoMostlyWhite = palette(pixelsToLab(mix(WHITE, NAVY, 0.85)));
        const mostlyBlue = palette(pixelsToLab(mix(WHITE, BLUE, 0.1)));
        const redGreen = palette(pixelsToLab(mix(RED, GREEN, 0.5)));
        expect(paletteDistance(mostlyWhite, mostlyWhite)).toBe(0);
        expect(paletteDistance(mostlyWhite, alsoMostlyWhite)).toBeLessThan(paletteDistance(mostlyWhite, mostlyBlue));
        expect(paletteDistance(mostlyWhite, mostlyBlue)).toBeLessThan(paletteDistance(mostlyWhite, redGreen));
        // Either way round, the same.
        expect(paletteDistance(mostlyWhite, mostlyBlue)).toBeCloseTo(paletteDistance(mostlyBlue, mostlyWhite), 4);
    });

    it("where the colors are doesn't matter to the palette", () => {
        const a = palette(pixelsToLab(halves(WHITE, BLUE)));
        const b = palette(pixelsToLab(halves(BLUE, WHITE)));
        expect(paletteDistance(a, b)).toBeLessThan(0.5);
    });

    it("survives being kept as bytes", () => {
        const p = palette(pixelsToLab(mix(RED, WHITE, 0.4)));
        expect(paletteDistance(bytesToPalette(paletteToBytes(p)), p)).toBeLessThan(1);
    });

    it("one flat color: a palette of one", () => {
        const p = palette(pixelsToLab(mix(RED, RED, 1)));
        expect(p.weights.length).toBe(1);
        expect(p.weights[0]).toBe(1);
    });
});
