import type { DbFile } from "@renderer/shared/types/types";

// Small rules of the file view, kept apart so they can be tested.

/** Q / E in a file view with siblings (Compare: its sides, left to right):
 *  the one next to the file on screen that way, or null at either end (or
 *  when that file has left the list). */
export function siblingOf(list: DbFile[], shownId: number, dir: "up" | "down"): DbFile | null {
    const at = list.findIndex((f) => f.id === shownId);
    if (at < 0) return null;
    return list[at + (dir === "down" ? 1 : -1)] ?? null;
}

/** The folder C (or a click on it) goes to: the collection by name, or null
 *  for Unsorted (the file sits directly in the library folder). */
export function folderOf(path: string): string | null {
    return path.includes("/") ? path.split("/")[0] : null;
}
