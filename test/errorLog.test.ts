import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { trim } from "../src/main/errorLog";

// The error log stays under its size: the oldest entries go, and what's
// kept starts at an entry.

const made: string[] = [];
afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
function logFile(text: string): string {
    const d = mkdtempSync(join(tmpdir(), "sift-errorlog-"));
    made.push(d);
    const file = join(d, "errors.log");
    writeFileSync(file, text);
    return file;
}
const entry = (n: number) => `\n=== entry ${n}\n${"x".repeat(40)}\n`;

describe("error log", () => {
    it("under the limit: left alone", () => {
        const text = entry(1) + entry(2);
        const file = logFile(text);
        trim(file, 1000, 500);
        expect(readFileSync(file, "utf8")).toBe(text);
    });

    it("over the limit: the newest kept, from an entry's start", () => {
        let text = "";
        for (let i = 1; i <= 20; i++) text += entry(i);
        const file = logFile(text);
        trim(file, 500, 200);
        const kept = readFileSync(file, "utf8");
        expect(kept.length).toBeLessThanOrEqual(200);
        expect(kept.startsWith("\n=== entry ")).toBe(true);
        expect(kept).toContain("=== entry 20");
        expect(kept).not.toContain("=== entry 1\n");
    });
});
