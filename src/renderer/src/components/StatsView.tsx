import { useEffect, useState } from "react";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";
import type { CollectionRank, Pace, SettleRow, SettleStats } from "@renderer/shared/types/types";
import TasteSection from "./TasteSection";
import { CollectionChip } from "./ScopeSummary";

// Stats, in tabs. Ranking: how far Compare has to go before the library is
// a settled ranking (files by how settled they are, the picks each group
// still needs, how long that is at the recent pace) and how collections
// place. Taste: what the picks say about what ranks high and low
// (TasteSection). Tags: which tags turn up together (not built yet).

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

type Tab = "ranking" | "taste" | "tags";
const TABS: { key: Tab; name: string }[] = [
    { key: "ranking", name: "Ranking" },
    { key: "taste", name: "Taste" },
    { key: "tags", name: "Tags" },
];

const ROWS: { key: "unseen" | "rough" | "close" | "settled"; name: string; about: string }[] = [
    { key: "unseen", name: "Unseen", about: "Never picked" },
    { key: "rough", name: "Rough", about: "Picked, but the score is still a wide guess" },
    { key: "close", name: "Close", about: "A few picks from settled" },
    { key: "settled", name: "Settled", about: "Its place in the ranking is known" },
];

export default function StatsView({ active }: { active: boolean }): JSX.Element {
    const dataVersion = useDataVersion();
    const [tab, setTab] = useState<Tab>("ranking");
    const [stats, setStats] = useState<SettleStats | null>(null);
    const [ranks, setRanks] = useState<{ ranked: number; collections: CollectionRank[] } | null>(null);
    useEffect(() => {
        if (!active) return;
        let live = true;
        const load = (): void => {
            window.api
                .getSettleStats()
                .then((s) => live && setStats(s))
                .catch(() => {});
            window.api
                .getCollectionRanks()
                .then((r) => live && setRanks(r))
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
    // The same at this session's pace (since the app opened).
    const session = stats?.session ?? null;
    const sessionTime = (r: SettleRow): string =>
        session && session.filePicks > 0 ? duration(r.picksLeft / session.filePicks) : "—";
    const presses = (r: SettleRow): string => (perPress ? count(Math.ceil(r.picksLeft / perPress)) : "—");
    const left: SettleRow | null = stats
        ? {
              files: stats.unseen.files + stats.rough.files + stats.close.files,
              picksLeft: stats.unseen.picksLeft + stats.rough.picksLeft + stats.close.picksLeft,
          }
        : null;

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
                {tab === "ranking" && (
                    <>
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
                                            <th className="py-2 pr-4 text-right font-normal">Time to settle them</th>
                                            <th className="py-2 text-right font-normal">This session</th>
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
                                                    <td className="py-3 pr-4 text-right tabular-nums text-neutral-400">
                                                        {done ? "done" : r.files === 0 ? "" : time(r)}
                                                    </td>
                                                    <td className="py-3 text-right tabular-nums text-neutral-400">
                                                        {done || r.files === 0 ? "" : sessionTime(r)}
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
                                            <td className="py-3 pr-4 text-right font-medium tabular-nums">
                                                {left.files === 0 ? "done" : time(left)}
                                            </td>
                                            <td className="py-3 text-right font-medium tabular-nums">
                                                {left.files === 0 ? "" : sessionTime(left)}
                                            </td>
                                        </tr>
                                    </tfoot>
                                </table>
                                <SizeRace stats={stats} left={left} />
                                <p className="mt-4 text-xs text-neutral-500">
                                    {pace
                                        ? `Estimates at the recent pace: ${pace.presses.toFixed(1)} picks a minute, from the last ${duration(pace.minutes)} of picking (breaks left out).`
                                        : "Times show once there are a few minutes of picks to go by."}
                                </p>
                                <p className="mt-1 text-xs text-neutral-500">
                                    {session
                                        ? `This session: ${session.presses.toFixed(1)} picks a minute, from ${duration(session.minutes)} of picking since the app opened.`
                                        : "This session's times show after about 20 picks and a minute of picking."}
                                </p>
                            </div>
                        )}
                        {ranks && ranks.collections.length > 0 && (
                            <div className="mt-10 max-w-3xl">
                                <CollectionTable ranks={ranks} />
                            </div>
                        )}
                    </>
                )}
                {tab === "taste" && <TasteSection active={active} />}
                {tab === "tags" && <p className="text-sm text-neutral-500">Not built yet.</p>}
            </div>
        </div>
    );
}

/** Pairs against threes: how long the rest would take at each one's own
 *  pace, from the picks made that way. */
function SizeRace({ stats, left }: { stats: SettleStats; left: SettleRow }): JSX.Element | null {
    if (left.files === 0) return null;
    const sizes: { size: 2 | 3; name: string; pace: Pace | null; session: Pace | null }[] = [
        { size: 2, name: "Pairs", pace: stats.bySize[2], session: stats.sessionBySize[2] },
        { size: 3, name: "Threes", pace: stats.bySize[3], session: stats.sessionBySize[3] },
    ];
    const minutesOf = (p: Pace | null): number | null => (p && p.filePicks > 0 ? left.picksLeft / p.filePicks : null);
    const times = sizes.map((x) => minutesOf(x.pace));
    const known = times.filter((t): t is number => t !== null);
    const best = known.length === 2 ? Math.min(...known) : null;
    return (
        <div className="mt-6 grid grid-cols-2 gap-3">
            {sizes.map(({ size, name, pace, session }, i) => {
                const t = times[i];
                const st = minutesOf(session);
                const faster = best !== null && t === best;
                return (
                    <div
                        key={size}
                        className={`rounded-lg border px-4 py-3 ${faster ? "border-neutral-500" : "border-neutral-800"}`}
                    >
                        <div className="flex items-baseline justify-between">
                            <span className="text-sm text-neutral-200">{name}</span>
                            {faster && <span className="text-xs text-neutral-400">faster</span>}
                        </div>
                        {pace && t !== null ? (
                            <>
                                <div className="mt-1 text-lg font-semibold tabular-nums text-white">{duration(t)}</div>
                                <div className="text-xs text-neutral-500">
                                    left at this pace · {pace.presses.toFixed(1)} picks a minute, from{" "}
                                    {duration(pace.minutes)} of picking
                                </div>
                            </>
                        ) : (
                            <div className="mt-1 text-xs text-neutral-500">Not enough picks this way yet.</div>
                        )}
                        <div className="mt-2 border-t border-neutral-800 pt-2 text-xs text-neutral-500">
                            {session && st !== null ? (
                                <>
                                    This session: <span className="tabular-nums text-neutral-300">{duration(st)}</span>{" "}
                                    · {session.presses.toFixed(1)} picks a minute
                                </>
                            ) : (
                                "This session: not enough picks this way yet."
                            )}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

type SortKey = "name" | "files" | "settled" | "topShare" | "averageScore" | "medianRank";

/** Collections by where their files sit in the ranking. Any column sorts. */
function CollectionTable({ ranks }: { ranks: { ranked: number; collections: CollectionRank[] } }): JSX.Element {
    const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({ key: "topShare", down: true });
    const value = (c: CollectionRank, key: SortKey): number | string | null => c[key];
    const rows = [...ranks.collections].sort((a, b) => {
        const x = value(a, sort.key);
        const y = value(b, sort.key);
        // Nothing to go by: always last.
        if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
        let d = typeof x === "string" ? x.localeCompare(y as string) : x - (y as number);
        // A better place is a smaller number: ↓ on median rank is still best first.
        if (sort.key === "medianRank") d = -d;
        return sort.down ? -d : d;
    });
    const click = (key: SortKey): void =>
        setSort((s) => (s.key === key ? { key, down: !s.down } : { key, down: key !== "name" }));
    const head = (key: SortKey, label: string, right = true): JSX.Element => (
        <th className={`py-2 pr-4 font-normal ${right ? "text-right" : ""}`}>
            <button
                onClick={() => click(key)}
                className={`transition-colors hover:text-neutral-200 ${sort.key === key ? "text-neutral-200" : ""}`}
            >
                {label}
                {sort.key === key ? (sort.down ? " ↓" : " ↑") : ""}
            </button>
        </th>
    );
    const pct = (n: number | null): string => (n === null ? "—" : `${Math.round(n * 100)}%`);
    return (
        <>
            <h3 className="mb-1 text-sm font-semibold text-neutral-200">Collections</h3>
            <p className="mb-3 text-xs text-neutral-500">
                From the files compared at least once ({count(ranks.ranked)} in the library). With few of a
                collection's files settled, its numbers are a rough guess.
            </p>
            <table className="w-full text-sm">
                <thead>
                    <tr className="border-b border-neutral-800 text-left text-xs text-neutral-500">
                        {head("name", "Collection", false)}
                        {head("files", "Files")}
                        {head("settled", "Settled")}
                        {head("topShare", "In the top 10%")}
                        {head("averageScore", "Average score")}
                        {head("medianRank", "Median rank")}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((c) => (
                        <tr key={c.id ?? "none"} className="border-b border-neutral-800/60">
                            <td className="max-w-[16rem] truncate py-2.5 pr-4 text-neutral-200" title={c.name}>
                                {c.path ? <span className="inline-flex"><CollectionChip path={c.path} /></span> : c.name}
                            </td>
                            <td className="py-2.5 pr-4 text-right tabular-nums text-neutral-400">{count(c.files)}</td>
                            <td className="py-2.5 pr-4 text-right tabular-nums text-neutral-400">
                                {count(c.settled)}
                            </td>
                            <td className="py-2.5 pr-4 text-right tabular-nums text-neutral-200">{pct(c.topShare)}</td>
                            <td className="py-2.5 pr-4 text-right tabular-nums text-neutral-200">
                                {c.averageScore === null ? "—" : count(c.averageScore)}
                            </td>
                            <td className="py-2.5 pr-4 text-right tabular-nums text-neutral-200">
                                {c.medianRank === null ? "—" : `#${count(c.medianRank)}`}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </>
    );
}
