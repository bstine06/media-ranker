import { useEffect, useState } from "react";
import ConfirmDialog from "@renderer/components/ConfirmDialog";

// Under Browse's empty search box: Recent (searches used lately) and Refined
// (every search with marks, however old). A click or ↑ / ↓ + Enter runs one;
// ✕ takes it off (Recent: from the history; Refined: its marks). Mouse down
// in here keeps the box focused, so the menu stays open.

type Entry = { text: string; no: number; yes: number };

export default function SearchHistory({
    onPick,
    onClose,
    version,
    onChanged,
}: {
    onPick: (text: string) => void;
    onClose: () => void;
    /** Changes when a search is recorded or marks change. */
    version: number;
    /** Marks were taken off here. */
    onChanged: () => void;
}): JSX.Element {
    const [tab, setTab] = useState<"recent" | "refined">("recent");
    const [recent, setRecent] = useState<Entry[]>([]);
    const [refined, setRefined] = useState<Entry[]>([]);
    const [at, setAt] = useState(0);
    const [confirmClear, setConfirmClear] = useState(false);
    const [own, setOwn] = useState(0);
    useEffect(() => {
        let stale = false;
        void Promise.all([window.api.modelSearchHistory(), window.api.modelSearchRefined()]).then(([h, r]) => {
            if (stale) return;
            setRecent(h);
            setRefined(r);
        });
        return () => {
            stale = true;
        };
    }, [version, own]);
    const list = tab === "recent" ? recent : refined;
    useEffect(() => setAt(0), [tab]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (confirmClear) return;
            if (e.key === "ArrowDown") setAt((i) => Math.min(list.length - 1, i + 1));
            else if (e.key === "ArrowUp") setAt((i) => Math.max(0, i - 1));
            else if (e.key === "Enter" && list[at]) onPick(list[at].text);
            else if (e.key === "Escape") onClose();
            else return;
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [list, at, onPick, onClose, confirmClear]);

    const remove = (e: Entry) => {
        if (tab === "recent") void window.api.modelSearchHistoryRemove(e.text).then(() => setOwn((n) => n + 1));
        else
            void window.api.modelSearchClear(e.text).then(() => {
                setOwn((n) => n + 1);
                onChanged();
            });
    };

    return (
        <div
            className="absolute left-0 right-0 top-full z-40 mt-1 rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
            onMouseDown={(e) => e.preventDefault()}
        >
            <div className="flex gap-1 border-b border-neutral-800 px-2 pb-1">
                {(["recent", "refined"] as const).map((t) => (
                    <button
                        key={t}
                        onClick={() => setTab(t)}
                        className={`rounded px-2 py-0.5 ${
                            tab === t ? "bg-neutral-700 text-neutral-100" : "text-neutral-400 hover:text-neutral-200"
                        }`}
                    >
                        {t === "recent" ? "Recent" : `Refined${refined.length ? ` (${refined.length})` : ""}`}
                    </button>
                ))}
            </div>
            {list.length === 0 ? (
                <p className="px-3 py-2 text-neutral-500">
                    {tab === "recent" ? "No searches yet." : "No refined searches."}
                </p>
            ) : (
                <div className="max-h-80 overflow-y-auto">
                    {list.map((e, i) => (
                        <div
                            key={e.text}
                            onMouseEnter={() => setAt(i)}
                            onClick={() => onPick(e.text)}
                            className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 ${
                                i === at ? "bg-neutral-800" : ""
                            }`}
                        >
                            <span className="min-w-0 flex-1 truncate text-neutral-200">{e.text}</span>
                            {(e.no > 0 || e.yes > 0) && (
                                <span className="flex shrink-0 items-center gap-1 text-[10px] tabular-nums">
                                    <span className="rounded bg-neutral-700/80 px-1 text-neutral-100">refined</span>
                                    {e.no > 0 && <span className="rounded bg-red-950/80 px-1 text-red-300">−{e.no}</span>}
                                    {e.yes > 0 && (
                                        <span className="rounded bg-emerald-950/80 px-1 text-emerald-300">+{e.yes}</span>
                                    )}
                                </span>
                            )}
                            <button
                                onClick={(ev) => {
                                    ev.stopPropagation();
                                    remove(e);
                                }}
                                title={tab === "recent" ? "Take it off the history" : "Clear this search's marks"}
                                className="shrink-0 px-1 text-neutral-500 hover:text-neutral-100"
                            >
                                ✕
                            </button>
                        </div>
                    ))}
                </div>
            )}
            {list.length > 0 && (
                <div className="mt-1 flex justify-end border-t border-neutral-800 px-3 pt-1">
                    <button
                        onClick={() => {
                            if (tab === "recent")
                                void window.api.modelSearchHistoryClear().then(() => setOwn((n) => n + 1));
                            else setConfirmClear(true);
                        }}
                        className="text-neutral-400 hover:text-neutral-100"
                    >
                        {tab === "recent" ? "Clear history" : "Clear all refinements"}
                    </button>
                </div>
            )}
            {confirmClear && (
                <ConfirmDialog
                    title="Clear all refinements"
                    message={`Clear refinements on ${refined.length} search${refined.length === 1 ? "" : "es"}? This can't be undone.`}
                    confirmText="Clear"
                    onConfirm={() => {
                        setConfirmClear(false);
                        void window.api.modelSearchClearAll().then(() => {
                            setOwn((n) => n + 1);
                            onChanged();
                        });
                    }}
                    onCancel={() => setConfirmClear(false)}
                />
            )}
        </div>
    );
}
