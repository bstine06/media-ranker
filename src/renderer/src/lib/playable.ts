import { useSyncExternalStore } from "react";
import { toThumbnailUrl } from "./media";

// Videos the app can't play as they are, and what plays in their place (see
// main/playableCopy): a copy with its sound re-encoded, then one without
// sound, then nothing (the thumbnail shows). Moved along by players failing;
// shared by every player of the file, by its content hash (the ?v= of its
// URL).

type State = { url: string; stage: "sound" | "silent" } | { stage: "making" | "unplayable" };

const states = new Map<string, State>();
/** Sources that have had their second try. */
const retried = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const set = (hash: string, s: State | null) => {
    if (s) states.set(hash, s);
    else states.delete(hash);
    version++;
    listeners.forEach((l) => l());
};

const hashOf = (url: string): string | null => /[?&]v=([0-9a-f]+)$/i.exec(url)?.[1] ?? null;

let library: string | null = null;
/** Reads the copies a library already has (once per library opened). */
function open(rootPath: string): void {
    if (library === rootPath) return;
    library = rootPath;
    states.clear();
    retried.clear();
    window.api
        .listPlayableCopies()
        .then((list) => {
            if (library !== rootPath) return;
            for (const c of list) {
                if (!states.has(c.hash)) set(c.hash, { url: toThumbnailUrl(c.path), stage: c.stage });
            }
        })
        .catch(() => {});
}

/** The URL that plays for a file's URL. */
export function playableUrl(url: string): string {
    const h = hashOf(url);
    const s = h ? states.get(h) : undefined;
    return s && "url" in s ? s.url : url;
}

/** How the file plays: undefined as it is. Follows changes. */
export function usePlayable(rootPath: string, url: string): State["stage"] | undefined {
    open(rootPath);
    useSyncExternalStore(
        (l) => {
            listeners.add(l);
            return () => listeners.delete(l);
        },
        () => version,
    );
    const h = hashOf(url);
    return h ? states.get(h)?.stage : undefined;
}

/** A player couldn't play `src` for the file at `url`. True: it should try
 *  once more (it may not be the file: many decoders at once can fail). */
export function playbackFailed(url: string, src: string): boolean {
    const hash = hashOf(url);
    if (!hash || src !== playableUrl(url)) return false;
    const s = states.get(hash);
    if (s && !("url" in s)) return false;
    if (!retried.has(src)) {
        retried.add(src);
        return true;
    }
    const at = library;
    const next = !s ? "sound" : s.stage === "sound" ? "silent" : null;
    if (!next) {
        set(hash, { stage: "unplayable" });
        return false;
    }
    void advance(hash, next, at);
    return false;
}

async function advance(hash: string, stage: "sound" | "silent", at: string | null): Promise<void> {
    set(hash, { stage: "making" });
    const res = await window.api.makePlayableCopy(hash, stage).catch(() => null);
    if (library !== at) return;
    if (res === "missing") set(hash, null);
    else if (res) set(hash, { url: toThumbnailUrl(res), stage });
    else if (stage === "sound") await advance(hash, "silent", at);
    else set(hash, { stage: "unplayable" });
}
