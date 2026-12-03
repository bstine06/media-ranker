import { ipcMain } from "electron";
import { getDb } from "../db";
import { validateFilter } from "../tagFilter";
import {
    countFilter,
    createFeed,
    deleteFeed,
    feedsUsing,
    getFeedHistory,
    listFeeds,
    pushFeedHistory,
    renameFeed,
    updateFeedTree,
} from "../feeds";
import { record } from "../undo";
import { quote } from "./context";

// Saved tag filters (feeds) and recently used filters.

export function registerFeedsHandlers(): void {
    ipcMain.handle("feeds:list", () => listFeeds());
    const feedLabel = (id: number) => {
        const row = getDb().prepare(`SELECT name FROM feeds WHERE id = ?`).get(id) as { name: string } | undefined;
        return row ? quote(row.name) : "a feed";
    };
    ipcMain.handle("feeds:create", (_event, name: string, tree: unknown) =>
        record(`Saved feed ${quote(name.trim())}`, () => createFeed(name, tree)),
    );
    ipcMain.handle("feeds:update", (_event, id: number, tree: unknown) =>
        record(`Updated feed ${feedLabel(id)}`, () => updateFeedTree(id, tree)),
    );
    ipcMain.handle("feeds:rename", (_event, id: number, name: string) => {
        const before = feedLabel(id);
        return record(`Renamed feed ${before} to ${quote(name.trim())}`, () => renameFeed(id, name));
    });
    ipcMain.handle("feeds:delete", (_event, id: number) =>
        record(`Deleted feed ${feedLabel(id)}`, () => deleteFeed(id)),
    );
    ipcMain.handle("feeds:history", () => getFeedHistory());
    ipcMain.handle(
        "feeds:push-history",
        (_event, entry: { feedId: number } | { tree: unknown }) => pushFeedHistory(entry),
    );
    ipcMain.handle(
        "feeds:using",
        (_event, ref: { tagId: number } | { categoryId: number }) => feedsUsing(ref),
    );
    ipcMain.handle(
        "feeds:count",
        (_event, filter: unknown, folderPrefixes: string[] | null) =>
            countFilter(validateFilter(filter), folderPrefixes),
    );
}
