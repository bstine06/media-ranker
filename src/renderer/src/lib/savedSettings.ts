import type { SortMode, ViewMode } from "@renderer/browse/types/browserTypes";
import type { TierSize } from "@renderer/shared/types/types";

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
    // A top / bottom size: a % (up to half the library) or a number of files.
    const savedTier = (key: string, fallback: TierSize): TierSize => {
        const v = saved[key] as Partial<TierSize> | undefined;
        if (!v || typeof v !== "object" || typeof v.value !== "number") return fallback;
        if (v.unit === "percent" && v.value > 0 && v.value <= 50) return { unit: "percent", value: v.value };
        if (v.unit === "files" && v.value >= 1 && Number.isInteger(v.value)) return { unit: "files", value: v.value };
        return fallback;
    };

    return {
        hoverPreviewEnabled: savedBool("hoverPreviewEnabled", true),
        volume: savedNum("volume", 100, 0, 100),
        tileSize: savedNum("tileSize", 200, 100, 300),
        showTagCategoryNames: savedBool("showTagCategoryNames", true),
        pauseWhenUnfocused: savedBool("pauseWhenUnfocused", true),
        // Videos played at one loudness (lib/loudness); measuring runs only while on.
        normalizeLoudness: savedBool("normalizeLoudness", true),
        alwaysShowUnsorted: savedBool("alwaysShowUnsorted", false),
        showHistory: savedBool("showHistory", false),
        showLibraryRank: savedBool("showLibraryRank", true),
        compareBothAudio: savedBool("compareBothAudio", false),
        // Compare's Top / Bottom toggles, and how big each group is.
        compareTop: savedBool("compareTop", false),
        compareBottom: savedBool("compareBottom", false),
        compareTopSize: savedTier("compareTopSize", { unit: "percent", value: 10 }),
        compareBottomSize: savedTier("compareBottomSize", { unit: "percent", value: 10 }),
        sweepAllAudio: savedBool("sweepAllAudio", false),
        sweepSkipAnswered: savedBool("sweepSkipAnswered", true),
        passFfFactor: savedNum("passFfFactor", 2, 2, 10),
        // Pass's cull round: how many of the lowest-ranked files it takes.
        cullSize: savedTier("cullSize", { unit: "percent", value: 10 }),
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
        passScrollSpeed: savedNum("passScrollSpeed", 600, 100, 6000),
        // How sure the Model must be to doubt an answer (Pass's Doubts).
        doubtLevel: savedOneOf<"strict" | "normal" | "loose">("doubtLevel", ["strict", "normal", "loose"], "normal"),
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
        // Measurers switched on (main/measurers.ts), by folder name.
        measurersOn: Array.isArray(saved.measurersOn)
            ? (saved.measurersOn as unknown[]).filter((s): s is string => typeof s === "string")
            : ([] as string[]),
        sidebarWidth: savedNum("sidebarWidth", 208, 208, 400),
        tagPanelWidth: savedNum("tagPanelWidth", 288, 200, 600),
    };
}

export type SettingsValues = ReturnType<typeof readSettings>;
