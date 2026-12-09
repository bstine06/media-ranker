import { ipcMain } from "electron";
import { validateFilter } from "../tagFilter";
import { commitCurrentFilter, countFilter, getRecentFilters, setCurrentFilter } from "../filters";

// Recently used filters (the one on screen goes in once it's used), and a
// filter's match count.

export function registerFiltersHandlers(): void {
    ipcMain.handle("filters:recent", () => getRecentFilters());
    ipcMain.on("filters:current", (_event, tree: unknown) => setCurrentFilter(tree));
    ipcMain.handle("filters:commit", () => commitCurrentFilter());
    ipcMain.handle(
        "filters:count",
        (_event, filter: unknown, folderPrefixes: string[] | null) =>
            countFilter(validateFilter(filter), folderPrefixes),
    );
}
