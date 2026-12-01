// The keyboard scheme, in one place: every view takes its keys from here (by
// where they are on the keyboard, so it holds on any layout). The left hand
// rests on Q W E R / A S D F; the right is on the mouse.
//   Q W E R / A S D F   Compare: the files, as they're laid out (gridKey).
//                       Once focuses, again acts (as Space)
//   Q / W / E   a pass: back / skip / no. The file view, Exports: Q previous,
//               E next. Sweep: Q / E direction, W next lane
//   1 / 2 / 3   the focused video: back, play / pause, forward (also ← P →);
//               hold 4: fast-forward (lib/fastForward)
//   T rotate    J full screen    G file view    K pin in Compare
//   X audio     H hide (the tag pointer; Compare's info)
// Space, Tab / Shift+Tab, ` and H belong to the tag pointer everywhere it is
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
    rotate: "KeyT",
    fullscreen: "KeyJ",
} as const;
/** The same on the arrows and P, for the other hand. */
export const isScrubBack = (code: string): boolean => code === KEYS.scrubBack || code === "ArrowLeft";
export const isScrubForward = (code: string): boolean => code === KEYS.scrubForward || code === "ArrowRight";
export const isPlayPause = (code: string): boolean => code === KEYS.playPause || code === "KeyP";
/** Every key that plays a video. */
export const isVideoKey = (code: string): boolean =>
    isScrubBack(code) || isScrubForward(code) || isPlayPause(code) || code === KEYS.fastForward;

const GRID_KEYS = [
    ["KeyQ", "KeyW", "KeyE", "KeyR"],
    ["KeyA", "KeyS", "KeyD", "KeyF"],
];
export const isGridKey = (code: string): boolean => GRID_KEYS.some((row) => row.includes(code));
/** Which of these files (in rows, left to right) a key stands for, if any.
 *  Two rows: one each. One row: either row of keys; of three, the two in the
 *  middle are the middle one, and of two, each half is one. */
export function gridKey(code: string, rows: number[][]): number | null {
    const y = GRID_KEYS.findIndex((row) => row.includes(code));
    if (y < 0) return null;
    const x = GRID_KEYS[y].indexOf(code);
    if (rows.length > 1) return rows[y][x] ?? null;
    const row = rows[0] ?? [];
    const at = row.length === 3 ? [0, 1, 1, 2][x] : row.length === 2 ? x >> 1 : x;
    return row[at] ?? null;
}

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
