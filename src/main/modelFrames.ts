// main/modelFrames.ts
// A file's pixels as the app shows it (its crop and quarter turns), for the
// Model's processes: the indexer (main/modelWorker.ts) and the duplicate
// check (main/modelLearner.ts).

import sharp from "sharp";
import { tmpdir } from "os";
import { join } from "path";
import { unlink } from "fs/promises";
import { imageToJpeg } from "./imageConvert";

export interface CropRect {
    x: number;
    y: number;
    w: number;
    h: number;
}
export interface Shown {
    abs: string;
    rotation: number;
    crop: CropRect | null;
}

/** A photo squashed to w × h, RGB. sharp can't read HEIC or BMP, among
 *  others: those through a JPEG first. */
export async function photoPixels(job: Shown, w: number, h: number, tmpKey: string): Promise<Buffer> {
    try {
        return await photo(job.abs, job, w, h);
    } catch {
        const tmp = join(tmpdir(), `media-ranker-model-${process.pid}-${tmpKey}.jpg`);
        try {
            await imageToJpeg(job.abs, tmp, 1600);
            return await photo(tmp, job, w, h);
        } finally {
            await unlink(tmp).catch(() => {});
        }
    }
}

async function photo(src: string, job: Shown, w: number, h: number): Promise<Buffer> {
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
    return img.resize(w, h, { fit: "fill", kernel: "cubic" }).removeAlpha().raw().toBuffer();
}

/** ffmpeg filters for the crop and turns (as main/edit.ts draws them). */
export function filters(job: Shown): string[] {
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
