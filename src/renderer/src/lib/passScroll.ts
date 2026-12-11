// A pass's auto-scroll (Tab, components/PassRun): the lane moves on by
// itself, each file that goes past the middle a no. These are its sums.

/** It eases up to its speed over this long. */
export const SCROLL_RAMP_MS = 1000;
/** Stopping it goes back to the file that was in the middle this long
 *  before (time to react to something going past). */
export const SCROLL_ROLLBACK_MS = 500;
/** 5 / 6 change its speed by this factor, within these limits (px/s). */
export const SCROLL_STEP = 1.15;
export const SCROLL_MIN = 100;
export const SCROLL_MAX = 6000;

/** The share of its speed it's at, this long (ms) after starting: eases
 *  in and out of the climb, 1 from SCROLL_RAMP_MS on. */
export function scrollRamp(elapsed: number): number {
    const x = Math.min(1, Math.max(0, elapsed / SCROLL_RAMP_MS));
    return x * x * (3 - 2 * x);
}

/** 5 (slower) or 6 (faster): the next speed, in steps of 10 px/s. */
export function nextScrollSpeed(speed: number, faster: boolean): number {
    const v = speed * (faster ? SCROLL_STEP : 1 / SCROLL_STEP);
    return Math.round(Math.min(SCROLL_MAX, Math.max(SCROLL_MIN, v)) / 10) * 10;
}

/** A file the scroll went past: when (ms), and the noes it gave. */
export interface PassedFile {
    at: number;
    fileId: number;
    tags: number[];
}

/** Stopping at `now`: the files passed since the one that was in the middle
 *  SCROLL_ROLLBACK_MS before (that one included). The scroll goes back
 *  that many and takes their noes off again. */
export function rolledBack(passed: PassedFile[], now: number): PassedFile[] {
    const since = now - SCROLL_ROLLBACK_MS;
    return passed.filter((x) => x.at > since);
}
