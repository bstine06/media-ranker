import { describe, expect, it } from "vitest";
import { execFileSync } from "child_process";
import { existsSync, mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { ffmpegBin } from "../src/main/imageConvert";
import { clipInfo, clipPathOf, contentIdFromTiff, pairsAmong, photoContentId } from "../src/main/livePhoto";
import { findSidecars } from "../src/main/sidecars";

// Live Photos: a photo and a short .mov of the same name are one file. Apple's
// content identifier decides where both halves have one.

const dir = () => mkdtempSync(path.join(tmpdir(), "sift-live-"));
/** These need the bundled ffmpeg (npm install fetches it; if it failed,
 *  `node node_modules/ffmpeg-static/install.js`). */
const withFfmpeg = it.skipIf(!existsSync(ffmpegBin()));

/** A TIFF (EXIF) block whose Apple maker note carries `id` (big-endian). */
function tiffWithId(id: string): Buffer {
    const idBytes = Buffer.from(`${id}\0`, "latin1");
    const mnIfd = Buffer.alloc(2 + 12 + 4);
    mnIfd.writeUInt16BE(1, 0);
    mnIfd.writeUInt16BE(0x0011, 2);
    mnIfd.writeUInt16BE(2, 4);
    mnIfd.writeUInt32BE(idBytes.length, 6);
    mnIfd.writeUInt32BE(14 + mnIfd.length, 10); // from the maker note's start
    const maker = Buffer.concat([Buffer.from("Apple iOS\0", "latin1"), Buffer.from([0, 1]), Buffer.from("MM"), mnIfd, idBytes]);
    const t = Buffer.alloc(44);
    t.write("MM", 0, "latin1");
    t.writeUInt16BE(42, 2);
    t.writeUInt32BE(8, 4);
    t.writeUInt16BE(1, 8); // IFD0: the EXIF pointer
    t.writeUInt16BE(0x8769, 10);
    t.writeUInt16BE(4, 12);
    t.writeUInt32BE(1, 14);
    t.writeUInt32BE(26, 18);
    t.writeUInt16BE(1, 26); // EXIF IFD: the maker note
    t.writeUInt16BE(0x927c, 28);
    t.writeUInt16BE(7, 30);
    t.writeUInt32BE(maker.length, 32);
    t.writeUInt32BE(44, 36);
    return Buffer.concat([t, maker]);
}

/** A (fake) JPEG with that EXIF. */
function jpegWithId(file: string, id: string | null): void {
    const tiff = id ? tiffWithId(id) : null;
    const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
    if (tiff) {
        const len = Buffer.alloc(2);
        len.writeUInt16BE(2 + 6 + tiff.length);
        parts.push(Buffer.from([0xff, 0xe1]), len, Buffer.from("Exif\0\0", "latin1"), tiff);
    }
    parts.push(Buffer.from([0xff, 0xda, 0, 2, 0xff, 0xd9]));
    writeFileSync(file, Buffer.concat(parts));
}

/** A real .mov of `seconds`, with Apple's identifier if given. */
function mov(file: string, seconds: number, id: string | null = null): void {
    const meta = id ? ["-metadata", `com.apple.quicktime.content.identifier=${id}`, "-movflags", "use_metadata_tags"] : [];
    execFileSync(ffmpegBin(), [
        "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=black:s=16x16:d=${seconds}`,
        ...meta, "-y", file,
    ]);
}

describe("identifiers", () => {
    it("reads the photo's identifier from its Apple maker note", async () => {
        expect(contentIdFromTiff(tiffWithId("ABC-123"))).toBe("ABC-123");
        const d = dir();
        jpegWithId(path.join(d, "IMG_1.JPG"), "8F2E-ID");
        jpegWithId(path.join(d, "IMG_2.JPG"), null);
        expect(await photoContentId(path.join(d, "IMG_1.JPG"))).toBe("8F2E-ID");
        expect(await photoContentId(path.join(d, "IMG_2.JPG"))).toBeNull();
    });

    withFfmpeg("reads the clip's length and identifier", async () => {
        const d = dir();
        mov(path.join(d, "a.mov"), 2, "8F2E-ID");
        const info = await clipInfo(path.join(d, "a.mov"));
        expect(info.id).toBe("8F2E-ID");
        expect(info.seconds).toBeGreaterThan(1.5);
        expect(info.seconds).toBeLessThan(2.5);
    });
});

describe("pairs", () => {
    withFfmpeg("same name, short clip, no identifiers: a pair (any letter case)", async () => {
        const d = dir();
        jpegWithId(path.join(d, "IMG_1.JPG"), null);
        mov(path.join(d, "img_1.MOV"), 2);
        expect(await pairsAmong(d, ["IMG_1.JPG", "img_1.MOV"])).toEqual(new Map([["IMG_1.JPG", "img_1.MOV"]]));
    });

    withFfmpeg("a long video sharing a photo's name, no identifiers: not a pair", async () => {
        const d = dir();
        jpegWithId(path.join(d, "trip.jpg"), null);
        mov(path.join(d, "trip.mov"), 8);
        expect((await pairsAmong(d, ["trip.jpg", "trip.mov"])).size).toBe(0);
    });

    withFfmpeg("identifiers on both: the same pairs them, whatever the length", async () => {
        const d = dir();
        jpegWithId(path.join(d, "IMG_3.JPG"), "SAME");
        mov(path.join(d, "IMG_3.MOV"), 8, "same");
        expect((await pairsAmong(d, ["IMG_3.JPG", "IMG_3.MOV"])).size).toBe(1);
    });

    withFfmpeg("different identifiers: never a pair, even a short clip", async () => {
        const d = dir();
        jpegWithId(path.join(d, "IMG_4.JPG"), "ONE");
        mov(path.join(d, "IMG_4.MOV"), 2, "TWO");
        expect((await pairsAmong(d, ["IMG_4.JPG", "IMG_4.MOV"])).size).toBe(0);
    });

    it("the clip's path, from the photo's and the extension kept", () => {
        expect(clipPathOf("/lib/cats/IMG_1 (2).HEIC", ".MOV")).toBe("/lib/cats/IMG_1 (2).MOV");
    });
});

describe("the clip travels like a sidecar", () => {
    it("with the photo's live_ext: the clip goes, and the .aae with it", async () => {
        const d = dir();
        for (const n of ["IMG_5.HEIC", "IMG_5.MOV", "IMG_5.AAE"]) writeFileSync(path.join(d, n), "");
        const cars = (await findSidecars(path.join(d, "IMG_5.HEIC"), new Set(), ".MOV")).map((c) => path.basename(c.path)).sort();
        expect(cars).toEqual(["IMG_5.AAE", "IMG_5.MOV"]);
    });

    it("without it (not a pair): the .mov is its own file and the .aae stays with it", async () => {
        const d = dir();
        for (const n of ["IMG_6.HEIC", "IMG_6.MOV", "IMG_6.AAE"]) writeFileSync(path.join(d, n), "");
        expect(await findSidecars(path.join(d, "IMG_6.HEIC"))).toEqual([]);
    });
});
