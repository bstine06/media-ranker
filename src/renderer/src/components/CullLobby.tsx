import { useEffect, useState } from "react";
import type { DbFile, TierSize } from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";
import { filterKey } from "@renderer/lib/tagFilters";
import { startCull, cullCount, type CullRound } from "@renderer/lib/cull";
import { typedTier } from "@renderer/lib/tierSize";
import { startHeldCull } from "@renderer/lib/heldCull";
import { ScopeSummary } from "./ScopeSummary";
import DupLobby from "./DupLobby";

// The Cull view's home: deciding what goes. Duplicates (the whole library),
// new files waiting (held at import, per folder; also from Browse), and the
// cull round over the lowest-ranked files of the sidebar's selection.

const num = (n: number) => n.toLocaleString();
const files = (n: number) => `${num(n)} file${n === 1 ? "" : "s"}`;
const heading = "text-xs font-medium uppercase tracking-wider text-neutral-500";
const primary = "rounded bg-neutral-200 px-5 py-2 font-medium text-neutral-900 hover:bg-white";

export default function CullLobby({
    active,
    onStartCull,
    onStartDuplicates,
}: {
    active: boolean;
    onStartCull: (round: CullRound) => void;
    onStartDuplicates: (groups: DbFile[][]) => void;
}): JSX.Element {
    const { activeFilter } = useTags();
    const { folderPrefixes } = useFolders();
    const dataVersion = useDataVersion();
    const scopeKey = JSON.stringify([folderPrefixes, filterKey(activeFilter)]);
    return (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto text-sm">
            <div className="flex flex-col gap-10 px-8 py-6">
                <DupLobby active={active} onStart={onStartDuplicates} />
                <HeldSection active={active} />
                <CullSection active={active} scopeKey={scopeKey} dataVersion={dataVersion} onStart={onStartCull} />
            </div>
        </div>
    );
}

/** New files waiting: held at import (cull first), one line per folder.
 *  Only there when there are any. */
function HeldSection({ active }: { active: boolean }): JSX.Element | null {
    const [held, setHeld] = useState<{ folder: string; count: number }[]>([]);
    useEffect(() => {
        if (!active) return;
        let live = true;
        const load = () => void window.api.heldFolders().then((h) => live && setHeld(h));
        load();
        const off = window.api.onHeldChanged(load);
        return () => {
            live = false;
            off();
        };
    }, [active]);
    if (held.length === 0) return null;
    return (
        <div className="flex flex-col gap-2">
            <span className={heading}>New files waiting</span>
            <p className="max-w-2xl text-neutral-400">
                Files held at import: not read by the Model or measured until culled. Stepping past a file marks it to
                delete; the rest are kept.
            </p>
            <div className="flex flex-col gap-1.5">
                {held.map((h) => (
                    <div key={h.folder} className="flex items-center gap-3">
                        <span className="min-w-[10rem] text-neutral-200">{h.folder || "Unsorted"}</span>
                        <span className="tabular-nums text-neutral-400">{files(h.count)}</span>
                        <button
                            onClick={() => startHeldCull(h.folder)}
                            className="rounded bg-neutral-200 px-3 py-1 font-medium text-neutral-900 hover:bg-white"
                        >
                            Cull them
                        </button>
                    </div>
                ))}
            </div>
        </div>
    );
}

/**
 * Cull: the lowest-ranked files here, worst first, to delete or keep (see
 * lib/cull). Its size: a % of the ranked files here or a number of them,
 * kept for next time.
 */
export function CullSection({
    active,
    scopeKey,
    dataVersion,
    onStart,
}: {
    active: boolean;
    scopeKey: string;
    dataVersion: number;
    onStart: (round: CullRound) => void;
}): JSX.Element {
    const { activeFilter } = useTags();
    const { folderPrefixes } = useFolders();
    const { cullSize, setCullSize } = useSettings();
    // The ranked files here, worst first (never-compared ones aren't ranked).
    const [ranked, setRanked] = useState<DbFile[] | null>(null);
    useEffect(() => {
        if (!active) return;
        let gone = false;
        window.api
            .getCullFiles(folderPrefixes, activeFilter)
            .then((files) => !gone && setRanked(files))
            .catch(() => {});
        return () => {
            gone = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, scopeKey, dataVersion]);
    const n = ranked?.length ?? 0;
    const [draft, setDraft] = useState<string | null>(null);
    const type = (text: string, unit: TierSize["unit"] = cullSize.unit) => {
        setDraft(text);
        const next = typedTier(unit, text, n || null);
        if (next) setCullSize(next);
    };
    const count = cullCount(cullSize, n);
    return (
        <div className="flex flex-col gap-2">
            <span className={heading}>Cull</span>
            <div className="max-h-40 overflow-y-auto">
                <ScopeSummary folderPrefixes={folderPrefixes} filter={activeFilter} />
            </div>
            <p className="max-w-2xl text-neutral-400">
                Go through the lowest-ranked files here, worst first. Stepping past a file marks it to delete;
                Space keeps it. Nothing is deleted until you review and confirm.
            </p>
            {ranked && n === 0 ? (
                <p className="text-neutral-500">No ranked files here yet: compare some first.</p>
            ) : (
                <div className="flex min-h-[2.5rem] flex-wrap items-center gap-3">
                    <span className="text-neutral-500">Worst</span>
                    <input
                        type="number"
                        min={cullSize.unit === "percent" ? 0.1 : 1}
                        max={cullSize.unit === "percent" ? 50 : Math.max(1, Math.floor(n / 2))}
                        step={cullSize.unit === "percent" ? 0.1 : 1}
                        value={draft ?? String(cullSize.value)}
                        onChange={(e) => type(e.target.value)}
                        onBlur={() => setDraft(null)}
                        className="w-16 rounded border border-neutral-700 bg-neutral-950 px-1.5 py-1 text-right tabular-nums text-neutral-100 outline-none focus:border-neutral-500 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                    />
                    <select
                        value={cullSize.unit}
                        onChange={(e) => {
                            const unit = e.target.value as TierSize["unit"];
                            // The same files, said the other way.
                            const value = unit === "files" ? String(count) : String(n ? Math.round((count / n) * 1000) / 10 : 10);
                            setDraft(null);
                            const next = typedTier(unit, value, n || null);
                            if (next) setCullSize(next);
                        }}
                        className="rounded bg-neutral-800 px-2 py-1 text-neutral-200 outline-none focus:ring-1 focus:ring-neutral-600"
                    >
                        <option value="percent">%</option>
                        <option value="files">files</option>
                    </select>
                    {ranked && (
                        <span className="tabular-nums text-neutral-400">
                            {num(count)} of {files(n)} ranked here
                        </span>
                    )}
                    <button
                        disabled={!ranked || count === 0}
                        onClick={() => ranked && onStart(startCull(ranked, cullSize))}
                        className={`${primary} disabled:opacity-40`}
                    >
                        Start cull
                    </button>
                </div>
            )}
        </div>
    );
}
