// The collection selection, as main reads it (db/shared.ts folderScopeSql),
// for lists the renderer narrows itself (Browse).

/** Whether a file (library-relative path) is in the selected collections:
 *  null = every collection, [] = none; "" = Unsorted (files directly in the
 *  library folder). */
export function inSelection(path: string, prefixes: string[] | null): boolean {
    if (prefixes === null) return true;
    return prefixes.some((p) => (p === "" ? !path.includes("/") : path.startsWith(p + "/")));
}
