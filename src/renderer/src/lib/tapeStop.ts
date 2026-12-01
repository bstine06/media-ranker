/** The slowest a browser plays a video. */
const SLOWEST = 0.0625;
const FADE_MS = 100;

/**
 * Stops a video like a tape machine: it runs down over `ms`, then pauses
 * (at its usual speed and volume again, for when it's next played). Its sound
 * fades out at once instead of running down too (tiring to hear). Returns a function that ends it at once.
 */
export function tapeStop(video: HTMLVideoElement, ms: number): () => void {
    const rate = video.playbackRate;
    const volume = video.volume;
    const t0 = performance.now();
    let raf = 0;
    let over = false;
    const end = (): void => {
        if (over) return;
        over = true;
        cancelAnimationFrame(raf);
        video.pause();
        video.playbackRate = rate;
        video.volume = volume;
    };
    const step = (): void => {
        const t = performance.now() - t0;
        video.volume = volume * Math.max(0, 1 - t / FADE_MS);
        const next = rate * (1 - t / ms);
        if (next <= SLOWEST) return end();
        video.playbackRate = next;
        raf = requestAnimationFrame(step);
    };
    step();
    return end;
}
