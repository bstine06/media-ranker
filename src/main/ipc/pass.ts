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
    suggestionCounts,
    suggestionFiles,
    unansweredInFolder,
} from "../pass";
import { fileLabel, tagLabel } from "./context";
import { doubtCounts, doubtFiles, markDoubtChecked } from "../db";
import { DOUBT_BAR, type DoubtLevel } from "../doubtMath";
import { checkTags, tagDoubts, tagMoments, tagsWithDoubts, tagSuggestions, tagsWithSuggestions } from "../model";

// Pass: the files a pass goes through, its noes, the saved run.

export function registerPassHandlers(): void {
    // -- Sweep pass mode
    const passWhich = (w: unknown): PassWhich =>
        w === "all" || w === "recheck" || w === "doubts" || w === "suggested" ? w : "needs-firm";
    const doubtBar = (level: unknown): number => DOUBT_BAR[(level as DoubtLevel) in DOUBT_BAR ? (level as DoubtLevel) : "normal"];
    const passSlot = (s: PassSlot): PassSlot => ({
        tagId: Number(s?.tagId),
        upperId: s?.upperId == null ? null : Number(s.upperId),
    });
    // Doubts (the lower tag's; `level`: Strict, Normal or Loose; `side`:
    // only the yeses or the noes) come in the Model's order, likeliest
    // slip first. Suggestions (`level` too) likeliest yes first.
    ipcMain.handle(
        "get-pass-files",
        (
            _event,
            folderPrefixes: string[] | null,
            filter: unknown,
            slot: PassSlot,
            which: unknown,
            level?: unknown,
            side?: unknown,
        ) => {
            const s = passSlot(slot);
            const w = passWhich(which);
            if (w === "doubts") {
                const half = side === "yes" || side === "no" ? side : undefined;
                return doubtFiles(folderPrefixes, validateFilter(filter), s.tagId, tagDoubts(s.tagId), doubtBar(level), half);
            }
            if (w === "suggested") {
                return suggestionFiles(folderPrefixes, validateFilter(filter), s.tagId, tagSuggestions(s.tagId), doubtBar(level));
            }
            return getPassFiles(folderPrefixes, validateFilter(filter), s, w);
        },
    );
    // Doubted noes and Suggestions: each video's moment (seconds by file).
    ipcMain.handle("get-model-moments", (_event, tagId: unknown, which: unknown) =>
        tagMoments(Number(tagId), which === "suggested" ? "suggested" : "doubts"),
    );
    ipcMain.handle("get-cull-files", (_event, folderPrefixes: string[] | null, filter: unknown) =>
        getCullFiles(folderPrefixes, validateFilter(filter)),
    );
    ipcMain.handle(
        "get-pass-counts",
        (_event, folderPrefixes: string[] | null, filter: unknown, slots: PassSlot[], which: unknown, level?: unknown) => {
            const w = passWhich(which);
            if (w === "doubts") {
                return slots.map(passSlot).map(
                    (s) => doubtFiles(folderPrefixes, validateFilter(filter), s.tagId, tagDoubts(s.tagId), doubtBar(level)).length,
                );
            }
            if (w === "suggested") {
                return slots.map(passSlot).map(
                    (s) =>
                        suggestionFiles(folderPrefixes, validateFilter(filter), s.tagId, tagSuggestions(s.tagId), doubtBar(level))
                            .length,
                );
            }
            return getPassCounts(folderPrefixes, validateFilter(filter), slots.map(passSlot), w);
        },
    );
    // The lobby's Doubts: each tag with doubts still standing in the scope,
    // counted per level. Starts checking tags that need it (in the
    // background; "model:skills" says when there's more).
    ipcMain.handle("pass:doubt-tags", (_event, folderPrefixes: string[] | null, filter: unknown) => {
        checkTags();
        const f = validateFilter(filter);
        return tagsWithDoubts()
            .map((tagId) => ({ tagId, ...doubtCounts(folderPrefixes, f, tagId, tagDoubts(tagId)) }))
            .filter((x) => x.loose > 0);
    });
    // The lobby's Suggestions: each tag with suggested files still
    // unanswered in the scope, counted per level (checks as above).
    ipcMain.handle("pass:suggest-tags", (_event, folderPrefixes: string[] | null, filter: unknown) => {
        checkTags();
        const f = validateFilter(filter);
        return tagsWithSuggestions()
            .map((tagId) => ({ tagId, ...suggestionCounts(folderPrefixes, f, tagId, tagSuggestions(tagId)) }))
            .filter((x) => x.loose > 0);
    });
    // An answer given or kept in a Doubts round: not doubted again.
    ipcMain.handle("pass:doubt-checked", (_event, fileId: number, tagId: number) =>
        markDoubtChecked(Number(fileId), Number(tagId)),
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
