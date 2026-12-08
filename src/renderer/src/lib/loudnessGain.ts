// Loudness normalization's one sum (see lib/loudness): a file's measured
// loudness as the gain that brings it to the target level.

/** The level every video is brought to (Apple's). */
export const TARGET_LUFS = -16;
/** The most a quiet file is turned up (dB): beyond, it's mostly hiss. */
export const MAX_BOOST_DB = 12;
/** Quieter than this there's no real sound to even out: left alone. */
const SILENT_LUFS = -60;

/** The gain (×) for a file of this loudness; 1 when unknown. */
export function gainFor(lufs: number | null | undefined): number {
    if (lufs == null || lufs < SILENT_LUFS) return 1;
    const db = Math.min(TARGET_LUFS - lufs, MAX_BOOST_DB);
    return Math.pow(10, db / 20);
}
