// Stands in for "electron" in tests (see vitest.config.ts): no windows, no
// Trash. Add to it when code under test needs more.
export const BrowserWindow = { getAllWindows: (): never[] => [] };
export const shell = { trashItem: async (_p: string): Promise<void> => {} };
export const app = {
    getPath: (_name: string): string => "/tmp",
    isPackaged: false,
};
/** IPC handlers registered by the code under test, by channel: a test
 *  calls them as the renderer would (handlers.get("x")!({}, ...args)). */
export const handlers = new Map<string, (event: unknown, ...args: any[]) => unknown>();
export const ipcMain = {
    handle: (channel: string, fn: (event: unknown, ...args: any[]) => unknown): void => {
        handlers.set(channel, fn);
    },
    on: (): void => {},
};
export const dialog = {};
export const clipboard = {};
export const nativeImage = {};
export const powerMonitor = { on: (): void => {} };
export const utilityProcess = {};
export default { BrowserWindow, shell, app, ipcMain, dialog, clipboard, nativeImage, powerMonitor, utilityProcess };
