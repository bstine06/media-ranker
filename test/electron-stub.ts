// Stands in for "electron" in tests (see vitest.config.ts): no windows, no
// Trash. Add to it when code under test needs more.
export const BrowserWindow = { getAllWindows: (): never[] => [] };
export const shell = { trashItem: async (_p: string): Promise<void> => {} };
export const app = {
    getPath: (_name: string): string => "/tmp",
    isPackaged: false,
};
export default { BrowserWindow, shell, app };
