import { useEffect, useState } from "react";

// Under Browse's empty search box: searches used lately. A click or ↑ / ↓ +
// Enter runs one; ✕ takes it off the history. Mouse down in here keeps the
// box focused, so the menu stays open.

export default function SearchHistory({
    onPick,
    onClose,
    version,
}: {
    onPick: (text: string) => void;
    onClose: () => void;
    /** Changes when a search is recorded. */
    version: number;
}): JSX.Element {
    const [list, setList] = useState<string[]>([]);
    const [at, setAt] = useState(0);
    const [own, setOwn] = useState(0);
    useEffect(() => {
        let stale = false;
        void window.api.modelSearchHistory().then((h) => {
            if (!stale) setList(h);
        });
        return () => {
            stale = true;
        };
    }, [version, own]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "ArrowDown") setAt((i) => Math.min(list.length - 1, i + 1));
            else if (e.key === "ArrowUp") setAt((i) => Math.max(0, i - 1));
            else if (e.key === "Enter" && list[at]) onPick(list[at]);
            else if (e.key === "Escape") onClose();
            else return;
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [list, at, onPick, onClose]);

    return (
        <div
            className="absolute left-0 right-0 top-full z-40 mt-1 rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
            onMouseDown={(e) => e.preventDefault()}
        >
            <p className="border-b border-neutral-800 px-3 pb-1 text-neutral-400">Recent</p>
            {list.length === 0 ? (
                <p className="px-3 py-2 text-neutral-500">No searches yet.</p>
            ) : (
                <div className="max-h-80 overflow-y-auto">
                    {list.map((text, i) => (
                        <div
                            key={text}
                            onMouseEnter={() => setAt(i)}
                            onClick={() => onPick(text)}
                            className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 ${
                                i === at ? "bg-neutral-800" : ""
                            }`}
                        >
                            <span className="min-w-0 flex-1 truncate text-neutral-200">{text}</span>
                            <button
                                onClick={(ev) => {
                                    ev.stopPropagation();
                                    void window.api.modelSearchHistoryRemove(text).then(() => setOwn((n) => n + 1));
                                }}
                                title="Take it off the history"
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
                        onClick={() => void window.api.modelSearchHistoryClear().then(() => setOwn((n) => n + 1))}
                        className="text-neutral-400 hover:text-neutral-100"
                    >
                        Clear history
                    </button>
                </div>
            )}
        </div>
    );
}
