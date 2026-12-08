// main/loudness.ts
// The built-in Loudness measurer (measurers.ts): a video's integrated
// loudness (LUFS, EBU R128) from the ffmpeg that ships with the app. The
// players use it to turn quiet files up and loud ones down to one level
// (the renderer's lib/loudness), and filters can search by it. A video
// with no sound, or one ffmpeg can't read: null (played at its own level).

import { type ChildProcess, execFile } from "child_process";
import { ffmpegBin } from "./imageConvert";

let child: ChildProcess | null = null;

/** The integrated loudness in ffmpeg's ebur128 summary; null: no sound. */
export function parseLoudness(stderr: string): number | null {
    const summary = stderr.lastIndexOf("Integrated loudness:");
    if (summary < 0) return null;
    const m = /I:\s+(-?[\d.]+|-inf)\s+LUFS/.exec(stderr.slice(summary));
    if (!m || m[1] === "-inf") return null;
    const v = Number(m[1]);
    return Number.isFinite(v) ? v : null;
}

export function measureLoudness(abs: string): Promise<number | null> {
    return new Promise((resolve) => {
        // -map 0:a:0: the first sound track only (none: an error, so null).
        const args = ["-hide_banner", "-nostats", "-i", abs, "-map", "0:a:0", "-af", "ebur128=framelog=quiet", "-f", "null", "-"];
        child = execFile(ffmpegBin(), args, { maxBuffer: 8 * 1024 * 1024, timeout: 10 * 60_000 }, (_err, _out, stderr) => {
            child = null;
            resolve(parseLoudness(String(stderr)));
        });
    });
}

/** Stops a measurement under way (switched off). */
export function stopLoudness(): void {
    child?.kill();
}
