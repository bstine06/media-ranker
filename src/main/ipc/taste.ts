import { ipcMain } from "electron";
import { getFilteredFiles } from "../elo";
import { setOwnTasteWord } from "../db";
import { getTaste, initTaste, learnTaste, scopeKey } from "../taste";
import { validateFilter } from "../tagFilter";

// Taste (taste.ts): Stats asks for a selection's, and adds phrases to test.

export function registerTasteHandlers(): void {
    initTaste();
    const scoped = (folderPrefixes: string[] | null, filter: unknown) => {
        const f = validateFilter(filter);
        return { scope: scopeKey(folderPrefixes, f), files: getFilteredFiles(folderPrefixes, f) };
    };
    ipcMain.handle("taste:get", (_e, folderPrefixes: string[] | null, filter: unknown) => {
        const { scope, files } = scoped(folderPrefixes, filter);
        return getTaste(scope, files);
    });
    // A phrase added or taken away: learned again, to show what it says.
    ipcMain.handle("taste:own", (_e, text: string, on: boolean, folderPrefixes: string[] | null, filter: unknown) => {
        setOwnTasteWord(String(text), !!on);
        const { scope, files } = scoped(folderPrefixes, filter);
        learnTaste(scope, files, true);
    });
}
