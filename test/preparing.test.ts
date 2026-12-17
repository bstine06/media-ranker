import { describe, expect, it } from "vitest";
import { getPreparing, preparing } from "../src/main/preparing";

// The sidebar's "Preparing" line: done of total for one stretch of work,
// back to 0 of 0 once none are under way, failures counted as done.

describe("preparing", () => {
    it("counts a stretch of copies and resets when all are done", async () => {
        let finishA!: () => void;
        let failB!: (e: Error) => void;
        const a = preparing(new Promise<void>((r) => (finishA = r)));
        const b = preparing(new Promise<void>((_, rej) => (failB = rej)));
        expect(getPreparing()).toEqual({ done: 0, total: 2 });
        finishA();
        await a;
        expect(getPreparing()).toEqual({ done: 1, total: 2 });
        failB(new Error("no"));
        await expect(b).rejects.toThrow("no");
        expect(getPreparing()).toEqual({ done: 0, total: 0 });
    });

    it("passes the work's result through", async () => {
        await expect(preparing(Promise.resolve("copy.jpg"))).resolves.toBe("copy.jpg");
        expect(getPreparing()).toEqual({ done: 0, total: 0 });
    });
});
