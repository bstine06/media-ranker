import { useEffect, useState } from "react";
import type { TierSize, View } from "@renderer/shared/types/types";
import { fmtPercent, tierView, typedTier } from "@renderer/lib/tierSize";
import { useHistoryVersion } from "@renderer/hooks/useHistoryVersion";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useStatus } from "@renderer/contexts/StatusContext";
import { useLoudnessStatus } from "@renderer/lib/loudness";
import { useMeasurers } from "@renderer/lib/measurers";
import ConfirmDialog from "./ConfirmDialog";
import ModelSettings from "./ModelSettings";

// Settings: a view of its own, in tabs (as Tag Manager and Stats). General:
// what holds everywhere. Views: each view's own, under its name. Library:
// rescanning, switching library, and the rows that delete records (last).
// Measurers. Model: its download, reading the library, removing it.

export type SettingsTab = "general" | "views" | "library" | "measurers" | "model";
const TABS: { key: SettingsTab; name: string }[] = [
    { key: "general", name: "General" },
    { key: "views", name: "Views" },
    { key: "library", name: "Library" },
    { key: "measurers", name: "Measurers" },
    { key: "model", name: "Model" },
];

/** Open Settings on a tab from elsewhere (the sidebar's Model lines). */
export const SETTINGS_TAB_EVENT = "sift:settings-tab";
export function openSettingsTab(tab: SettingsTab): void {
    window.dispatchEvent(new CustomEvent(SETTINGS_TAB_EVENT, { detail: { tab } }));
}

export default function SettingsView({
    active,
    setView,
    onRescanLibrary,
    onChangeLibrary,
}: {
    active: boolean;
    setView: (view: View) => void;
    onRescanLibrary: () => void;
    onChangeLibrary: () => void;
}): JSX.Element {
    const [tab, setTab] = useState<SettingsTab>("general");
    useEffect(() => {
        const onTab = (e: Event) => {
            const t = (e as CustomEvent<{ tab: SettingsTab }>).detail?.tab;
            if (t) setTab(t);
        };
        window.addEventListener(SETTINGS_TAB_EVENT, onTab);
        return () => window.removeEventListener(SETTINGS_TAB_EVENT, onTab);
    }, []);
    const {
        hoverPreviewEnabled,
        toggleHoverPreview,
        volume,
        handleVolumeChange,
        tileSize,
        handleTileSizeChange,
        showTagCategoryNames,
        toggleShowTagCategoryNames,
        pauseWhenUnfocused,
        togglePauseWhenUnfocused,
        normalizeLoudness,
        toggleNormalizeLoudness,
        alwaysShowUnsorted,
        toggleAlwaysShowUnsorted,
        showHistory,
        toggleShowHistory,
        compareBothAudio,
        toggleCompareBothAudio,
        showLibraryRank,
        toggleShowLibraryRank,
        sweepVarispeed,
        toggleSweepVarispeed,
        sweepScrubHold,
        toggleSweepScrubHold,
        sweepAllLanes,
        toggleSweepAllLanes,
        passFfFactor,
        setPassFfFactor,
        compareTransition,
        toggleCompareTransition,
        compareTopSize,
        setCompareTopSize,
        compareBottomSize,
        setCompareBottomSize,
    } = useSettings();
    // What the top / bottom sizes are a share of.
    const [librarySize, setLibrarySize] = useState<number | null>(null);
    useEffect(() => {
        if (active) window.api.getLibrarySize().then(setLibrarySize).catch(() => {});
    }, [active]);

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {/* Tabs, as in Tag Manager. */}
            <div className="flex flex-shrink-0 items-center gap-1 border-b border-neutral-800 px-4 py-2">
                {TABS.map((t) => (
                    <button
                        key={t.key}
                        onClick={() => setTab(t.key)}
                        className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
                            tab === t.key ? "bg-neutral-800 text-neutral-100" : "text-neutral-500 hover:text-neutral-300"
                        }`}
                    >
                        {t.name}
                    </button>
                ))}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-6">
                {tab === "general" && (
                    <div className="max-w-xl">
                        <SettingsGroup title="General">
                            <SliderInput name="Volume" min={0} max={100} value={volume} onChange={handleVolumeChange} />
                            <ToggleRow
                                label="Even out loudness between videos"
                                on={normalizeLoudness}
                                onToggle={toggleNormalizeLoudness}
                            />
                            {normalizeLoudness && <LoudnessProgress />}
                            <ToggleRow
                                label="Pause videos when the app isn't focused"
                                on={pauseWhenUnfocused}
                                onToggle={togglePauseWhenUnfocused}
                            />
                            <SliderInput
                                name="Hold 4 to fast-forward at"
                                min={2}
                                max={10}
                                value={passFfFactor}
                                unit="×"
                                onChange={setPassFfFactor}
                            />
                            <ToggleRow label="Library ranks" on={showLibraryRank} onToggle={toggleShowLibraryRank} />
                            <ToggleRow
                                label="Tag category names"
                                on={showTagCategoryNames}
                                onToggle={toggleShowTagCategoryNames}
                            />
                            <ToggleRow
                                label="Unsorted in the sidebar when empty"
                                on={alwaysShowUnsorted}
                                onToggle={toggleAlwaysShowUnsorted}
                            />
                            <ToggleRow label="Undo history panel" on={showHistory} onToggle={toggleShowHistory} />
                        </SettingsGroup>
                    </div>
                )}
                {tab === "views" && (
                    <div className="max-w-xl">
                        <SettingsGroup title="Browse">
                            <ToggleRow label="Hover preview" on={hoverPreviewEnabled} onToggle={toggleHoverPreview} />
                            <SliderInput
                                name="Tile size"
                                min={100}
                                max={300}
                                value={tileSize}
                                onChange={handleTileSizeChange}
                            />
                        </SettingsGroup>
                        <SettingsGroup title="Compare">
                            <ToggleRow
                                label="Animate picks"
                                on={compareTransition > 0}
                                onToggle={toggleCompareTransition}
                            />
                            <ToggleRow
                                label="Both sides' audio"
                                on={compareBothAudio}
                                onToggle={toggleCompareBothAudio}
                            />
                            <TierSizeRow
                                label="Top"
                                size={compareTopSize}
                                librarySize={librarySize}
                                onChange={setCompareTopSize}
                            />
                            <TierSizeRow
                                label="Bottom"
                                size={compareBottomSize}
                                librarySize={librarySize}
                                onChange={setCompareBottomSize}
                            />
                        </SettingsGroup>
                        <SettingsGroup title="Sweep">
                            <ToggleRow
                                label="Extra lanes vary in speed"
                                on={sweepVarispeed}
                                onToggle={toggleSweepVarispeed}
                            />
                            <ToggleRow
                                label="Q / W / E move all lanes"
                                on={sweepAllLanes}
                                onToggle={toggleSweepAllLanes}
                            />
                            <ToggleRow
                                label="Scrubbing stops lanes until W, Q or E"
                                on={sweepScrubHold}
                                onToggle={toggleSweepScrubHold}
                            />
                        </SettingsGroup>
                    </div>
                )}
                {tab === "library" && (
                    <div className="max-w-xl">
                        <SettingsGroup title="Library">
                            <ActionRow
                                label="Look for files added, moved or removed outside the app"
                                button="Rescan"
                                onClick={onRescanLibrary}
                            />
                            <ActionRow
                                label="Open a different library folder"
                                button="Change library…"
                                onClick={onChangeLibrary}
                            />
                        </SettingsGroup>
                        <div className="mt-6 border-t border-neutral-800 pt-4">
                            <SettingsGroup title="Delete records">
                                <ResetScoresRow />
                                <MissingRecordsRow />
                            </SettingsGroup>
                        </div>
                    </div>
                )}
                {tab === "measurers" && (
                    <div className="max-w-xl">
                        <SettingsGroup title="Measurers">
                            <MeasurersRows />
                        </SettingsGroup>
                    </div>
                )}
                {tab === "model" && <ModelSettings setView={setView} />}
            </div>
        </div>
    );
}

/**
 * How big the top or bottom group is (Compare's Top / Bottom toggles): a %
 * of the library or a number of files. Either box can be typed in; the one
 * typed in last is kept as the library grows (white, with "Kept as …"), and
 * the other follows it (grey). Each is at most half the library.
 */
function TierSizeRow({
    label,
    size,
    librarySize,
    onChange,
}: {
    label: string;
    size: TierSize;
    librarySize: number | null;
    onChange: (size: TierSize) => void;
}): JSX.Element {
    const half = librarySize == null ? null : Math.floor(librarySize / 2);
    const { percent, files } = tierView(size, librarySize);
    // What's being typed, until the box loses focus (so "1." or "" can be on
    // the way to a number).
    const [draft, setDraft] = useState<{ unit: TierSize["unit"]; text: string } | null>(null);

    const type = (unit: TierSize["unit"], text: string) => {
        setDraft({ unit, text });
        const next = typedTier(unit, text, librarySize);
        if (next) onChange(next);
    };
    const box = (unit: TierSize["unit"], shown: string, suffix: string) => {
        const kept = size.unit === unit;
        return (
            <label className="flex items-center gap-1">
                <input
                    type="number"
                    inputMode="decimal"
                    min={unit === "percent" ? 0.1 : 1}
                    max={unit === "percent" ? 50 : (half ?? undefined)}
                    step={unit === "percent" ? 0.1 : 1}
                    value={draft?.unit === unit ? draft.text : shown}
                    onChange={(e) => type(unit, e.target.value)}
                    onBlur={() => setDraft(null)}
                    className={`w-16 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-right text-xs tabular-nums outline-none focus:border-neutral-500 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${
                        kept ? "text-neutral-100" : "text-neutral-500"
                    }`}
                />
                <span className={kept ? "text-neutral-300" : "text-neutral-500"}>{suffix}</span>
            </label>
        );
    };
    return (
        <div className="py-2">
            <div className="flex items-center justify-between gap-3">
                <p className="text-xs text-neutral-400">{label}</p>
                <div className="flex items-center gap-2 text-[11px]">
                    {box("percent", percent == null ? "" : fmtPercent(percent), "%")}
                    {box("files", files == null ? "" : String(files), "files")}
                </div>
            </div>
            <p className="mt-1 text-right text-[10px] text-neutral-500">
                Kept as {size.unit === "percent" ? "%" : "file count"}
            </p>
        </div>
    );
}

function SettingsGroup({
    title,
    children,
}: {
    title: string;
    children: React.ReactNode;
}): JSX.Element {
    return (
        <section className="mt-4 first-of-type:mt-0">
            <h3 className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                {title}
            </h3>
            <div className="divide-y divide-neutral-800">{children}</div>
        </section>
    );
}

function ActionRow({
    label,
    button,
    onClick,
}: {
    label: string;
    button: string;
    onClick: () => void;
}): JSX.Element {
    return (
        <div className="flex items-center justify-between gap-3 py-2">
            <p className="text-xs text-neutral-400">{label}</p>
            <button
                onClick={onClick}
                className="shrink-0 rounded bg-neutral-800 px-2 py-0.5 text-[10px] font-medium text-neutral-300 transition-colors hover:bg-neutral-700 hover:text-white"
            >
                {button}
            </button>
        </div>
    );
}

/** Settings → Measurers: each measurer's switch, progress, error and
 *  "Measure again"; folders that couldn't be read; the folder itself. */
function MeasurersRows(): JSX.Element {
    const state = useMeasurers();
    const { measurersOn, setMeasurerOn } = useSettings();
    // (Built-ins have their own settings: Loudness under General.)
    const list = (state?.measurers ?? []).filter((m) => !m.builtin);
    // Installing: a measurer of that name there already asks first.
    const [install, setInstall] = useState<
        | { kind: "replace"; src: string; name: string }
        | { kind: "done"; name: string }
        | { kind: "problem"; text: string }
        | null
    >(null);
    const runInstall = async (src: string, replace: boolean) => {
        const r = await window.api.measurersInstall(src, replace);
        if (r.ok) setInstall({ kind: "done", name: r.name });
        else if ("exists" in r) setInstall({ kind: "replace", src, name: r.exists.name });
        else setInstall({ kind: "problem", text: r.problem });
    };
    const pickInstall = async () => {
        setInstall(null);
        const src = await window.api.measurersInstallPick();
        if (src) await runInstall(src, false);
    };
    return (
        <div className="flex flex-col">
            {state && list.length === 0 && (
                <p className="py-2 text-[11px] leading-relaxed text-neutral-500">
                    None yet. A measurer is a folder with a measurer.json (name, command, types) and a command
                    that prints a number for the file it's given. Filters can then search by it.
                </p>
            )}
            {list.map((m) => {
                const on = measurersOn.includes(m.id);
                return (
                    <div key={m.id} className="py-1.5">
                        <div className="flex items-center justify-between gap-3">
                            <p className="text-xs text-neutral-400">
                                {m.name} <span className="text-neutral-600">· {m.types.join(", ")}</span>
                            </p>
                            <div className="flex shrink-0 items-center gap-1.5">
                                {m.done > 0 && (
                                    <button
                                        onClick={() => void window.api.measurersMeasureAgain(m.id)}
                                        title="Forget every number it gave and measure all files again"
                                        className="rounded px-1.5 py-0.5 text-[10px] text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
                                    >
                                        Measure again
                                    </button>
                                )}
                                <button
                                    onClick={() => setMeasurerOn(m.id, !on)}
                                    className={`w-9 rounded py-0.5 text-center text-[10px] font-medium transition-colors ${
                                        on
                                            ? "bg-neutral-200 text-neutral-900 hover:bg-neutral-400"
                                            : "bg-neutral-800 text-neutral-400 hover:text-neutral-200"
                                    }`}
                                >
                                    {on ? "on" : "off"}
                                </button>
                            </div>
                        </div>
                        {m.error ? (
                            <p className="mt-0.5 break-words text-[11px] text-red-400">
                                Stopped: {m.error}. Fix it, then switch it off and on.
                            </p>
                        ) : (
                            on &&
                            m.done < m.total && (
                                <p className="mt-0.5 text-[11px] text-neutral-500">
                                    Measuring: {m.done.toLocaleString()} of {m.total.toLocaleString()} files
                                </p>
                            )
                        )}
                    </div>
                );
            })}
            {state?.problems.map((p) => (
                <p key={p.folder} className="py-1 text-[11px] text-amber-400/90">
                    {p.folder}: {p.problem}
                </p>
            ))}
            <ActionRow label="Add a measurer (a zip or folder)" button="Install…" onClick={() => void pickInstall()} />
            {install?.kind === "replace" && (
                <div className="-mt-1 flex items-center justify-between gap-3 pb-2">
                    <p className="text-[11px] text-amber-400/90">
                        {install.name} is installed already. Replace it? (Its numbers stay until Measure again.)
                    </p>
                    <div className="flex shrink-0 gap-1">
                        <button
                            onClick={() => void runInstall(install.src, true)}
                            className="rounded bg-neutral-200 px-2 py-0.5 text-[10px] font-medium text-neutral-900 hover:bg-neutral-400"
                        >
                            Replace
                        </button>
                        <button
                            onClick={() => setInstall(null)}
                            className="rounded px-2 py-0.5 text-[10px] text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}
            {install?.kind === "done" && (
                <p className="-mt-1 pb-2 text-[11px] text-neutral-400">Installed {install.name}: switch it on above.</p>
            )}
            {install?.kind === "problem" && (
                <p className="-mt-1 pb-2 text-[11px] text-red-400">Couldn't install: {install.text}</p>
            )}
            <ActionRow
                label="Measurers folder"
                button="Open"
                onClick={() => void window.api.measurersOpenFolder()}
            />
        </div>
    );
}

/** Under the loudness setting while videos are still being measured. */
function LoudnessProgress(): JSX.Element | null {
    const status = useLoudnessStatus();
    if (!status || status.done >= status.total) return null;
    return (
        <p className="-mt-1 pb-2 text-[11px] text-neutral-500">
            Measuring loudness: {status.done.toLocaleString()} of {status.total.toLocaleString()} videos
        </p>
    );
}

function ToggleRow({
    label,
    on,
    onToggle,
}: {
    label: string;
    on: boolean;
    onToggle: () => void;
}): JSX.Element {
    return (
        <div className="flex items-center justify-between gap-3 py-2">
            <p className="text-xs text-neutral-400">{label}</p>
            <button
                onClick={onToggle}
                className={`w-9 shrink-0 text-center text-[10px] rounded py-0.5 transition-colors font-medium ${
                    on
                        ? "bg-neutral-200 text-neutral-900 hover:bg-neutral-400"
                        : "bg-neutral-800 text-neutral-400 hover:text-neutral-200"
                }`}
            >
                {on ? "on" : "off"}
            </button>
        </div>
    );
}

/**
 * Deleted or moved-out files keep their record (rank, tags, history) so
 * they're restored if they come back. This forgets them for good.
 */
function MissingRecordsRow(): JSX.Element {
    const { setStatus } = useStatus();
    const [count, setCount] = useState<number | null>(null);
    const [confirming, setConfirming] = useState(false);

    const historyVersion = useHistoryVersion();
    useEffect(() => {
        window.api.countMissingFiles().then(setCount);
    }, [historyVersion]);

    const clear = async () => {
        setConfirming(false);
        const n = await window.api.deleteMissingFiles();
        setCount(0);
        setStatus(`Cleared ${n} missing file record${n === 1 ? "" : "s"}`);
    };

    const files = (n: number) => `${n} missing file${n === 1 ? "" : "s"}`;

    return (
        <div className="flex items-center justify-between py-2">
            <p
                className="text-xs text-neutral-400"
                title="Files deleted or moved out of the library keep their rank and tags, so they come back if the file is returned."
            >
                Missing file records
                {count !== null && (
                    <span className="ml-1 tabular-nums text-neutral-400">{count}</span>
                )}
            </p>
            <button
                onClick={() => setConfirming(true)}
                disabled={!count}
                className="text-[10px] rounded px-2 py-0.5 transition-colors font-medium bg-neutral-800 text-neutral-400 hover:bg-red-950 hover:text-red-300 disabled:opacity-40 disabled:hover:bg-neutral-800 disabled:hover:text-neutral-400"
            >
                clear
            </button>
            {confirming && count !== null && (
                <ConfirmDialog
                    title="Clear Missing File Records"
                    message={`Delete the records for ${files(count)}? Their ranks, tags and comparison history will be erased. If any of them are put back in the library, they'll come back as new, unranked files. Files still in the library keep their scores, and their picks against these files still count.`}
                    confirmText="Clear"
                    onConfirm={clear}
                    onCancel={() => setConfirming(false)}
                />
            )}
        </div>
    );
}

/** Every pick and score in the library back to nothing. */
function ResetScoresRow(): JSX.Element {
    const { setStatus, resetStatus } = useStatus();
    const [count, setCount] = useState<number | null>(null);
    const [confirming, setConfirming] = useState(false);

    const historyVersion = useHistoryVersion();
    useEffect(() => {
        window.api.countPicks().then(setCount).catch(() => {});
    }, [historyVersion]);

    const reset = async () => {
        setConfirming(false);
        const ok = await window.api.resetAllScores().catch(() => false);
        setCount(await window.api.countPicks().catch(() => null));
        setStatus(ok ? "All scores reset" : "Scores not reset: the backup couldn't be made");
        setTimeout(resetStatus, 4000);
    };

    return (
        <div className="flex items-center justify-between py-2">
            <p className="text-xs text-neutral-400">
                Picks made in Compare
                {count !== null && <span className="ml-1 tabular-nums">{count.toLocaleString()}</span>}
            </p>
            <button
                onClick={() => setConfirming(true)}
                disabled={!count}
                className="text-[10px] rounded px-2 py-0.5 transition-colors font-medium bg-neutral-800 text-neutral-400 hover:bg-red-950 hover:text-red-300 disabled:opacity-40 disabled:hover:bg-neutral-800 disabled:hover:text-neutral-400"
            >
                reset all scores
            </button>
            {confirming && count !== null && (
                <ConfirmDialog
                    title="Reset all scores?"
                    message={`Deletes every pick in this library (${count.toLocaleString()}) and puts every file back to never compared. Tags, noes and collections aren't touched. A backup of the database is saved in the library folder first. ⌘Z brings everything back until the app is closed.`}
                    confirmText="Reset all scores"
                    onConfirm={() => void reset()}
                    onCancel={() => setConfirming(false)}
                />
            )}
        </div>
    );
}

export function SliderInput({
    name, min, max, value, unit, onChange,
}: {
    name: string;
    min: number;
    max: number;
    value: number;
    unit?: string;
    onChange: (newValue: number) => void;
}): JSX.Element {
    const factor = 100 / (max - min);

    return (
        <div className="flex items-center justify-between py-2">
            <p className="text-xs text-neutral-400">{name}</p>
            <div className="flex items-center gap-2">
                <div
                    className="relative w-24 h-1 bg-neutral-700 rounded cursor-pointer"
                    onMouseDown={(e) => {
                        e.preventDefault();
                        const el = e.currentTarget;
                        const calc = (clientX: number) => {
                            const rect = el.getBoundingClientRect();
                            const val = Math.min(
                                max,
                                Math.max(
                                    min,
                                    Math.round(
                                        ((clientX - rect.left) / rect.width) * (max - min) + min
                                    ),
                                ),
                            );
                            onChange(val);
                        };
                        calc(e.clientX);
                        const onMove = (e: MouseEvent) => calc(e.clientX);
                        const onUp = () => {
                            document.removeEventListener("mousemove", onMove);
                            document.removeEventListener("mouseup", onUp);
                        };
                        document.addEventListener("mousemove", onMove);
                        document.addEventListener("mouseup", onUp);
                    }}
                >
                    <div
                        className="absolute inset-y-0 left-0 bg-neutral-300 rounded"
                        style={{ width: `${(value - min) * factor}%` }}
                    />
                </div>
                <span className="text-xs text-neutral-500 w-7 text-right tabular-nums">
                    {value}{unit ?? ""}
                </span>
            </div>
        </div>
    );
}
