import { dropRoute } from "./audioMix";

// Letting go of a video once its element is gone. Taking it off the page
// isn't enough: its player lives until the element is collected, and the
// mixer's route can keep it from ever being. Chromium allows about 1,000
// players; past that every new video, in every view, stays black until a
// restart. So the player is dropped by hand.

const owners = new WeakMap<HTMLVideoElement, number>();

/** Call while an element is in use (in a layout effect, returning what
 *  this returns). Released only once nothing holds it: strict mode's
 *  unmount and remount, and a new version's hand-off, take it again first. */
export function holdVideo(el: HTMLVideoElement): () => void {
    owners.set(el, (owners.get(el) ?? 0) + 1);
    return () => {
        owners.set(el, (owners.get(el) ?? 1) - 1);
        setTimeout(() => {
            if ((owners.get(el) ?? 0) > 0) return;
            el.pause();
            el.removeAttribute("src");
            el.load();
            dropRoute(el);
        }, 0);
    };
}
