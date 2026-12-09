import { ipcMain } from "electron";
import { validateFilter } from "../tagFilter";
import { countFilter, getRecentFilters, pushRecentFilter } from "../filters";

// Recently used filters, and the filter builder's live count.

export function registerFiltersHandlers(): void {
    ipcMain.handle("filters:recent", () => getRecentFilters());
    ipcMain.handle("filters:push-recent", (_event, tree: unknown) => pushRecentFilter(tree));
    ipcMain.handle(
        "filters:count",
        (_event, filter: unknown, folderPrefixes: string[] | null) =>
            countFilter(validateFilter(filter), folderPrefixes),
    );
}
