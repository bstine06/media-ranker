import { createContext, useContext, useState, useEffect, useMemo } from "react";
import type { SortMode, ViewMode } from "@renderer/browse/types/browserTypes";
import { readSettings, type PassOrder, type SettingsValues, type SortDirection } from "@renderer/lib/savedSettings";
import { setAway } from "@renderer/lib/audioMix";
import { startLoudness } from "@renderer/lib/loudness";
import type { TierSize } from "@renderer/shared/types/types";

export type { SortDirection };

interface Settings {
    hoverPreviewEnabled: boolean;
    toggleHoverPreview: () => void;
    volume: number;
    handleVolumeChange: (newVolume: number) => void;
    tileSize: number; //200px default
    handleTileSizeChange: (newTileSize: number) => void;
    showTagCategoryNames: boolean;
    toggleShowTagCategoryNames: () => void;
    pauseWhenUnfocused: boolean;
    togglePauseWhenUnfocused: () => void;
    /** Videos play at one loudness (lib/loudness). */
    normalizeLoudness: boolean;
    toggleNormalizeLoudness: () => void;
    /** Measurers switched on (main/measurers.ts), by folder name. */
    measurersOn: string[];
    setMeasurerOn: (id: string, on: boolean) => void;
    alwaysShowUnsorted: boolean;
    toggleAlwaysShowUnsorted: () => void;
    /** The undo history drawer, docked on the right. */
    showHistory: boolean;
    toggleShowHistory: () => void;
    /** Show each file's place in the whole library (#12) wherever it appears. */
    showLibraryRank: boolean;
    toggleShowLibraryRank: () => void;
    /** Compare: play both sides' audio, not just the focused side's. */
    compareBothAudio: boolean;
    /** Compare: settle the top / bottom of the library (main/tiers.ts). */
    compareTop: boolean;
    toggleCompareTop: () => void;
    compareBottom: boolean;
    toggleCompareBottom: () => void;
    /** How big the top / bottom groups are. */
    compareTopSize: TierSize;
    setCompareTopSize: (size: TierSize) => void;
    compareBottomSize: TierSize;
    setCompareBottomSize: (size: TierSize) => void;
    /** Sweep (X): every video on screen heard, not just the pointer's. */
    sweepAllAudio: boolean;
    toggleSweepAllAudio: () => void;
    /** Free sweep skips files with a firm answer for the tag (tagged, hard
     *  no, pass no); off, it shows everything. */
    sweepSkipAnswered: boolean;
    toggleSweepSkipAnswered: () => void;
    /** Pass's cull round: how many of the scope's lowest-ranked files. */
    cullSize: TierSize;
    setCullSize: (size: TierSize) => void;
    /** Pass: how fast holding 4 plays the current video (2–10×). */
    passFfFactor: number;
    /** Compare: how long a pick is shown before the next pair: on (800 ms)
     *  or off (0: straight to the next pair). */
    compareTransition: number;
    toggleCompareTransition: () => void;
    /** Compare (H): the collections and labels show. */
    compareInfo: boolean;
    /** Compare: how many files at once (+ / −). */
    compareCount: number;
    setCompareCount: (n: number) => void;
    toggleCompareInfo: () => void;
    setPassFfFactor: (n: number) => void;
    toggleCompareBothAudio: () => void;
    /** Browse's sort, direction and grid/rows choice, kept between sessions. */
    browseSortMode: SortMode;
    setBrowseSortMode: (mode: SortMode) => void;
    browseSortDirection: SortDirection;
    setBrowseSortDirection: (direction: SortDirection) => void;
    browseViewMode: ViewMode;
    setBrowseViewMode: (mode: ViewMode) => void;
    /** The tag pointer's tag (named for Sweep, which carried it first). */
    sweepTagId: number | null;
    setSweepTagId: (id: number | null) => void;
    /** Strip scroll speed, px per second. */
    sweepSpeed: number;
    setSweepSpeed: (speed: number) => void;
    /** A pass's auto-scroll (Tab) top speed, px per second. */
    passScrollSpeed: number;
    setPassScrollSpeed: (speed: number) => void;
    /** Pass's Doubts: Strict, Normal or Loose. */
    doubtLevel: "strict" | "normal" | "loose";
    setDoubtLevel: (level: "strict" | "normal" | "loose") => void;
    /** Sweep's extra lanes run slightly faster / slower than the top one. */
    sweepVarispeed: boolean;
    toggleSweepVarispeed: () => void;
    /** Scrubbing in Sweep stops the lanes until 3 (off: they pick up again
     *  1 s after the last scrub). */
    sweepScrubHold: boolean;
    toggleSweepScrubHold: () => void;
    /** Sweep's Q / E (and edge zones) move every lane, not just the
     *  one under the cursor. */
    sweepAllLanes: boolean;
    toggleSweepAllLanes: () => void;
    /** Coverage tab: the whole library, or the current folders + filter. */
    coverageScope: "library" | "selection";
    setCoverageScope: (scope: "library" | "selection") => void;
    /** Sweep pass: the order files come in (Browse's sorts, or shuffled). */
    passOrder: PassOrder;
    setPassOrder: (order: PassOrder) => void;
    passDirection: SortDirection;
    /** The left sidebar's and the file view's tag panel's widths (px),
     *  set by dragging their edges. */
    sidebarWidth: number;
    setSidebarWidth: (px: number) => void;
    tagPanelWidth: number;
    setTagPanelWidth: (px: number) => void;
    setPassDirection: (direction: SortDirection) => void;
}

const SettingsContext = createContext<Settings | null>(null);

// Saved settings (config.json), read once at startup.
const saved: Record<string, unknown> = (() => {
    try {
        return window.api.getSettingsSync() ?? {};
    } catch {
        return {};
    }
})();
type Values = SettingsValues;
const initial = (): Values => readSettings(saved);
type BoolKey = { [K in keyof Values]: Values[K] extends boolean ? K : never }[keyof Values];

function inRange(what: string, n: number, min: number, max: number): number {
    if (n < min || n > max) throw new RangeError(`${what} must be between ${min} and ${max}, got ${n}`);
    return n;
}

export function SettingsProvider({ children }: { children: React.ReactNode }) {
    const [values, setValues] = useState<Values>(initial);

    // Setters: made once, so they never change between renders.
    const setters = useMemo(() => {
        const set =
            <K extends keyof Values>(key: K) =>
            (value: Values[K]) =>
                setValues((v) => ({ ...v, [key]: value }));
        const toggle = (key: BoolKey) => () => setValues((v) => ({ ...v, [key]: !v[key] }));
        return {
            toggleHoverPreview: toggle("hoverPreviewEnabled"),
            handleVolumeChange: (n: number) => set("volume")(inRange("Volume", n, 0, 100)),
            handleTileSizeChange: (n: number) => set("tileSize")(inRange("tileSize", n, 100, 300)),
            toggleShowTagCategoryNames: toggle("showTagCategoryNames"),
            togglePauseWhenUnfocused: toggle("pauseWhenUnfocused"),
            toggleNormalizeLoudness: toggle("normalizeLoudness"),
            setMeasurerOn: (id: string, on: boolean) =>
                setValues((v) => ({
                    ...v,
                    measurersOn: on
                        ? [...v.measurersOn.filter((x) => x !== id), id]
                        : v.measurersOn.filter((x) => x !== id),
                })),
            toggleAlwaysShowUnsorted: toggle("alwaysShowUnsorted"),
            toggleShowHistory: toggle("showHistory"),
            toggleShowLibraryRank: toggle("showLibraryRank"),
            toggleCompareBothAudio: toggle("compareBothAudio"),
            toggleCompareTop: toggle("compareTop"),
            toggleCompareBottom: toggle("compareBottom"),
            setCompareTopSize: set("compareTopSize"),
            setCompareBottomSize: set("compareBottomSize"),
            toggleSweepAllAudio: toggle("sweepAllAudio"),
            toggleSweepSkipAnswered: toggle("sweepSkipAnswered"),
            setPassFfFactor: set("passFfFactor"),
            setCullSize: set("cullSize"),
            toggleCompareTransition: () =>
                setValues((v) => ({ ...v, compareTransition: v.compareTransition > 0 ? 0 : 800 })),
            toggleCompareInfo: toggle("compareInfo"),
            setCompareCount: set("compareCount"),
            setBrowseSortMode: set("browseSortMode"),
            setBrowseSortDirection: set("browseSortDirection"),
            setBrowseViewMode: set("browseViewMode"),
            setSweepTagId: set("sweepTagId"),
            setSweepSpeed: set("sweepSpeed"),
            setPassScrollSpeed: set("passScrollSpeed"),
            setDoubtLevel: set("doubtLevel"),
            toggleSweepVarispeed: toggle("sweepVarispeed"),
            toggleSweepScrubHold: toggle("sweepScrubHold"),
            toggleSweepAllLanes: toggle("sweepAllLanes"),
            setCoverageScope: set("coverageScope"),
            setPassOrder: set("passOrder"),
            setPassDirection: set("passDirection"),
            setSidebarWidth: set("sidebarWidth"),
            setTagPanelWidth: set("tagPanelWidth"),
        };
    }, []);

    // When the app loses focus (switching apps, dragging a file out into
    // another app), pause every playing video; when it comes back, resume
    // only the ones we paused. Videos the user paused stay paused. Every
    // view the same, lanes included (the setting means what it says). The
    // mixer goes quiet meanwhile too, so nothing is heard in between.
    const { pauseWhenUnfocused } = values;
    useEffect(() => {
        if (!pauseWhenUnfocused) return;
        const pausedByBlur = new Set<HTMLVideoElement>();
        const onBlur = () => {
            setAway(true);
            document.querySelectorAll("video").forEach((v) => {
                if (!v.paused) {
                    pausedByBlur.add(v);
                    v.pause();
                }
            });
        };
        const onFocus = () => {
            setAway(false);
            pausedByBlur.forEach((v) => {
                if (v.isConnected) v.play().catch(() => {});
            });
            pausedByBlur.clear();
        };
        window.addEventListener("blur", onBlur);
        window.addEventListener("focus", onFocus);
        return () => {
            window.removeEventListener("blur", onBlur);
            window.removeEventListener("focus", onFocus);
            // Setting turned off while unfocused: don't strand them paused.
            onFocus();
        };
    }, [pauseWhenUnfocused]);

    // Measurers: main measures with the ones switched on, and with the
    // built-in Loudness while normalization is on.
    const { normalizeLoudness } = values;
    const measurersKey = values.measurersOn.join("\u0000");
    useEffect(() => {
        startLoudness();
        const ids = [...values.measurersOn.filter((id) => id !== "loudness"), ...(normalizeLoudness ? ["loudness"] : [])];
        window.api.measurersSetOn(ids).catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [measurersKey, normalizeLoudness]);

    // Persist (debounced so dragging a slider doesn't write on every step).
    useEffect(() => {
        const t = setTimeout(() => {
            window.api.saveSettings(values).catch(() => {});
        }, 300);
        return () => clearTimeout(t);
    }, [values]);

    const value = useMemo(() => ({ ...values, ...setters }), [values, setters]);
    return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export const useSettings = (): Settings => {
    const settings = useContext(SettingsContext);
    if (!settings) throw new Error("useSettings is used outside SettingsProvider");
    return settings;
};
