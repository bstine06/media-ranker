import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import sharp from "sharp";
import { SMALL_SIDE, dropSmallCopy, getSmallCopy, smallCopyPath } from "../src/main/smallCopy";

// Large pictures get a smaller copy for Sweep's lanes; small ones are
// served as they are.

const lib = () => mkdtempSync(path.join(tmpdir(), "sift-small-"));
const picture = async (root: string, name: string, width: number, height: number): Promise<string> => {
    const file = path.join(root, name);
    await sharp({ create: { width, height, channels: 3, background: "#468" } }).jpeg().toFile(file);
    return file;
};

describe("small copies", () => {
    it("a large picture gets a copy SMALL_SIDE on its long side, in _sift/small", async () => {
        const root = lib();
        const src = await picture(root, "big.jpg", 3000, 2000);
        const out = await getSmallCopy(root, src, "aa11");
        expect(out).toBe(smallCopyPath(root, "aa11"));
        expect(out).toBe(path.join(root, "_sift", "small", "aa11.jpg"));
        const meta = await sharp(out!).metadata();
        expect(meta.width).toBe(SMALL_SIDE);
        expect(meta.height).toBe(Math.round((2000 * SMALL_SIDE) / 3000));
    });

    it("a tall picture is limited by its height", async () => {
        const root = lib();
        const src = await picture(root, "tall.jpg", 1500, 4000);
        const meta = await sharp((await getSmallCopy(root, src, "bb22"))!).metadata();
        expect(meta.height).toBe(SMALL_SIDE);
    });

    it("a picture already small enough gets no copy", async () => {
        const root = lib();
        const src = await picture(root, "small.jpg", 1600, 1200);
        expect(await getSmallCopy(root, src, "cc33")).toBeNull();
        expect(existsSync(smallCopyPath(root, "cc33"))).toBe(false);
    });

    it("asking twice at once makes one copy; a removed file's copy goes", async () => {
        const root = lib();
        const src = await picture(root, "big.jpg", 4000, 3000);
        const [a, b] = await Promise.all([getSmallCopy(root, src, "dd44"), getSmallCopy(root, src, "dd44")]);
        expect(a).toBe(b);
        dropSmallCopy(root, "dd44");
        await new Promise((r) => setTimeout(r, 50));
        expect(existsSync(smallCopyPath(root, "dd44"))).toBe(false);
    });
});
