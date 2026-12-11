import { ipcMain } from "electron";
import { validateFilter } from "../tagFilter";
import { record } from "../undo";
import {
    type PassSlot,
    type PassWhich,
    clearPassNo,
    clearCullRound,
    clearPassRun,
    findPassPartner,
    loadCullRound,
    saveCullRound,
    getCullFiles,
    getFirmNoes,
    getPassCounts,
    getPassFiles,
    loadPassRun,
    passFolderRuled,
    prunePassList,
    savePassRun,
    setPassNo,
    unansweredInFolder,
} from "../pass";
import { fileLabel, filesLabel, tagLabel } from "./context";

// Pass: the files a pass goes through, its noes, the saved run.

export function registerPassHandlers(): void {
    // -- Sweep pass mode
    const passWhich = (w: unknown): PassWhich => (w === "all" || w === "recheck" ? w : "needs-firm");
    const passSlot = (s: PassSlot): PassSlot => ({
        tagId: Number(s?.tagId),
        upperId: s?.upperId == null ? null : Number(s.upperId),
    });
    ipcMain.handle(
        "get-pass-files",
        (_event, folderPrefixes: string[] | null, filter: unknown, slot: PassSlot, which: unknown) =>
            getPassFiles(folderPrefixes, validateFilter(filter), passSlot(slot), passWhich(which)),
    );
    ipcMain.handle("get-cull-files", (_event, folderPrefixes: string[] | null, filter: unknown) =>
        getCullFiles(folderPrefixes, validateFilter(filter)),
    );
    ipcMain.handle(
        "get-pass-counts",
        (_event, folderPrefixes: string[] | null, filter: unknown, slots: PassSlot[], which: unknown) =>
            getPassCounts(folderPrefixes, validateFilter(filter), slots.map(passSlot), passWhich(which)),
    );
    ipcMain.handle("prune-pass-list", (_event, slot: PassSlot, fileIds: number[], which: unknown) =>
        prunePassList(passSlot(slot), fileIds, passWhich(which)),
    );
    ipcMain.handle("pass-folder-ruled", (_event, slot: PassSlot, fileIds: number[], which: unknown) =>
        passFolderRuled(passSlot(slot), fileIds, passWhich(which)),
    );
    ipcMain.handle(
        "find-pass-partner",
        (_event, folderPrefixes: string[] | null, filter: unknown, tagId: number, candidates: number[]) =>
            findPassPartner(folderPrefixes, validateFilter(filter), Number(tagId), candidates.map(Number)),
    );
    ipcMain.handle("unanswered-in-folder", (_event, folderRelPath: string, tagId: number) =>
        unansweredInFolder(folderRelPath, tagId),
    );
    ipcMain.handle("set-pass-no", (_event, fileId: number, tagId: number) =>
        record(`No for ${tagLabel(tagId)} on ${fileLabel(fileId)} (pass)`, () =>
            setPassNo(fileId, tagId),
            { kind: "pass-no", fileId, tagId },
        ),
    );
    ipcMain.handle("clear-pass-no", (_event, fileId: number, tagId: number) =>
        record(`Took back the pass no for ${tagLabel(tagId)} on ${fileLabel(fileId)}`, () =>
            clearPassNo(fileId, tagId),
        ),
    );
    // A multi card passed (or skipped): one step for its files. The first
    // file stands for it (Pass steps back to the card on undo).
    ipcMain.handle("set-pass-noes", (_event, fileIds: number[], tagId: number) => {
        const ids = Array.isArray(fileIds) ? fileIds.filter((x) => typeof x === "number") : [];
        if (ids.length === 0) return;
        return record(
            `No for ${tagLabel(tagId)} on ${filesLabel(ids)} (pass)`,
            () => {
                for (const id of ids) setPassNo(id, tagId);
            },
            { kind: "pass-no", fileId: ids[0], tagId },
        );
    });
    ipcMain.handle("clear-pass-noes", (_event, fileIds: number[], tagId: number) => {
        const ids = Array.isArray(fileIds) ? fileIds.filter((x) => typeof x === "number") : [];
        if (ids.length === 0) return;
        return record(`Took back the pass noes for ${tagLabel(tagId)} on ${filesLabel(ids)}`, () => {
            for (const id of ids) clearPassNo(id, tagId);
        });
    });
    ipcMain.handle("get-firm-noes", (_event, tagId: number, fileIds: number[]) =>
        getFirmNoes(tagId, fileIds),
    );
    ipcMain.handle("load-pass-run", () => loadPassRun());
    ipcMain.handle("save-pass-run", (_event, state: string) => savePassRun(state));
    ipcMain.handle("clear-pass-run", () => clearPassRun());
    ipcMain.handle("load-cull-round", () => loadCullRound());
    ipcMain.handle("save-cull-round", (_event, state: string) => saveCullRound(state));
    ipcMain.handle("clear-cull-round", () => clearCullRound());
}
