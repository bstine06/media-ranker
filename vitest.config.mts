import { defineConfig } from "vitest/config";
import path from "path";

// Tests for the main process's logic, against a throwaway library each, and
// (test/renderer) for the screen side's plain logic, no React or window.
// They run inside Electron as Node (npm test): better-sqlite3 is built for
// Electron, not for the shell's Node.
export default defineConfig({
    resolve: {
        alias: {
            // No windows in tests: what undo etc. use of Electron, as no-ops.
            electron: path.resolve(__dirname, "test/electron-stub.ts"),
            "@main": path.resolve(__dirname, "src/main"),
            "@renderer": path.resolve(__dirname, "src/renderer/src"),
        },
    },
    test: {
        include: ["test/**/*.test.ts"],
        environment: "node",
        pool: "forks",
    },
});
