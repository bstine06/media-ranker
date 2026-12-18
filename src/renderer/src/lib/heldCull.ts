// Cull first (main/held.ts): starting a folder's cull of its held files
// from anywhere (Browse's banner, the Cull view's list). Cull listens and
// opens it; the caller switches to Cull.

export const HELD_CULL_EVENT = "sift:held-cull";

export function startHeldCull(folder: string): void {
    window.dispatchEvent(new CustomEvent(HELD_CULL_EVENT, { detail: { folder } }));
}
