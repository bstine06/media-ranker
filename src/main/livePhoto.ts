// main/livePhoto.ts
// Live Photos: a photo (.heic / .jpg) and a short .mov beside it with the
// same name are one file in the app. The photo is the file (its row, score,
// tags); the clip only plays over it, travels with it (sidecars.ts) and is
// baked with it. Its extension is kept on the row (DbFile.live_ext).
//
// What makes a pair: same folder, same name (any letter case). Apple writes
// a shared content identifier into both halves (the photo's Apple maker
// note, tag 17; the clip's com.apple.quicktime.content.identifier); where
// both have one it decides: the same pairs them, different never does.
// Without one, only a short clip (a Live Photo's is about 3 s) pairs, so a
// long video that happens to share a photo's name stays its own file.
// Android motion photos (the video inside the JPEG) aren't handled: they're
// plain photos.

import { execFile } from "child_process";
import { open, readdir } from "fs/promises";
import path from "path";
import { ffmpegBin } from "./imageConvert";

const PHOTO_EXTS = new Set([".heic", ".heif", ".jpg", ".jpeg"]);
const CLIP_EXTS = new Set([".mov"]);
/** Longer than this (seconds), with no identifier to go by: not a Live Photo. */
export const MAX_CLIP_S = 5;

const extOf = (name: string): string => path.extname(name).toLowerCase();
const stemOf = (name: string): string => name.slice(0, name.length - path.extname(name).length).toLowerCase();
export const isLivePhotoExt = (name: string): boolean => PHOTO_EXTS.has(extOf(name));
export const isLiveClipExt = (name: string): boolean => CLIP_EXTS.has(extOf(name));

// ── The photo's identifier (EXIF → Apple maker note → tag 17) ─────────────

async function readBytes(file: string, start: number, length: number): Promise<Buffer> {
    const fh = await open(file, "r");
    try {
        const buf = Buffer.alloc(length);
        const { bytesRead } = await fh.read(buf, 0, length, start);
        return buf.subarray(0, bytesRead);
    } finally {
        await fh.close();
    }
}

/** The content identifier in a TIFF block (EXIF), if any. */
export function contentIdFromTiff(t: Buffer): string | null {
    if (t.length < 8) return null;
    const le = t.toString("latin1", 0, 2) === "II";
    const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
    const u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
    /** The entry for `tag` in the IFD at `ifd`: [type, count, value offset]. */
    const entry = (ifd: number, tag: number, r16 = u16, r32 = u32): [number, number, number] | null => {
        if (ifd + 2 > t.length) return null;
        const n = r16(ifd);
        for (let i = 0; i < n; i++) {
            const e = ifd + 2 + i * 12;
            if (e + 12 > t.length) return null;
            if (r16(e) === tag) return [r16(e + 2), r32(e + 4), e + 8];
        }
        return null;
    };
    try {
        const exifPtr = entry(u32(4), 0x8769);
        if (!exifPtr) return null;
        const maker = entry(u32(exifPtr[2]), 0x927c);
        if (!maker) return null;
        const start = u32(maker[2]);
        if (t.toString("latin1", start, start + 9) !== "Apple iOS") return null;
        // "Apple iOS\0", a version, then the byte order; offsets from `start`.
        const mle = t.toString("latin1", start + 12, start + 14) === "II";
        const m16 = (o: number) => (mle ? t.readUInt16LE(o) : t.readUInt16BE(o));
        const m32 = (o: number) => (mle ? t.readUInt32LE(o) : t.readUInt32BE(o));
        const id = entry(start + 14, 0x0011, m16, m32);
        if (!id || id[0] !== 2) return null;
        const at = id[1] > 4 ? start + m32(id[2]) : id[2];
        const s = t.toString("latin1", at, at + id[1]).replace(/\0+$/, "").trim();
        return s || null;
    } catch {
        return null;
    }
}

/** EXIF of a JPEG: the TIFF block in its APP1 "Exif" segment. */
function jpegTiff(b: Buffer): Buffer | null {
    if (b[0] !== 0xff || b[1] !== 0xd8) return null;
    let o = 2;
    while (o + 4 <= b.length && b[o] === 0xff) {
        const marker = b[o + 1];
        const len = b.readUInt16BE(o + 2);
        if (marker === 0xe1 && b.toString("latin1", o + 4, o + 10) === "Exif\0\0") {
            return b.subarray(o + 10, o + 2 + len);
        }
        if (marker === 0xda) return null; // the picture itself: no EXIF before it
        o += 2 + len;
    }
    return null;
}

/** ISO boxes in b[start, end): [type, content start, end]. */
function boxes(b: Buffer, start: number, end: number): [string, number, number][] {
    const out: [string, number, number][] = [];
    let o = start;
    while (o + 8 <= end) {
        let size = b.readUInt32BE(o);
        const type = b.toString("latin1", o + 4, o + 8);
        let head = 8;
        if (size === 1) {
            if (o + 16 > end) break;
            size = Number(b.readBigUInt64BE(o + 8));
            head = 16;
        } else if (size === 0) size = end - o;
        if (size < head || o + size > end) break;
        out.push([type, o + head, o + size]);
        o += size;
    }
    return out;
}

/** Where a HEIC keeps its EXIF item: [offset in the file, length]. */
function heicExifLocation(b: Buffer): [number, number] | null {
    const meta = boxes(b, 0, b.length).find(([t]) => t === "meta");
    if (!meta) return null;
    const inner = boxes(b, meta[1] + 4, meta[2]); // a full box: version + flags
    const iinf = inner.find(([t]) => t === "iinf");
    const iloc = inner.find(([t]) => t === "iloc");
    if (!iinf || !iloc) return null;
    // The EXIF item's id.
    const iv = b[iinf[1]];
    const infes = boxes(b, iinf[1] + 4 + (iv === 0 ? 2 : 4), iinf[2]);
    let exifId: number | null = null;
    for (const [t, s] of infes) {
        if (t !== "infe") continue;
        const v = b[s];
        if (v < 2) continue;
        const id = v === 2 ? b.readUInt16BE(s + 4) : b.readUInt32BE(s + 4);
        const typeAt = s + 4 + (v === 2 ? 2 : 4) + 2;
        if (b.toString("latin1", typeAt, typeAt + 4) === "Exif") exifId = id;
    }
    if (exifId === null) return null;
    // Its location.
    let o = iloc[1];
    const v = b[o];
    o += 4;
    const sizes = b.readUInt16BE(o);
    o += 2;
    const offSize = sizes >> 12;
    const lenSize = (sizes >> 8) & 15;
    const baseSize = (sizes >> 4) & 15;
    const idxSize = v === 1 || v === 2 ? sizes & 15 : 0;
    const read = (n: number): number => {
        const val = n === 0 ? 0 : n === 4 ? b.readUInt32BE(o) : n === 8 ? Number(b.readBigUInt64BE(o)) : b.readUInt16BE(o);
        o += n;
        return val;
    };
    const count = v < 2 ? read(2) : read(4);
    for (let i = 0; i < count; i++) {
        const id = v < 2 ? read(2) : read(4);
        if (v === 1 || v === 2) read(2); // construction method
        read(2); // data reference index
        const base = read(baseSize);
        const extents = read(2);
        let first: [number, number] | null = null;
        for (let e = 0; e < extents; e++) {
            if (idxSize) read(idxSize);
            const off = read(offSize);
            const len = read(lenSize);
            if (!first) first = [base + off, len];
        }
        if (id === exifId) return first;
    }
    return null;
}

/** The content identifier Apple wrote into a photo, if any. */
export async function photoContentId(file: string): Promise<string | null> {
    try {
        const head = await readBytes(file, 0, 256 * 1024);
        const ext = extOf(file);
        if (ext === ".jpg" || ext === ".jpeg") {
            const t = jpegTiff(head);
            return t ? contentIdFromTiff(t) : null;
        }
        const at = heicExifLocation(head);
        if (!at) return null;
        const item = await readBytes(file, at[0], Math.min(at[1], 512 * 1024));
        // The item starts with the offset of the TIFF header after itself.
        const skip = 4 + item.readUInt32BE(0);
        return contentIdFromTiff(item.subarray(skip));
    } catch {
        return null;
    }
}

// ── The clip: length and identifier (ffmpeg) ──────────────────────────────

/** A clip's length (seconds; null: unknown) and content identifier. */
export function clipInfo(file: string): Promise<{ seconds: number | null; id: string | null }> {
    return new Promise((resolve) => {
        // With no output named, ffmpeg prints what it knows and stops.
        execFile(ffmpegBin(), ["-hide_banner", "-i", file], { timeout: 15_000 }, (_err, _out, err) => {
            const text = String(err ?? "");
            const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
            const seconds = d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null;
            const id = /com\.apple\.quicktime\.content\.identifier\s*:\s*(\S+)/.exec(text)?.[1] ?? null;
            resolve({ seconds, id });
        });
    });
}

/** Whether these two make a Live Photo (already named alike). */
export async function isPair(photo: string, clip: string): Promise<boolean> {
    const [pid, info] = await Promise.all([photoContentId(photo), clipInfo(clip)]);
    if (pid && info.id) return pid.toLowerCase() === info.id.toLowerCase();
    return info.seconds != null && info.seconds <= MAX_CLIP_S;
}

// ── Finding pairs ─────────────────────────────────────────────────────────

/** The name alike, in the same folder: the clip for a photo (or the photo
 *  for a clip), by name only. */
function partnerIn(names: string[], name: string): string | null {
    const stem = stemOf(name);
    const wantClip = isLivePhotoExt(name);
    if (!wantClip && !isLiveClipExt(name)) return null;
    return (
        names.find(
            (n) => n !== name && stemOf(n) === stem && (wantClip ? isLiveClipExt(n) : isLivePhotoExt(n)),
        ) ?? null
    );
}

/** The pairs among one folder's file names: photo name → clip name.
 *  `known`: a pair already found before (the photo's row has the clip's
 *  extension) is taken as it is, without reading either file again. */
export async function pairsAmong(
    dir: string,
    names: string[],
    known: (photo: string, clip: string) => boolean = () => false,
): Promise<Map<string, string>> {
    // Clips by name without extension (any case).
    const clips = new Map<string, string>();
    for (const n of names) if (isLiveClipExt(n) && !clips.has(stemOf(n))) clips.set(stemOf(n), n);
    const out = new Map<string, string>();
    if (clips.size === 0) return out;
    for (const name of names) {
        if (!isLivePhotoExt(name)) continue;
        const clip = clips.get(stemOf(name));
        if (!clip) continue;
        if (known(name, clip) || (await isPair(path.join(dir, name), path.join(dir, clip)))) out.set(name, clip);
    }
    return out;
}

/** For one file that just showed up or changed: its partner, if they're a
 *  Live Photo (absolute path), with which is which. */
export async function partnerOf(abs: string): Promise<{ photo: string; clip: string } | null> {
    const dir = path.dirname(abs);
    const name = path.basename(abs);
    const names = await readdir(dir).catch(() => [] as string[]);
    const other = partnerIn(names, name);
    if (!other) return null;
    const photo = path.join(dir, isLivePhotoExt(name) ? name : other);
    const clip = path.join(dir, isLivePhotoExt(name) ? other : name);
    return (await isPair(photo, clip)) ? { photo, clip } : null;
}

/** Where a photo's clip is (absolute), from the row's extension. */
export const clipPathOf = (photoAbs: string, liveExt: string): string =>
    path.join(path.dirname(photoAbs), `${path.basename(photoAbs, path.extname(photoAbs))}${liveExt}`);
