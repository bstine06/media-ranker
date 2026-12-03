// Wheel events (a mouse wheel's clicks, a trackpad's swipes and the momentum
// after them) grouped into gestures: one step per gesture, whichever way.

/** A gesture ends after this long without wheel events (a trackpad's
 *  momentum keeps sending them until it has died down). */
export const QUIET_MS = 220;
/** Pixels scrolled before a gesture counts (a resting finger drifts a little). */
export const THRESHOLD = 10;

/**
 * Feed it each wheel event's main delta (pixels, + = down / content moving
 * left) and time; it answers "down" (next) or "up" (previous) once per
 * gesture, else null.
 */
export function wheelGestures(): (delta: number, now: number) => "up" | "down" | null {
    let acc = 0;
    let fired = false;
    let lastAt = -Infinity;
    let lastMag = 0;
    return (delta, now) => {
        const mag = Math.abs(delta);
        // A new gesture: after a quiet moment, or a fresh push while the
        // last one's momentum is still dying down (a sudden jump).
        if (now - lastAt > QUIET_MS || (fired && mag > 20 && mag > lastMag * 2.5)) {
            acc = 0;
            fired = false;
        }
        lastAt = now;
        lastMag = mag;
        if (fired) return null;
        acc += delta;
        if (Math.abs(acc) < THRESHOLD) return null;
        fired = true;
        return acc > 0 ? "down" : "up";
    };
}
