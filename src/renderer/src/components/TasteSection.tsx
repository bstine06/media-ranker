import { useEffect, useState } from "react";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useTags } from "@renderer/contexts/TagsContext";
import { filterKey } from "@renderer/lib/tagFilters";
import ThumbnailImage from "@renderer/shared/components/ThumbnailImage";
import type { TagLean, TasteState, WordLean } from "@renderer/shared/types/types";

// Stats → Taste: what the Model learned from the picks in the selection
// (main/taste.ts): how often it guesses a pick, the words that go with
// ranking high and low (each with files as proof), the tags that do, and
// phrases added to test. Near a coin flip it says so and shows no words.

const count = (n: number): string => Math.round(n).toLocaleString();
const pct = (x: number): string => `${Math.round(x * 100)}%`;
/** Fewer picks than this: nothing learned (main/tasteMath.ts MIN_PICKS). */
const MIN_PICKS = 60;
/** As main/tasteMath.ts minLean and isNoise. */
const minLean = (n: number): number => Math.max(0.12, 3 / Math.sqrt(Math.max(1, n)));
const isNoise = (accuracy: number, n: number): boolean =>
    accuracy < 0.55 || (accuracy - 0.5) / Math.sqrt(0.25 / n) < 2;

const heading = "text-xs font-medium uppercase tracking-wider text-neutral-500";

export default function TasteSection({ active }: { active: boolean }): JSX.Element | null {
    const { folderPrefixes } = useFolders();
    const { activeFilter, tagMap } = useTags();
    const dataVersion = useDataVersion();
    const [taste, setTaste] = useState<TasteState | null>(null);
    const [learned, setLearned] = useState(0);
    const [phrase, setPhrase] = useState("");
    const scope = JSON.stringify([folderPrefixes, filterKey(activeFilter)]);

    useEffect(() => {
        const offLearned = window.api.onTasteLearned(() => setLearned((n) => n + 1));
        const offStatus = window.api.onTasteStatus(() => setLearned((n) => n + 1));
        return () => {
            offLearned();
            offStatus();
        };
    }, []);
    useEffect(() => {
        if (!active) return;
        let live = true;
        window.api
            .tasteGet(folderPrefixes, activeFilter)
            .then((t) => live && setTaste(t))
            .catch(() => {});
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, scope, dataVersion, learned]);

    if (!taste) return null;
    const r = taste.result;
    const noise = r?.accuracy != null && isNoise(r.accuracy, r.picks);
    const showWords = !!r && r.accuracy != null && !noise;
    const progress = taste.progress && taste.progress.total > 0 ? taste.progress.done / taste.progress.total : null;
    const addPhrase = () => {
        const text = phrase.trim();
        if (!text) return;
        setPhrase("");
        void window.api.tasteOwn(text, true, folderPrefixes, activeFilter);
    };

    return (
        <div className="max-w-3xl space-y-5">
            <div className="space-y-1">
                <h3 className="text-sm font-semibold text-neutral-200">Taste</h3>
                <p className="text-xs text-neutral-500">
                    What goes with ranking high and low in {folderPrefixes || activeFilter ? "the selection" : "the whole library"},
                    from your picks in Compare.
                </p>
            </div>

            {taste.noModel ? (
                <p className="text-sm text-neutral-400">The words need the Model (Settings → Model). Tags below don't.</p>
            ) : !r ? (
                <p className="text-sm text-neutral-400">{taste.running ? "Learning from your picks…" : "Not learned yet."}</p>
            ) : r.error ? (
                <p className="text-sm text-red-300">Couldn't learn: {r.error}</p>
            ) : r.accuracy == null ? (
                <p className="text-sm text-neutral-400">
                    Not enough picks here yet: {count(r.picks)} of {MIN_PICKS}
                    <span className="text-neutral-500"> (picks where the Model has read both files)</span>
                </p>
            ) : (
                <p className="text-sm text-neutral-300">
                    Learned from {count(r.picks)} picks · guesses your pick{" "}
                    <span className="font-semibold tabular-nums text-white">{pct(r.accuracy)}</span> of the time
                    {noise && (
                        <span className="text-neutral-500">
                            {" "}
                            · about a coin flip: what you pick here isn't something it can see, so no words
                        </span>
                    )}
                </p>
            )}
            {taste.running && (
                <div className="flex items-center gap-2 text-xs text-neutral-500">
                    {r ? "Learning again" : "Learning"}
                    {progress != null && (
                        <span className="h-0.5 w-24 overflow-hidden rounded bg-neutral-700">
                            <span
                                className="block h-full bg-neutral-300 transition-[width] duration-300"
                                style={{ width: `${progress * 100}%` }}
                            />
                        </span>
                    )}
                </div>
            )}

            {showWords && (
                <div className="grid grid-cols-2 gap-6">
                    <WordColumn title="Ranks high" words={r!.high ?? []} hashes={taste.hashes} />
                    <WordColumn title="Ranks low" words={r!.low ?? []} hashes={taste.hashes} />
                </div>
            )}

            {(taste.tags.high.length > 0 || taste.tags.low.length > 0) && (
                <div className="grid grid-cols-2 gap-6">
                    <TagColumn title="Tags that rank high" tags={taste.tags.high} side="high" names={tagMap} />
                    <TagColumn title="Tags that rank low" tags={taste.tags.low} side="low" names={tagMap} />
                </div>
            )}

            {!taste.noModel && (
                <div className="space-y-2">
                    <span className={heading}>Test a phrase</span>
                    <input
                        value={phrase}
                        onChange={(e) => setPhrase(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") addPhrase();
                        }}
                        placeholder="e.g. film grain"
                        className="block w-72 rounded-md border border-neutral-700 bg-neutral-900 px-2.5 py-1.5 text-sm text-neutral-200 placeholder:text-neutral-600 focus:border-neutral-500 focus:outline-none"
                    />
                    {(r?.own ?? []).length > 0 && (
                        <ul className="space-y-2">
                            {r!.own!.map((w) => (
                                <li key={w.text} className="flex items-center gap-3 text-sm">
                                    <span className="text-neutral-200">{w.text}</span>
                                    <span className="text-xs text-neutral-500">{ownLean(w, r!.files, showWords)}</span>
                                    <Proof ids={w.files} hashes={taste.hashes} />
                                    <button
                                        onClick={() => void window.api.tasteOwn(w.text, false, folderPrefixes, activeFilter)}
                                        title="Remove"
                                        className="text-neutral-600 hover:text-neutral-300"
                                    >
                                        ×
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </div>
    );
}

/** What a phrase added to test says. */
function ownLean(w: WordLean, files: number, trusted: boolean): string {
    if (!trusted) return "can't tell here";
    if (Math.abs(w.r) < minLean(files)) return "no pull either way";
    return `${w.r > 0 ? "ranks high" : "ranks low"}${Math.abs(w.r) >= 0.3 ? "" : " · slightly"}`;
}

function WordColumn({ title, words, hashes }: { title: string; words: WordLean[]; hashes: Record<number, string> }) {
    return (
        <div className="space-y-2">
            <span className={heading}>{title}</span>
            {words.length === 0 ? (
                <p className="text-xs text-neutral-500">No word stands out.</p>
            ) : (
                <ul className="space-y-2.5">
                    {words.map((w) => (
                        <li key={w.text} className="flex items-center justify-between gap-3">
                            <span className="min-w-0 truncate text-sm text-neutral-200" title={w.text}>
                                {w.text}
                                {Math.abs(w.r) < 0.3 && <span className="text-xs text-neutral-500"> · slightly</span>}
                            </span>
                            <Proof ids={w.files} hashes={hashes} />
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

/** Files that show a word: proof it's real, not something to sort. */
function Proof({ ids, hashes }: { ids: number[]; hashes: Record<number, string> }) {
    return (
        <span className="flex flex-shrink-0 gap-1">
            {ids.map((id) =>
                hashes[id] ? (
                    <ThumbnailImage key={id} contentHash={hashes[id]} className="h-9 w-9 rounded object-cover" />
                ) : null,
            )}
        </span>
    );
}

function TagColumn({
    title,
    tags,
    side,
    names,
}: {
    title: string;
    tags: TagLean[];
    side: "high" | "low";
    names: Map<number, { name: string }>;
}) {
    return (
        <div className="space-y-2">
            <span className={heading}>{title}</span>
            {tags.length === 0 ? (
                <p className="text-xs text-neutral-500">None stand out.</p>
            ) : (
                <ul className="space-y-1.5">
                    {tags.map((t) => (
                        <li key={t.tagId} className="flex items-baseline justify-between gap-3 text-sm">
                            <span className="truncate text-neutral-200">{names.get(t.tagId)?.name ?? "?"}</span>
                            <span className="flex-shrink-0 text-xs tabular-nums text-neutral-500">
                                {count(t.files)} files · on average{" "}
                                {side === "high" ? `top ${pct(t.place)}` : `bottom ${pct(1 - t.place)}`}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
