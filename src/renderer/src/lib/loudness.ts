// Loudness normalization: each video's measured loudness (main/loudness.ts)
// as a gain that brings it to one level, applied by the mixer
// (lib/audioMix). One fixed gain per file: its sound isn't changed, only
// how loud it plays. Files not measured yet play at their own level.

import { useSyncExternalStore } from "react";
import type { LoudnessStatus } from "@renderer/shared/types/types";

export { MAX_BOOST_DB, TARGET_LUFS, gainFor } from "./loudnessGain";

let values = new Map<string, number | null>();
let status: LoudnessStatus | null = null;
let version = 0;
const listeners = new Set<() => void>();
const changed = (): void => {
    version++;
    for (const l of listeners) l();
};
const subscribe = (l: () => void): (() => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
};

let started = false;
let loadedRoot: string | null | undefined;

function reload(): void {
    window.api
        .loudnessAll()
        .then((all) => {
            values = new Map(Object.entries(all));
            changed();
        })
        .catch(() => {});
}

function onStatus(s: LoudnessStatus): void {
    status = s;
    // Another library: its own values.
    if (s.root !== loadedRoot) {
        loadedRoot = s.root;
        reload();
    }
    changed();
}

/** Listens for measurements (once, at startup). */
export function startLoudness(): void {
    if (started) return;
    started = true;
    window.api.onLoudnessStatus(onStatus);
    window.api.onLoudnessMeasured(({ hash, lufs }) => {
        values.set(hash, lufs);
        changed();
    });
    window.api.loudnessStatus().then(onStatus).catch(() => {});
}

/** A file's loudness: undefined while not measured, null for no sound. */
export function useLoudness(hash: string | null): number | null | undefined {
    useSyncExternalStore(subscribe, () => version);
    return hash ? values.get(hash) : undefined;
}

export function useLoudnessStatus(): LoudnessStatus | null {
    useSyncExternalStore(subscribe, () => version);
    return status;
}
