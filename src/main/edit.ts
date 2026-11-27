// Writing a file with its edits (rotation, crop, format) applied: what
// Export and Bake both do. Edits live in the library and are only drawn by
// the app until then (see DbFile.rotation / crop / format).
//
// Lossless wherever possible: a turn alone in the file's own format goes
// through bake.ts's writeTurned (EXIF / display-rotation flags); a crop or a
// new format rewrites the pixels:
//   - PNG, TIFF, BMP out: lossless (but often bigger than a lossy source).
//   - JPEG, WebP, AVIF, HEIC out: re-saved at high quality (lossy).
//   - GIF: re-coloured per frame (lossy).
//   - Video: re-encoded at high quality (lossy), sound copied when the new
//     container takes it, else re-encoded too.
// Not possible: SVG; animated WebP / PNG with a crop, turn or new format.

import { spawn, execFile } from "child_process";
import { promisify } from "util";
import { copyFile, unlink, mkdtemp, rm } from "fs/promises";
import { extname, join } from "path";
import { tmpdir } from "os";
import sharp from "sharp";
import type { DbFile } from "./db";
import { ffmpegBin, needsSips } from "./imageConvert";
import { writeTurned, bakePlan } from "./bake";

const execFileAsync = promisify(execFile);

const JPEG = [".jpg", ".jpeg", ".jpe", ".jfif"];
const FLAG_VIDEO = [".mp4", ".m4v", ".mov", ".qt", ".3gp"];

/** Formats a file can be turned into, by media type. */
export const FORMAT_CHOICES: Record<DbFile["media_type"], string[]> = {
    photo: [".jpg", ".png", ".webp", ".avif"],
    gif: [".gif"],
    video: [".mp4", ".webm", ".mov"],
};

/** The same format, whatever the spelling (.jpeg is .jpg). */
function family(ext: string): string {
    const e = ext.toLowerCase();
    if (JPEG.includes(e)) return ".jpg";
    if (e === ".tiff") return ".tif";
    if (e === ".heif") return ".heic";
    if (e === ".m4v") return ".mp4";
    if (e === ".qt") return ".mov";
    return e;
}

export function sameFormat(a: string, b: string): boolean {
    return family(a) === family(b);
}

/** The extension edits write: the chosen format, else the file's own. */
export function outputExt(file: Pick<DbFile, "path" | "format">): string {
    return file.format ? file.format.toLowerCase() : extname(file.path).toLowerCase();
}

export interface CropRect {
    x: number;
    y: number;
    w: number;
    h: number;
    a: number;
}

export function parseCrop(raw: string | null | undefined): CropRect | null {
    if (!raw) return null;
    try {
        const c = JSON.parse(raw) as CropRect;
        if (![c.x, c.y, c.w, c.h].every((n) => typeof n === "number" && isFinite(n))) return null;
        if (c.w <= 0 || c.h <= 0) return null;
        return c;
    } catch {
        return null;
    }
}

type Edits = Pick<DbFile, "path" | "media_type" | "rotation" | "crop" | "format">;

/** Whether the file has any edits (Bake / Export have something to do). */
export function hasEdits(file: Edits): boolean {
    return (
        file.rotation % 4 !== 0 ||
        parseCrop(file.crop) != null ||
        (file.format != null && !sameFormat(file.format, extname(file.path)))
    );
}

/** What an export is made from: the content and its edits. Same key = the
 *  same export. */
export function editsKey(file: Edits & Pick<DbFile, "content_hash">): string {
    const c = parseCrop(file.crop);
    return JSON.stringify({
        h: file.content_hash,
        r: file.rotation % 4,
        c: c ? [c.x, c.y, c.w, c.h].map((n) => Math.round(n * 1e4)) : null,
        f: family(outputExt(file)),
    });
}

export type EditPlan =
    | { ok: true; lossy: boolean; larger: boolean }
    | { ok: false; reason: string };

const LOSSLESS_OUT = new Set([".png", ".tif", ".bmp"]);
const LOSSY_SRC = new Set([".jpg", ".webp", ".avif", ".heic"]);

/** How writing the file with these edits would go: lossy (quality lost),
 *  larger (a lossless format replacing a lossy one), or not possible. */
export async function editPlan(file: Edits, absPath: string): Promise<EditPlan> {
    const src = extname(file.path).toLowerCase();
    const out = outputExt(file);
    const crop = parseCrop(file.crop);
    const ccw = file.rotation % 4;
    const same = sameFormat(src, out);
    if (src === ".svg") return { ok: false, reason: "SVG files can't be edited." };
    if (same && !crop && ccw === 0) return { ok: true, lossy: false, larger: false };
    if (file.media_type === "video") {
        if (same && !crop && FLAG_VIDEO.includes(src)) return { ok: true, lossy: false, larger: false };
        return { ok: true, lossy: true, larger: false };
    }
    if (file.media_type === "gif") return { ok: true, lossy: true, larger: false };
    if (src === ".png" || src === ".apng" || src === ".webp") {
        const meta = await sharp(absPath).metadata().catch(() => null);
        if ((meta?.pages ?? 1) > 1) {
            return { ok: false, reason: `Animated ${src === ".webp" ? "WebP" : "PNG"} files can't be edited.` };
        }
    }
    if (same && !crop) {
        // A turn alone: as before (lossless where the format carries it).
        const p = await bakePlan(file as DbFile, absPath);
        return p.ok ? { ok: true, lossy: p.lossy, larger: false } : p;
    }
    const outF = family(out);
    return {
        ok: true,
        lossy: !LOSSLESS_OUT.has(outF),
        larger: LOSSLESS_OUT.has(outF) && LOSSY_SRC.has(family(src)),
    };
}

// ── Writing ─────────────────────────────────────────────────────────────────

export interface WriteOptions {
    /** 0–1 as it goes (videos and GIFs; images just finish). */
    onProgress?: (p: number) => void;
    signal?: AbortSignal;
}

/** Writes `src` with `file`'s edits to `out` (in `outputExt(file)`). */
export async function writeEdited(file: Edits, src: string, out: string, opts: WriteOptions = {}): Promise<void> {
    const srcExt = extname(file.path).toLowerCase();
    const outExt = outputExt(file);
    const crop = parseCrop(file.crop);
    const ccw = file.rotation % 4;
    const same = sameFormat(srcExt, outExt);
    if (same && !crop) {
        if (ccw === 0) return copyFile(src, out);
        if (file.media_type !== "video" || FLAG_VIDEO.includes(srcExt)) {
            return writeTurned(src, out, ccw, srcExt, file.media_type);
        }
    }
    if (file.media_type === "video") return writeVideo(src, out, crop, ccw, srcExt, outExt, opts);
    if (file.media_type === "gif") return writeGif(src, out, crop, ccw, opts);
    return writeImage(src, out, crop, ccw, srcExt, outExt);
}

/** ffmpeg filters cropping to `crop` (of the upright frame) and turning
 *  `ccw` quarter turns left; sizes kept even (video encoders need it). */
function filters(crop: CropRect | null, ccw: number, even: boolean): string[] {
    const f: string[] = [];
    if (crop) {
        const r = (n: number) => n.toFixed(6);
        const dim = (v: string) => (even ? `trunc(${v}/2)*2` : `trunc(${v})`);
        f.push(
            `crop=${dim(`iw*${r(crop.w)}`)}:${dim(`ih*${r(crop.h)}`)}:trunc(iw*${r(crop.x)}):trunc(ih*${r(crop.y)})`,
        );
    } else if (even) {
        f.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
    }
    if (ccw === 1) f.push("transpose=2");
    else if (ccw === 2) f.push("hflip,vflip");
    else if (ccw === 3) f.push("transpose=1");
    return f;
}

/** Runs ffmpeg, reporting progress against the input's duration. */
function runFfmpeg(args: string[], opts: WriteOptions): Promise<void> {
    return new Promise((resolve, reject) => {
        if (opts.signal?.aborted) return reject(new Error("Cancelled"));
        const child = spawn(ffmpegBin(), ["-hide_banner", "-nostats", "-progress", "pipe:1", ...args]);
        let duration = 0;
        let errText = "";
        child.stderr.on("data", (d: Buffer) => {
            const s = d.toString();
            errText = (errText + s).slice(-4000);
            if (!duration) {
                const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(errText);
                if (m) duration = +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]);
            }
        });
        child.stdout.on("data", (d: Buffer) => {
            const m = /out_time_us=(\d+)/g;
            let last: RegExpExecArray | null = null;
            for (let x = m.exec(d.toString()); x; x = m.exec(d.toString())) last = x;
            if (last && duration > 0) opts.onProgress?.(Math.min(1, parseInt(last[1], 10) / 1e6 / duration));
        });
        const abort = () => child.kill("SIGKILL");
        opts.signal?.addEventListener("abort", abort);
        child.on("error", reject);
        child.on("close", (code) => {
            opts.signal?.removeEventListener("abort", abort);
            if (opts.signal?.aborted) reject(new Error("Cancelled"));
            else if (code === 0) resolve();
            else {
                const lines = errText.trim().split("\n").filter((l) => !l.startsWith("  "));
                reject(new Error(lines.at(-1) || `ffmpeg failed (${code})`));
            }
        });
    });
}

/** Whether the file has a sound track, and its codec. */
async function audioCodec(src: string): Promise<string | null> {
    const stderr = await execFileAsync(ffmpegBin(), ["-hide_banner", "-i", src])
        .then((r) => r.stderr)
        .catch((e: { stderr?: string }) => e.stderr ?? "");
    const m = /Stream #\S+.*?: Audio: (\w+)/.exec(stderr);
    return m ? m[1] : null;
}

async function writeVideo(
    src: string,
    out: string,
    crop: CropRect | null,
    ccw: number,
    srcExt: string,
    outExt: string,
    opts: WriteOptions,
): Promise<void> {
    const outF = family(outExt);
    const vf = filters(crop, ccw, true).join(",");
    const video =
        outF === ".webm"
            ? ["-c:v", "libvpx-vp9", "-crf", "20", "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "2"]
            : ["-c:v", "libx264", "-crf", "16", "-preset", "medium", "-pix_fmt", "yuv420p"];
    const codec = await audioCodec(src);
    // The sound is copied when the container takes its codec as it is.
    const fits =
        codec != null &&
        (outF === ".webm" ? ["opus", "vorbis"].includes(codec) : ["aac", "mp3", "alac", "ac3"].includes(codec));
    const audio =
        codec == null
            ? ["-an"]
            : fits
              ? ["-c:a", "copy"]
              : outF === ".webm"
                ? ["-c:a", "libopus", "-b:a", "192k"]
                : ["-c:a", "aac", "-b:a", "256k"];
    const container = outF === ".mp4" || outF === ".mov" ? ["-movflags", "+faststart"] : [];
    void srcExt;
    await runFfmpeg(
        ["-v", "error", "-i", src, "-map", "0:v:0", "-map", "0:a:0?", "-vf", vf, ...video, ...audio, ...container, "-y", out],
        opts,
    );
}

async function writeGif(src: string, out: string, crop: CropRect | null, ccw: number, opts: WriteOptions): Promise<void> {
    const f = filters(crop, ccw, false);
    const chain = f.length ? f.join(",") + "," : "";
    await runFfmpeg(
        [
            "-v", "error", "-i", src,
            "-filter_complex",
            `[0:v]${chain}split[a][b];[a]palettegen=stats_mode=single:reserve_transparent=1[p];[b][p]paletteuse=new=1:dither=none`,
            "-fps_mode", "passthrough", "-loop", "0", "-y", out,
        ],
        opts,
    );
}

/** The image upright (EXIF applied) as raw pixels. HEIC and BMP, which
 *  sharp can't read, go through sips / ffmpeg first. */
async function uprightPixels(src: string, srcExt: string, tmp: string) {
    let input = src;
    if (needsSips(srcExt)) {
        if (process.platform !== "darwin") throw new Error("HEIC files need macOS.");
        input = join(tmp, "in.png");
        await execFileAsync("sips", ["-s", "format", "png", src, "--out", input]);
    } else if (srcExt === ".bmp") {
        input = join(tmp, "in.png");
        await execFileAsync(ffmpegBin(), ["-v", "error", "-i", src, "-frames:v", "1", "-y", input]);
    }
    return sharp(input).rotate().raw().toBuffer({ resolveWithObject: true });
}

async function writeImage(
    src: string,
    out: string,
    crop: CropRect | null,
    ccw: number,
    srcExt: string,
    outExt: string,
): Promise<void> {
    const tmp = await mkdtemp(join(tmpdir(), "media-ranker-edit-"));
    try {
        const { data, info } = await uprightPixels(src, srcExt, tmp);
        let img = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
        if (crop) {
            const left = Math.max(0, Math.min(info.width - 1, Math.round(crop.x * info.width)));
            const top = Math.max(0, Math.min(info.height - 1, Math.round(crop.y * info.height)));
            const width = Math.max(1, Math.min(info.width - left, Math.round(crop.w * info.width)));
            const height = Math.max(1, Math.min(info.height - top, Math.round(crop.h * info.height)));
            // extract and rotate in one pipeline: extract happens first.
            img = sharp(await img.extract({ left, top, width, height }).raw().toBuffer(), {
                raw: { width, height, channels: info.channels },
            });
        }
        if (ccw) img = img.rotate(360 - 90 * ccw);
        const outF = family(outExt);
        if (outF === ".jpg") await img.flatten({ background: "#ffffff" }).jpeg({ quality: 95 }).toFile(out);
        else if (outF === ".png" || outExt === ".apng") await img.png().toFile(out);
        else if (outF === ".webp") await img.webp({ quality: 95 }).toFile(out);
        else if (outF === ".avif") await img.avif({ quality: 80 }).toFile(out);
        else if (outF === ".tif") await img.tiff({ compression: "lzw" }).toFile(out);
        else if (outF === ".heic" || outF === ".bmp") {
            const png = join(tmp, "out.png");
            await img.png().toFile(png);
            if (outF === ".heic") {
                if (process.platform !== "darwin") throw new Error("HEIC files need macOS.");
                await execFileAsync("sips", ["-s", "format", "heic", png, "--out", out]);
            } else {
                await execFileAsync(ffmpegBin(), ["-v", "error", "-i", png, "-y", out]);
            }
        } else throw new Error(`Can't write ${outExt} files.`);
    } catch (err) {
        await unlink(out).catch(() => {});
        throw err;
    } finally {
        await rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
}
