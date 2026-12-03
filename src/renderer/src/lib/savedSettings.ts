import type { SortMode, ViewMode } from "@renderer/browse/types/browserTypes";

export type SortDirection = "up" | "down";
/** Sweep pass: the order files come in (Browse's sorts, or shuffled). */
export type PassOrder = SortMode | "shuffled";

/**
 * Every saved setting's starting value, from what config.json holds:
 * anything missing or malformed falls back to the default. Each key is saved
 * back to config.json under the same name (SettingsContext saves the whole
 * object), so renaming one loses what people had set. A new setting is a
 * line here, a field in SettingsContext's Settings, and its setter there.
 */
export function readSettings(saved: Record<string, unknown>) {
    const savedBool = (key: string, fallback: boolean): boolean =>
        typeof saved[key] === "boolean" ? (saved[key] as boolean) : fallback;
    const savedNum = (key: string, fallback: number, min: number, max: number): number => {
        const v = saved[key];
        return typeof v === "number" && v >= min && v <= max ? v : fallback;
    };
    const savedOneOf = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
        const v = saved[key];
        return allowed.includes(v as T) ? (v as T) : fallback;
    };

    return {
        hoverPreviewEnabled: savedBool("hoverPreviewEnabled", true),
        volume: savedNum("volume", 100, 0, 100),
        tileSize: savedNum("tileSize", 200, 100, 300),
        showTagCategoryNames: savedBool("showTagCategoryNames", true),
        pauseWhenUnfocused: savedBool("pauseWhenUnfocused", true),
        alwaysShowUnsorted: savedBool("alwaysShowUnsorted", false),
        showHistory: savedBool("showHistory", false),
        showLibraryRank: savedBool("showLibraryRank", true),
        compareBothAudio: savedBool("compareBothAudio", false),
        compareUnsettled: savedBool("compareUnsettled", false),
        sweepAllAudio: savedBool("sweepAllAudio", false),
        sweepSkipAnswered: savedBool("sweepSkipAnswered", true),
        passFfFactor: savedNum("passFfFactor", 2, 2, 10),
        // (Any time saved by the slider it used to be counts as on.)
        compareTransition: savedNum("compareTransition", 800, 0, 1000) > 0 ? 800 : 0,
        compareInfo: savedBool("compareInfo", true),
        compareCount: savedNum("compareCount", 2, 2, 8) > 2 ? 3 : 2,
        browseSortMode: savedOneOf<SortMode>(
            "browseSortMode",
            ["alphabetical", "rank", "fileSize", "added", "compared"],
            "alphabetical",
        ),
        browseSortDirection: savedOneOf<SortDirection>("browseSortDirection", ["up", "down"], "down"),
        browseViewMode: savedOneOf<ViewMode>("browseViewMode", ["grid", "rows"], "grid"),
        sweepTagId: typeof saved.sweepTagId === "number" ? (saved.sweepTagId as number) : (null as number | null),
        sweepSpeed: savedNum("sweepSpeed", 90, 20, 1000),
        sweepVarispeed: savedBool("sweepVarispeed", false),
        sweepScrubHold: savedBool("sweepScrubHold", false),
        sweepAllLanes: savedBool("sweepAllLanes", false),
        coverageScope: savedOneOf<"library" | "selection">("coverageScope", ["library", "selection"], "library"),
        passOrder: savedOneOf<PassOrder>(
            "passOrder",
            ["alphabetical", "rank", "fileSize", "added", "compared", "shuffled"],
            "alphabetical",
        ),
        passDirection: savedOneOf<SortDirection>("passDirection", ["up", "down"], "down"),
        sidebarWidth: savedNum("sidebarWidth", 208, 208, 400),
        tagPanelWidth: savedNum("tagPanelWidth", 288, 200, 600),
    };
}

export type SettingsValues = ReturnType<typeof readSettings>;
