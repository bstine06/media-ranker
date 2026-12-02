// main/modelWorker.ts
// The Model's indexer, in its own process (main/model.ts starts it): reads
// frames from a file and turns each into a fingerprint with the picture half
// of SigLIP 2. Its own process so it can run at low priority (ffmpeg with
// it) and so a crash here never takes the app down.
//
// In:  { type: "init", modelPath, threads }
//      { type: "file", id, abs, kind, rotation, crop }
// Out: { type: "ready" } | { type: "init-failed", error }
//      { type: "done", id, times, vecs }   vecs: float16 bits, 768 per frame
//      { type: "failed", id, error }

import * as ort from "onnxruntime-node";
import sharp from "sharp";
import { spawn } from "child_process";
import { tmpdir } from "os";
import { join } from "path";
import { unlink } from "fs/promises";
import { ffmpegBin, imageToJpeg } from "./imageConvert";

const SIZE = 224;
/** Frames from a video: one every this many seconds… */
const STEP_S = 2;
/** …and no more than this many; a longer video gets this many, spread. */
const MAX_FRAMES = 300;
const BATCH = 16;

interface CropRect {
    x: number;
    y: number;
    w: number;
    h: number;
}
interface FileJob {
    type: "file";
    id: number;
    abs: string;
    kind: "photo" | "gif" | "video";
    rotation: number;
    crop: CropRect | null;
}

const port = process.parentPort;
let session: ort.InferenceSession | null = null;

port.on("message", (e: { data: { type: string } & Record<string, unknown> }) => {
    const msg = e.data;
    if (msg.type === "init") {
        void init(msg.modelPath as string, msg.threads as number);
    } else if (msg.type === "file") {
        void run(msg as unknown as FileJob);
    }
});

async function init(modelPath: string, threads: number): Promise<void> {
    try {
        session = await ort.InferenceSession.create(modelPath, {
            executionProviders: ["cpu"],
            ...(threads > 0 ? { intraOpNumThreads: threads, interOpNumThreads: 1 } : {}),
        });
        port.postMessage({ type: "ready" });
    } catch (err) {
        port.postMessage({ type: "init-failed", error: String((err as Error)?.message ?? err) });
    }
}

async function run(job: FileJob): Promise<void> {
    try {
        const { times, frames } = job.kind === "photo" ? await photoFrames(job) : await videoFrames(job);
        if (frames.length === 0) throw new Error("No frames could be read");
        const vecs = await embed(frames);
        port.postMessage({ type: "done", id: job.id, times, vecs });
    } catch (err) {
        port.postMessage({ type: "failed", id: job.id, error: String((err as Error)?.message ?? err).slice(0, 300) });
    }
}

// ── Reading frames: 224 × 224 RGB, as the app shows the file (crop, turns) ──

async function photoFrames(job: FileJob): Promise<{ times: number[]; frames: Buffer[] }> {
    try {
        return { times: [0], frames: [await photo(job.abs, job)] };
    } catch {
        // sharp can't read HEIC or BMP, among others: through a JPEG first.
        const tmp = join(tmpdir(), `media-ranker-model-${process.pid}-${job.id}.jpg`);
        try {
            await imageToJpeg(job.abs, tmp, 1600);
            return { times: [0], frames: [await photo(tmp, job)] };
        } finally {
            await unlink(tmp).catch(() => {});
        }
    }
}

async function photo(src: string, job: FileJob): Promise<Buffer> {
    // Upright (EXIF) and no bigger than needed, then the crop and the turns.
    const { data, info } = await sharp(src, { failOn: "none" })
        .rotate()
        .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    let img = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
    if (job.crop) {
        const left = Math.max(0, Math.floor(info.width * job.crop.x));
        const top = Math.max(0, Math.floor(info.height * job.crop.y));
        const width = Math.max(1, Math.min(info.width - left, Math.floor(info.width * job.crop.w)));
        const height = Math.max(1, Math.min(info.height - top, Math.floor(info.height * job.crop.h)));
        img = sharp(await img.extract({ left, top, width, height }).raw().toBuffer(), {
            raw: { width, height, channels: info.channels },
        });
    }
    // Quarter turns counter-clockwise; sharp turns clockwise.
    const turn = (360 - 90 * (job.rotation % 4)) % 360;
    if (turn) img = img.rotate(turn);
    return img.resize(SIZE, SIZE, { fit: "fill", kernel: "cubic" }).removeAlpha().raw().toBuffer();
}

/** ffmpeg filters for the crop and turns (as main/edit.ts draws them), then
 *  the model's size. */
function filters(job: FileJob): string[] {
    const f: string[] = [];
    if (job.crop) {
        const r = (n: number) => n.toFixed(6);
        f.push(`crop=trunc(iw*${r(job.crop.w)}):trunc(ih*${r(job.crop.h)}):trunc(iw*${r(job.crop.x)}):trunc(ih*${r(job.crop.y)})`);
    }
    const ccw = job.rotation % 4;
    if (ccw === 1) f.push("transpose=2");
    else if (ccw === 2) f.push("hflip,vflip");
    else if (ccw === 3) f.push("transpose=1");
    return f;
}

async function videoFrames(job: FileJob): Promise<{ times: number[]; frames: Buffer[] }> {
    const duration = await probeDuration(job.abs);
    const scale = `scale=${SIZE}:${SIZE}:flags=bilinear`;
    if (duration > STEP_S * MAX_FRAMES) {
        // Long: jump to evenly spread points instead of reading it all.
        const times: number[] = [];
        const frames: Buffer[] = [];
        for (let k = 0; k < MAX_FRAMES; k++) {
            const t = ((k + 0.5) * duration) / MAX_FRAMES;
            const got = await ffmpegFrames(
                ["-ss", t.toFixed(3), "-i", job.abs, "-frames:v", "1"],
                [...filters(job), scale],
            ).catch(() => []);
            if (got[0]) {
                times.push(t);
                frames.push(got[0]);
            }
        }
        return { times, frames };
    }
    let frames = await ffmpegFrames(["-i", job.abs], [...filters(job), `fps=1/${STEP_S}`, scale]);
    // A very short clip can give none: take its first frame.
    if (frames.length === 0) frames = await ffmpegFrames(["-i", job.abs, "-frames:v", "1"], [...filters(job), scale]);
    return { times: frames.map((_, k) => k * STEP_S), frames: frames.slice(0, MAX_FRAMES) };
}

function ffmpegFrames(input: string[], vf: string[]): Promise<Buffer[]> {
    return new Promise((resolve, reject) => {
        const child = spawn(ffmpegBin(), [
            "-v", "error", "-nostdin", ...input,
            "-vf", vf.join(","), "-an", "-sn", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
        ]);
        const chunks: Buffer[] = [];
        let err = "";
        child.stdout.on("data", (d: Buffer) => chunks.push(d));
        child.stderr.on("data", (d: Buffer) => (err = (err + d.toString()).slice(-2000)));
        child.on("error", reject);
        child.on("close", (code) => {
            const all = Buffer.concat(chunks);
            const size = SIZE * SIZE * 3;
            const out: Buffer[] = [];
            for (let o = 0; o + size <= all.length; o += size) out.push(all.subarray(o, o + size));
            // Some files end in an error after good frames: keep those.
            if (code !== 0 && out.length === 0) return reject(new Error(err.trim().split("\n").pop() || `ffmpeg ${code}`));
            resolve(out);
        });
    });
}

/** Seconds, from ffmpeg's own header line (0 if it doesn't say). */
function probeDuration(abs: string): Promise<number> {
    return new Promise((resolve) => {
        const child = spawn(ffmpegBin(), ["-hide_banner", "-nostdin", "-i", abs]);
        let err = "";
        child.stderr.on("data", (d: Buffer) => (err += d.toString()));
        child.on("error", () => resolve(0));
        child.on("close", () => {
            const m = err.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
            resolve(m ? +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]) : 0);
        });
    });
}

// ── Fingerprints ──

async function embed(frames: Buffer[]): Promise<Uint16Array> {
    if (!session) throw new Error("Model not loaded");
    const plane = SIZE * SIZE;
    const out = new Uint16Array(frames.length * 768);
    for (let i = 0; i < frames.length; i += BATCH) {
        const part = frames.slice(i, i + BATCH);
        const data = new Float32Array(part.length * 3 * plane);
        part.forEach((buf, n) => {
            const base = n * 3 * plane;
            for (let p = 0; p < plane; p++) {
                // SigLIP: 0–255 to −1…1.
                data[base + p] = buf[p * 3] / 127.5 - 1;
                data[base + plane + p] = buf[p * 3 + 1] / 127.5 - 1;
                data[base + 2 * plane + p] = buf[p * 3 + 2] / 127.5 - 1;
            }
        });
        const r = await session.run({ pixel_values: new ort.Tensor("float32", data, [part.length, 3, SIZE, SIZE]) });
        const e = r.pooler_output;
        const d = e.dims[1] as number;
        if (d !== 768) throw new Error(`Unexpected fingerprint size ${d}`);
        const v = e.data as Float32Array;
        for (let n = 0; n < part.length; n++) {
            let s = 0;
            for (let k = 0; k < d; k++) s += v[n * d + k] ** 2;
            s = Math.sqrt(s) || 1;
            for (let k = 0; k < d; k++) out[(i + n) * 768 + k] = toHalf(v[n * d + k] / s);
        }
    }
    return out;
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
/** A float to IEEE half-precision bits (values here are within −1…1). */
function toHalf(x: number): number {
    f32[0] = x;
    const b = u32[0];
    const sign = (b >>> 16) & 0x8000;
    const exp = ((b >>> 23) & 0xff) - 127 + 15;
    const mant = b & 0x7fffff;
    if (exp <= 0) {
        if (exp < -10) return sign;
        const m = (mant | 0x800000) >> (1 - exp);
        return sign + ((m + 0x1000) >> 13);
    }
    if (exp >= 31) return sign | 0x7c00;
    // Adding, not OR: rounding up can carry into the exponent.
    return sign + (exp << 10) + ((mant + 0x1000) >> 13);
}
