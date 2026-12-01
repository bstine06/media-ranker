/** The slowest a browser plays a video. */
const SLOWEST = 0.0625;

/**
 * Stops a video like a tape machine: it runs down over `ms`, its sound
 * falling with it, then pauses (at its usual speed and pitch again, for when
 * it's next played). Returns a function that ends it at once.
 */
export function tapeStop(video: HTMLVideoElement, ms: number): () => void {
    const rate = video.playbackRate;
    const pitch = video.preservesPitch;
    const t0 = performance.now();
    let raf = 0;
    let over = false;
    const end = (): void => {
        if (over) return;
        over = true;
        cancelAnimationFrame(raf);
        video.pause();
        video.playbackRate = rate;
        video.preservesPitch = pitch;
    };
    video.preservesPitch = false;
    const step = (): void => {
        const next = rate * (1 - (performance.now() - t0) / ms);
        if (next <= SLOWEST) return end();
        video.playbackRate = next;
        raf = requestAnimationFrame(step);
    };
    step();
    return end;
}
