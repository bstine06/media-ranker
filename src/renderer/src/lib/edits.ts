// Edit mode's geometry and the edits' small rules (renderer side of
// main/edit.ts).
//
// Two frames: the FILE frame (the file as it is, unturned; crops are stored
// in it, so a later turn keeps the same region) and the SHOWN frame (turned
// by the draft's rotation; the crop box is drawn and dragged in it). Both in
// 0–1 of the picture's width and height.

import type { DbFile } from "@renderer/shared/types/types";
import { cropToRaw, parseCrop } from "./turn";

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

export const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };

const JPEG = [".jpg", ".jpeg", ".jpe", ".jfif"];

/** The same format, whatever the spelling (.jpeg is .jpg). */
export function family(ext: string): string {
    const e = ext.toLowerCase();
    if (JPEG.includes(e)) return ".jpg";
    if (e === ".tiff") return ".tif";
    if (e === ".heif") return ".heic";
    if (e === ".m4v") return ".mp4";
    if (e === ".qt") return ".mov";
    return e;
}

export function ownExt(file: Pick<DbFile, "path">): string {
    const m = /\.[^./]+$/.exec(file.path);
    return m ? m[0].toLowerCase() : "";
}

/** "PNG", "JPEG", "MP4"… */
export function formatLabel(ext: string): string {
    const f = family(ext);
    return f === ".jpg" ? "JPEG" : f === ".tif" ? "TIFF" : f.slice(1).toUpperCase();
}

/** Whether the file has edits not in it yet (Bake / Export have work). */
export function hasEdits(file: Pick<DbFile, "path" | "rotation" | "crop" | "format">): boolean {
    return (
        file.rotation % 4 !== 0 ||
        parseCrop(file.crop) != null ||
        (file.format != null && family(file.format) !== family(ownExt(file)))
    );
}

/** A point of the file frame in the shown frame (turned `t` quarter turns
 *  counter-clockwise), and back. */
function toShownPt(t: number, u: number, v: number): [number, number] {
    switch (((t % 4) + 4) % 4) {
        case 1:
            return [v, 1 - u];
        case 2:
            return [1 - u, 1 - v];
        case 3:
            return [1 - v, u];
        default:
            return [u, v];
    }
}
function toFilePt(t: number, x: number, y: number): [number, number] {
    switch (((t % 4) + 4) % 4) {
        case 1:
            return [1 - y, x];
        case 2:
            return [1 - x, 1 - y];
        case 3:
            return [y, 1 - x];
        default:
            return [x, y];
    }
}
function mapRect(r: Rect, f: (x: number, y: number) => [number, number]): Rect {
    const [ax, ay] = f(r.x, r.y);
    const [bx, by] = f(r.x + r.w, r.y + r.h);
    const x = Math.min(ax, bx);
    const y = Math.min(ay, by);
    return { x, y, w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}
export const toShown = (t: number, r: Rect): Rect => mapRect(r, (x, y) => toShownPt(t, x, y));
export const toFile = (t: number, r: Rect): Rect => mapRect(r, (x, y) => toFilePt(t, x, y));

/** The file's saved crop as a file-frame rect (the whole picture if none). */
export function savedCrop(file: Pick<DbFile, "crop">): Rect {
    const c = parseCrop(file.crop);
    return c ? { x: c.x, y: c.y, w: c.w, h: c.h } : FULL;
}

export const isFull = (r: Rect): boolean => r.x <= 1e-4 && r.y <= 1e-4 && r.w >= 1 - 1e-4 && r.h >= 1 - 1e-4;

/** The stored form of a file-frame crop of a picture of aspect `n`
 *  (unturned width / height). */
export function cropRaw(r: Rect, n: number): string | null {
    if (isFull(r)) return null;
    return cropToRaw({ ...r, a: (r.w * n) / r.h });
}

export interface Preset {
    label: string;
    /** Shown width / height; null: free; "original": the picture's own. */
    ratio: number | null | "original";
}

export const PRESETS: Preset[] = [
    { label: "Free", ratio: null },
    { label: "Original", ratio: "original" },
    { label: "1:1", ratio: 1 },
    { label: "4:3", ratio: 4 / 3 },
    { label: "3:4", ratio: 3 / 4 },
    { label: "16:9", ratio: 16 / 9 },
    { label: "9:16", ratio: 9 / 16 },
];

/**
 * The biggest box of shape `ratio` (shown pixels) inside a picture of shown
 * shape `d`, centred on `around` (a shown-frame rect) as far as it fits.
 */
export function fitRatio(ratio: number, d: number, around: Rect): Rect {
    // In 0–1 units the box's w/h is ratio / d.
    const k = ratio / d;
    let w = 1;
    let h = w / k;
    if (h > 1) {
        h = 1;
        w = k;
    }
    const cx = around.x + around.w / 2;
    const cy = around.y + around.h / 2;
    const x = Math.min(1 - w, Math.max(0, cx - w / 2));
    const y = Math.min(1 - h, Math.max(0, cy - h / 2));
    return { x, y, w, h };
}

/** Rounds away float dust so a crop that's the whole picture reads as none. */
export function clampRect(r: Rect): Rect {
    const x = Math.max(0, Math.min(1, r.x));
    const y = Math.max(0, Math.min(1, r.y));
    return { x, y, w: Math.max(0, Math.min(1 - x, r.w)), h: Math.max(0, Math.min(1 - y, r.h)) };
}
