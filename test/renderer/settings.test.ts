import { describe, expect, it } from "vitest";
import { readSettings } from "@renderer/lib/savedSettings";

// Saved settings (config.json) as the app reads them at startup. The whole
// object is saved back under the same keys, so these also guard what's on
// people's disks.

describe("saved settings", () => {
    it("nothing saved: every default", () => {
        expect(readSettings({})).toEqual({
            hoverPreviewEnabled: true,
            volume: 100,
            tileSize: 200,
            showTagCategoryNames: true,
            pauseWhenUnfocused: true,
            normalizeLoudness: true,
            alwaysShowUnsorted: false,
            showHistory: false,
            showLibraryRank: true,
            compareBothAudio: false,
            compareTop: false,
            compareBottom: false,
            compareTopSize: { unit: "percent", value: 10 },
            compareBottomSize: { unit: "percent", value: 10 },
            sweepAllAudio: false,
            sweepSkipAnswered: true,
            passFfFactor: 2,
            cullSize: { unit: "percent", value: 10 },
            compareTransition: 800,
            compareInfo: true,
            compareCount: 2,
            browseSortMode: "alphabetical",
            browseSortDirection: "down",
            browseViewMode: "grid",
            sweepTagId: null,
            sweepSpeed: 90,
            passScrollSpeed: 600,
            doubtLevel: "normal",
            sweepVarispeed: false,
            sweepScrubHold: false,
            sweepAllLanes: false,
            coverageScope: "library",
            passOrder: "alphabetical",
            passDirection: "down",
            measurersOn: [],
            sidebarWidth: 208,
            tagPanelWidth: 288,
        });
    });

    it("what's saved reads back the same", () => {
        const set = {
            ...readSettings({}),
            hoverPreviewEnabled: false,
            volume: 35,
            tileSize: 260,
            compareTransition: 0,
            compareCount: 3,
            browseSortMode: "rank",
            browseSortDirection: "up",
            browseViewMode: "rows",
            sweepTagId: 42,
            sweepSpeed: 300,
            coverageScope: "selection",
            passOrder: "shuffled",
            sidebarWidth: 320,
            tagPanelWidth: 500,
            compareTop: true,
            compareBottomSize: { unit: "files", value: 200 },
        };
        expect(readSettings(JSON.parse(JSON.stringify(set)))).toEqual(set);
    });

    it("malformed or out of range: the default", () => {
        const s = readSettings({
            hoverPreviewEnabled: "yes",
            volume: 150,
            tileSize: 50,
            passFfFactor: 11,
            browseSortMode: "bogus",
            browseViewMode: 3,
            sweepTagId: "7",
            sweepSpeed: 5,
            sidebarWidth: 100,
            tagPanelWidth: 9000,
        });
        expect(s.hoverPreviewEnabled).toBe(true);
        expect(s.volume).toBe(100);
        expect(s.tileSize).toBe(200);
        expect(s.passFfFactor).toBe(2);
        expect(s.browseSortMode).toBe("alphabetical");
        expect(s.browseViewMode).toBe("grid");
        expect(s.sweepTagId).toBeNull();
        expect(s.sweepSpeed).toBe(90);
        expect(s.passScrollSpeed).toBe(600);
        expect(s.doubtLevel).toBe("normal");
        expect(s.sidebarWidth).toBe(208);
        expect(s.tagPanelWidth).toBe(288);
    });

    it("top / bottom sizes: a % up to 50, or a whole number of files", () => {
        const fallback = { unit: "percent", value: 10 };
        const read = (v: unknown) => readSettings({ compareTopSize: v }).compareTopSize;
        expect(read({ unit: "percent", value: 50 })).toEqual({ unit: "percent", value: 50 });
        expect(read({ unit: "percent", value: 2.5 })).toEqual({ unit: "percent", value: 2.5 });
        expect(read({ unit: "percent", value: 51 })).toEqual(fallback);
        expect(read({ unit: "percent", value: 0 })).toEqual(fallback);
        expect(read({ unit: "files", value: 1200 })).toEqual({ unit: "files", value: 1200 });
        expect(read({ unit: "files", value: 1.5 })).toEqual(fallback);
        expect(read({ unit: "files", value: 0 })).toEqual(fallback);
        expect(read({ unit: "rows", value: 5 })).toEqual(fallback);
        expect(read(10)).toEqual(fallback);
    });

    it("old saved values: any transition time counts as on, any count above 2 as 3", () => {
        expect(readSettings({ compareTransition: 350 }).compareTransition).toBe(800);
        expect(readSettings({ compareTransition: 0 }).compareTransition).toBe(0);
        expect(readSettings({ compareCount: 6 }).compareCount).toBe(3);
        expect(readSettings({ compareCount: 2 }).compareCount).toBe(2);
    });

    it("keys no longer used are dropped, not carried along", () => {
        const s = readSettings({ sweepRandom: true, coverageSeconds: 10 }) as Record<string, unknown>;
        expect("sweepRandom" in s).toBe(false);
        expect("coverageSeconds" in s).toBe(false);
    });
});
