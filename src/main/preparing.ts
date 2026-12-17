// main/preparing.ts
// Copies made while a view waits for them (small copies for Sweep, display
// copies of pictures Chromium can't read, playable copies of videos that
// won't play): how many are under way, for the sidebar's "Preparing" line.
// Counted per stretch of work: `total` is how many started since the last
// time none were under way, `done` how many of those finished.

import { BrowserWindow } from "electron";

export interface PreparingState {
    done: number;
    total: number;
}

let state: PreparingState = { done: 0, total: 0 };
let timer: NodeJS.Timeout | null = null;

// At most ~8 times a second: Sweep can ask for many at once.
function send(): void {
    if (timer) return;
    timer = setTimeout(() => {
        timer = null;
        BrowserWindow.getAllWindows()[0]?.webContents.send("preparing:status", state);
    }, 120);
}

/** Counts `work` as one file being prepared until it settles. */
export function preparing<T>(work: Promise<T>): Promise<T> {
    state = { ...state, total: state.total + 1 };
    send();
    return work.finally(() => {
        const done = state.done + 1;
        state = done >= state.total ? { done: 0, total: 0 } : { ...state, done };
        send();
    });
}

export const getPreparing = (): PreparingState => state;
