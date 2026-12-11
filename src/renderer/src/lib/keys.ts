// The keyboard scheme, in one place: every view takes its keys from here (by
// where they are on the keyboard, so it holds on any layout). The left hand
// rests on Q W E / A S D; the right is on the mouse.
//   Q / E       Compare: move the lens; Space picks the file it's on
//   Q / W / E   a pass: back / skip / no. The file view, Exports: Q previous,
//               E next. Sweep: Q / E held fast reverse / forward, W pause,
//               Tab next lane
//   1 / 2 / 3   the focused video: back, play / pause, forward (also ← P →);
//               hold 4: fast-forward (lib/fastForward)
//   R rotate    F focus (the sidebar away, every view)    G file view
//   C the file view's folder    K pin in Compare
//   X audio     H hide (the top bar; the tag pointer; Compare's info;
//               Sweep's overlay)
//   S heart: "place this one properly" (lib/heart; a click in Sweep too)
//   Tab  a pass: auto-scroll on / off (any other key stops it too)
//   5 / 6  slower / faster: Sweep's lanes, a pass's auto-scroll
// Space, Tab / Shift+Tab, T, ` and H belong to the tag pointer everywhere it is
// (contexts/TagPointerContext). Compare has no pointer: there Space picks,
// and ` zooms every card to fill.

/** Held or pressed: the physical key (KeyboardEvent.code). */
export const KEYS = {
    back: "KeyQ",
    /** A pass: skip. Sweep: pause / go on. */
    middle: "KeyW",
    next: "KeyE",
    /** Sweep: the pointer to the next lane (Shift: the one before). */
    nextLane: "Tab",
    scrubBack: "Digit1",
    playPause: "Digit2",
    scrubForward: "Digit3",
    fastForward: "Digit4",
    /** A pass: auto-scroll on / off. */
    autoScroll: "Tab",
    slower: "Digit5",
    faster: "Digit6",
    rotate: "KeyR",
    /** Focus: the sidebar (and the undo history) away, in every view
     *  (App); the top bar stays (H hides it). The window's own full screen
     *  is the green button's. */
    focus: "KeyF",
    /** Hide, in every view: the top bar (App), and the view's own extras
     *  (the tag pointer, Compare's info, Sweep's overlay). */
    hide: "KeyH",
    /** The file view: to the file's folder (as clicking it). */
    folder: "KeyC",
    lensLeft: "KeyQ",
    lensRight: "KeyE",
    /** A search result in the file view: "not this" (pressed twice: once
     *  asks, again does it). */
    searchNo: "KeyN",
    /** Queue the file for Compare (the code still says heart). */
    heart: "KeyS",
    /** A Live Photo's clip, played again (file view, Compare). */
    live: "KeyL",
} as const;
/** The same on the arrows and P, for the other hand. */
/** A pass's auto-scroll is running: it takes every key (any key stops
 *  it), so the tag pointer stands aside meanwhile. */
export const passScrolling = { on: false };

export const isScrubBack = (code: string): boolean => code === KEYS.scrubBack || code === "ArrowLeft";
export const isScrubForward = (code: string): boolean => code === KEYS.scrubForward || code === "ArrowRight";
export const isPlayPause = (code: string): boolean => code === KEYS.playPause || code === "KeyP";
/** Every key that plays a video. */
export const isVideoKey = (code: string): boolean =>
    isScrubBack(code) || isScrubForward(code) || isPlayPause(code) || code === KEYS.fastForward;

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
