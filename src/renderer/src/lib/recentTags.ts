// Tags used lately, most recent first: picked in the tag pointer or put on
// a file with the file view's tag box. The box lists them before anything
// is typed. Kept per library (tag ids are a library's own), across restarts.

const MAX = 30;
const key = (rootPath: string): string => `sift.recentTags.${rootPath}`;
const listeners = new Set<() => void>();

export function recentTagIds(rootPath: string | null): number[] {
    if (!rootPath) return [];
    try {
        const ids = JSON.parse(localStorage.getItem(key(rootPath)) ?? "[]");
        return Array.isArray(ids) ? ids.filter((id): id is number => typeof id === "number") : [];
    } catch {
        return [];
    }
}

/** `tagId` was just used: to the front. */
export function noteRecentTag(rootPath: string | null, tagId: number): void {
    if (!rootPath) return;
    const ids = [tagId, ...recentTagIds(rootPath).filter((id) => id !== tagId)].slice(0, MAX);
    try {
        localStorage.setItem(key(rootPath), JSON.stringify(ids));
    } catch {
        // (Storage full or off: the list just doesn't grow.)
    }
    listeners.forEach((fn) => fn());
}

/** Called whenever the list changes; returns the unsubscribe. */
export function onRecentTags(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}
