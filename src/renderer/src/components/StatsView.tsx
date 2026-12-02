import { useEffect, useState } from "react";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";
import type { SettleRow, SettleStats } from "@renderer/shared/types/types";

// Stats: how far Compare has to go before the library is a settled
// ranking. Files by how settled they are, the picks each group still needs,
// and how long that is at the recent pace in Compare.

/** "6 h 20 m", "40 m", "under a minute". */
function duration(minutes: number): string {
    if (minutes < 1) return "under a minute";
    const m = Math.round(minutes);
    const h = Math.floor(m / 60);
    if (h === 0) return `${m} m`;
    const rest = m % 60;
    return rest === 0 ? `${h} h` : `${h} h ${rest} m`;
}

const count = (n: number): string => Math.round(n).toLocaleString();

const ROWS: { key: "unseen" | "rough" | "close" | "settled"; name: string; about: string }[] = [
    { key: "unseen", name: "Unseen", about: "Never picked" },
    { key: "rough", name: "Rough", about: "Picked, but the score is still a wide guess" },
    { key: "close", name: "Close", about: "A few picks from settled" },
    { key: "settled", name: "Settled", about: "Its place in the ranking is known" },
];

export default function StatsView({ active }: { active: boolean }): JSX.Element {
    const dataVersion = useDataVersion();
    const [stats, setStats] = useState<SettleStats | null>(null);
    useEffect(() => {
        if (!active) return;
        let live = true;
        const load = (): void => {
            window.api
                .getSettleStats()
                .then((s) => live && setStats(s))
                .catch(() => {});
        };
        load();
        const off = window.api.onRanksChanged(load);
        return () => {
            live = false;
            off();
        };
    }, [active, dataVersion]);

    const pace = stats?.pace ?? null;
    // Picks (presses) for what the files need: a three feeds several files.
    const perPress = pace && pace.presses > 0 ? pace.filePicks / pace.presses : null;
    const time = (r: SettleRow): string => (pace && pace.filePicks > 0 ? duration(r.picksLeft / pace.filePicks) : "—");
    const presses = (r: SettleRow): string => (perPress ? count(Math.ceil(r.picksLeft / perPress)) : "—");
    const left: SettleRow | null = stats
        ? {
              files: stats.unseen.files + stats.rough.files + stats.close.files,
              picksLeft: stats.unseen.picksLeft + stats.rough.picksLeft + stats.close.picksLeft,
          }
        : null;

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-3 border-b border-neutral-800 px-5 py-3">
                <h2 className="text-sm font-semibold text-neutral-200">Stats</h2>
                <span className="text-xs text-neutral-500">How far Compare has to go for a settled ranking.</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-6">
                {!stats || !left ? null : (
                    <div className="max-w-3xl">
                        <p className="mb-5 text-sm text-neutral-300">
                            <span className="text-2xl font-semibold tabular-nums text-white">{count(left.files)}</span>
                            <span className="text-neutral-500"> of {count(stats.total)} files unsettled</span>
                        </p>
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="border-b border-neutral-800 text-left text-xs text-neutral-500">
                                    <th className="py-2 pr-4 font-normal" />
                                    <th className="py-2 pr-4 text-right font-normal">Files</th>
                                    <th className="py-2 pr-4 text-right font-normal">Picks to go</th>
                                    <th className="py-2 text-right font-normal">Time to settle them</th>
                                </tr>
                            </thead>
                            <tbody>
                                {ROWS.map(({ key, name, about }) => {
                                    const r = stats[key];
                                    const done = key === "settled";
                                    return (
                                        <tr key={key} className="border-b border-neutral-800/60">
                                            <td className="py-3 pr-4">
                                                <div className="text-neutral-200">{name}</div>
                                                <div className="text-xs text-neutral-500">{about}</div>
                                            </td>
                                            <td className="py-3 pr-4 text-right tabular-nums text-neutral-200">{count(r.files)}</td>
                                            <td className="py-3 pr-4 text-right tabular-nums text-neutral-400">
                                                {done || r.files === 0 ? "" : presses(r)}
                                            </td>
                                            <td className="py-3 text-right tabular-nums text-neutral-400">
                                                {done ? "done" : r.files === 0 ? "" : time(r)}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                            <tfoot>
                                <tr className="text-neutral-100">
                                    <td className="py-3 pr-4 font-medium">To a settled ranking</td>
                                    <td className="py-3 pr-4 text-right tabular-nums">{count(left.files)}</td>
                                    <td className="py-3 pr-4 text-right tabular-nums">{left.files ? presses(left) : ""}</td>
                                    <td className="py-3 text-right font-medium tabular-nums">
                                        {left.files === 0 ? "done" : time(left)}
                                    </td>
                                </tr>
                            </tfoot>
                        </table>
                        <p className="mt-4 text-xs text-neutral-500">
                            {pace
                                ? `Estimates at the recent pace: ${pace.presses.toFixed(1)} picks a minute, from the last ${duration(pace.minutes)} of picking (breaks left out).`
                                : "Times show once there are a few minutes of picks to go by."}
                        </p>
                    </div>
                )}
            </div>
        </div>
    );
}
