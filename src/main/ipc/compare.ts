import { ipcMain } from "electron";
import { backupBeforeReset, countPicks, getLibraryRanks, resetAllScores } from "../db";
import { type PickOptions, type PoolFilter, getSet, recordPick, refitSet } from "../elo";
import { record } from "../undo";
import { getCollectionRanks, getSettleStats, picksChanged } from "../scores";
import { fileLabel, library, pool, ranksChanged } from "./context";

// Compare: the sets to show, recording picks, scores and stats.

export function registerCompareHandlers(): void {
    ipcMain.handle(
        "get-set",
        (_event, from: PoolFilter, size: number, options: PickOptions, include: number[], pin: number | null) =>
            getSet(pool(from), size, options, include, pin),
    );

    ipcMain.handle(
        "refit-set",
        (_event, ids: (number | null)[], from: PoolFilter, fixed: number[], unsettled: boolean) =>
            refitSet(ids, pool(from), fixed, unsettled),
    );

    ipcMain.handle("record-pick", (_event, order: number[], from?: PoolFilter) =>
        ranksChanged(
            record(
                `Picked ${fileLabel(order[0])} over ${order.slice(1).map(fileLabel).join(" and ")}`,
                () => recordPick(order, from ? pool(from) : undefined),
                { kind: "compare", order },
            ),
        ),
    );

    // tag manager    // tag manager

    ipcMain.handle("count-picks", () => countPicks());
    // All scores back to the start: one undo step, and a backup of the
    // database first. Without the backup, it isn't done.
    ipcMain.handle("reset-all-scores", () => {
        if (!library.rootPath || !backupBeforeReset(library.rootPath)) return false;
        record("Reset all scores", () => resetAllScores());
        picksChanged();
        ranksChanged(undefined);
        return true;
    });
    ipcMain.handle("get-settle-stats", () => getSettleStats());
    ipcMain.handle("get-collection-ranks", () => getCollectionRanks());
    ipcMain.handle("get-library-ranks", () => getLibraryRanks());
}
