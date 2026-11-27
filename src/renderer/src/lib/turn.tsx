// Drawing a file with its edits: the rotation setting (DbFile.rotation:
// quarter turns counter-clockwise) and the crop (DbFile.crop), wherever a
// picture fills a box: thumbnails, hover zoom, the player.
//
// A sideways turn swaps the picture's width and height: the element is
// sized to the box the other way round (container units: the box is a size
// container) and turned about its centre, so it covers / fits the box just
// as an unturned one would.
//
// A crop is a rectangle in the file's own frame (unturned, 0–1 of its width
// and height) plus the rectangle's own shape in pixels (`a`), so the edited
// shape is known without loading the file. Drawn as a window the shape of
// the edited picture (crop, then turn), fitted to the box, clipping the
// whole picture placed so the crop fills it.

import { forwardRef, type CSSProperties, type ImgHTMLAttributes, type ReactNode } from "react";
import type { DbFile } from "@renderer/shared/types/types";

export const isSideways = (rotation: number): boolean => rotation % 2 !== 0;

/** A crop: x, y, w, h in 0–1 of the unturned file; a = (w·W) / (h·H). */
export interface Crop {
    x: number;
    y: number;
    w: number;
    h: number;
    a: number;
}

const cropCache = new Map<string, Crop | null>();

/** The file's crop, or null (none, or unreadable). */
export function parseCrop(raw: string | null | undefined): Crop | null {
    if (!raw) return null;
    let c = cropCache.get(raw);
    if (c !== undefined) return c;
    try {
        const v = JSON.parse(raw) as Crop;
        const ok = [v.x, v.y, v.w, v.h, v.a].every((n) => typeof n === "number" && isFinite(n));
        c = ok && v.w > 0 && v.h > 0 && v.a > 0 ? v : null;
    } catch {
        c = null;
    }
    cropCache.set(raw, c);
    return c;
}

/** Stored form of a crop (null for none or the whole picture). */
export function cropToRaw(c: Crop | null): string | null {
    if (!c) return null;
    const r = (n: number) => Math.round(n * 1e5) / 1e5;
    if (c.x <= 1e-4 && c.y <= 1e-4 && c.w >= 1 - 1e-4 && c.h >= 1 - 1e-4) return null;
    return JSON.stringify({ x: r(c.x), y: r(c.y), w: r(c.w), h: r(c.h), a: Math.round(c.a * 1e6) / 1e6 });
}

type Edits = Pick<DbFile, "rotation"> & Partial<Pick<DbFile, "crop">>;

/** A file's shape (width / height) as it's drawn: the crop's shape if it
 *  has one, else `aspect` (the media's own); a sideways turn flips it. */
export function turnedAspect(file: Edits, aspect: number): number {
    const base = parseCrop(file.crop)?.a ?? aspect;
    return isSideways(file.rotation ?? 0) ? 1 / base : base;
}

/** Natural size as drawn (swapped for a sideways turn). */
export function turnedSize(rotation: number, w: number, h: number): [number, number] {
    return isSideways(rotation) ? [h, w] : [w, h];
}

/** As turnedSize, with the crop: the drawn size of a w × h picture. */
export function editedSize(file: Edits, w: number, h: number): [number, number] {
    const c = parseCrop(file.crop);
    return turnedSize(file.rotation ?? 0, c ? w * c.w : w, c ? h * c.h : h);
}

/** On the box a turned picture fills: it must have a definite size. */
export const TURN_BOX: CSSProperties = { position: "relative", overflow: "hidden", containerType: "size" };

/** On the picture (img / video) inside a TURN_BOX. */
export function turnedFill(rotation: number, fit: "cover" | "contain" = "cover"): CSSProperties {
    const side = isSideways(rotation);
    return {
        position: "absolute",
        left: "50%",
        top: "50%",
        width: side ? "100cqh" : "100%",
        height: side ? "100cqw" : "100%",
        maxWidth: "none",
        maxHeight: "none",
        objectFit: fit,
        display: "block",
        transform: `translate(-50%, -50%) rotate(${-90 * rotation}deg)`,
    };
}

/** The window a cropped picture shows through, inside a size-container
 *  box: the edited shape, fitted to the box (contain) or covering it. */
export function cropWindow(crop: Crop, rotation: number, fit: "cover" | "contain"): CSSProperties {
    const e = isSideways(rotation) ? 1 / crop.a : crop.a;
    const f = fit === "contain" ? "min" : "max";
    return {
        position: "absolute",
        left: "50%",
        top: "50%",
        width: `${f}(100cqw, calc(100cqh * ${e}))`,
        height: `${f}(100cqh, calc(100cqw / ${e}))`,
        transform: "translate(-50%, -50%)",
        overflow: "hidden",
        containerType: "size",
    };
}

/** The whole picture inside a cropWindow: sized so the crop fills the
 *  window, turned, and moved so the crop sits in it. Its content fills it. */
export function cropLayer(crop: Crop, rotation: number): CSSProperties {
    const side = isSideways(rotation);
    const dx = (0.5 - (crop.x + crop.w / 2)) * 100;
    const dy = (0.5 - (crop.y + crop.h / 2)) * 100;
    return {
        position: "absolute",
        left: "50%",
        top: "50%",
        width: `calc(${side ? "100cqh" : "100cqw"} / ${crop.w})`,
        height: `calc(${side ? "100cqw" : "100cqh"} / ${crop.h})`,
        maxWidth: "none",
        maxHeight: "none",
        transform: `translate(-50%, -50%) rotate(${-90 * rotation}deg) translate(${dx}%, ${dy}%)`,
    };
}

/** Wraps a picture drawn cropped: `children` get cropLayer (filling it). */
export function CropWindow({
    crop,
    rotation,
    fit,
    children,
}: {
    crop: Crop;
    rotation: number;
    fit: "cover" | "contain";
    children: ReactNode;
}): JSX.Element {
    return <span style={{ ...cropWindow(crop, rotation, fit), display: "block" }}>{children}</span>;
}

/**
 * An <img> drawn with the file's edits. Unedited it's the plain <img> with
 * `className`, as before. Edited, a box takes `className` (its size) and
 * the picture is turned / cropped inside it; `object-contain` in
 * `className` picks contain, else cover.
 */
export const TurnedImg = forwardRef<
    HTMLImageElement,
    ImgHTMLAttributes<HTMLImageElement> & { rotation: number; crop?: string | null }
>(function TurnedImg({ rotation, crop: rawCrop, className, style, ...img }, ref) {
    const crop = parseCrop(rawCrop);
    if (!rotation && !crop) return <img ref={ref} className={className} style={style} {...img} />;
    const fit = className?.includes("object-contain") ? "contain" : "cover";
    if (crop) {
        return (
            <span data-turn-box className={className} style={{ ...TURN_BOX, display: "block", ...style }}>
                <CropWindow crop={crop} rotation={rotation} fit={fit}>
                    <img ref={ref} style={{ ...cropLayer(crop, rotation), objectFit: "fill", display: "block" }} {...img} />
                </CropWindow>
            </span>
        );
    }
    return (
        <span data-turn-box className={className} style={{ ...TURN_BOX, display: "block", ...style }}>
            <img ref={ref} style={turnedFill(rotation, fit)} {...img} />
        </span>
    );
});
