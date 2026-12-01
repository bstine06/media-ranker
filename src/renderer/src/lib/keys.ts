// The keyboard scheme, in one place: every view takes its keys from here (by
// where they are on the keyboard, so it holds on any layout). The left hand
// rests on Q W E / A S D; the right is on the mouse.
//   W A S D     Compare: move the lens; Space acts on the file it's on
//   Q / W / E   a pass: back / skip / no. The file view, Exports: Q previous,
//               E next. Sweep: Q / E direction, W next lane
//   1 / 2 / 3   the focused video: back, play / pause, forward (also ← P →);
//               hold 4: fast-forward (lib/fastForward)
//   R rotate    F full screen    G file view    K pin in Compare
//   X audio     H hide (the tag pointer; Compare's info)
// Space, Tab / Shift+Tab, T, ` and H belong to the tag pointer everywhere it is
// (contexts/TagPointerContext). Compare has no pointer: there Space drops or
// picks the focused file, and Tab brings back the last dropped.

/** Held or pressed: the physical key (KeyboardEvent.code). */
export const KEYS = {
    back: "KeyQ",
    /** A pass: skip. Sweep: the next lane. */
    middle: "KeyW",
    next: "KeyE",
    scrubBack: "Digit1",
    playPause: "Digit2",
    scrubForward: "Digit3",
    fastForward: "Digit4",
    rotate: "KeyR",
    fullscreen: "KeyF",
} as const;
/** The same on the arrows and P, for the other hand. */
export const isScrubBack = (code: string): boolean => code === KEYS.scrubBack || code === "ArrowLeft";
export const isScrubForward = (code: string): boolean => code === KEYS.scrubForward || code === "ArrowRight";
export const isPlayPause = (code: string): boolean => code === KEYS.playPause || code === "KeyP";
/** Every key that plays a video. */
export const isVideoKey = (code: string): boolean =>
    isScrubBack(code) || isScrubForward(code) || isPlayPause(code) || code === KEYS.fastForward;

export type Direction = "left" | "right" | "up" | "down";
const MOVE_KEYS: Record<string, Direction> = { KeyA: "left", KeyD: "right", KeyW: "up", KeyS: "down" };
/** Compare: which way a key moves the lens, if it does. */
export const moveKey = (code: string): Direction | undefined => MOVE_KEYS[code];

/** True while the user is typing somewhere keys should be left alone. A
 *  dropdown doesn't count: once picked from, keys go back to the viewer. */
export function isTyping(): boolean {
    const el = document.activeElement as HTMLElement | null;
    return (
        (el instanceof HTMLInputElement &&
            !["checkbox", "radio", "range", "button", "submit"].includes(el.type)) ||
        el?.tagName === "TEXTAREA" ||
        !!el?.isContentEditable
    );
}

/**
 * Space and Tab belong to the viewer's hotkeys, not the page: without this,
 * Space re-clicks whatever button was clicked last (a quick tag chip) and
 * Tab walks focus around the page. Returns a cleanup.
 */
export function claimSpaceAndTab(): () => void {
    const onKey = (e: KeyboardEvent) => {
        if (e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
        if (e.code === "Space" || e.code === "Tab") {
            e.preventDefault();
            // A focused dropdown would open on Space: let go of it.
            const el = document.activeElement;
            if (el instanceof HTMLSelectElement) el.blur();
        }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    return () => {
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("keyup", onKey, true);
    };
}
