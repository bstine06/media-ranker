import { useModelStatus } from "@renderer/hooks/useModelStatus";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePass, isUnfinished, type PassWhich } from "@renderer/contexts/PassContext";
import type { TagCoverageRaw } from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";
import { filterKey } from "@renderer/lib/tagFilters";
import { KINDS, kindName, suggest, tagLefts, type PassKind, type TagLeft } from "@renderer/lib/passSuggest";
import { SORTS, type PassOrder } from "@renderer/lib/sorts";
import type { SortMode } from "@renderer/browse/types/browserTypes";
import { ScopeSummary } from "./ScopeSummary";
import { TagPill } from "./TagPill";
import { TagInput } from "./TagInput";
import { TagRef } from "./InlineRefs";
import { CoverageBar } from "./CoverageBar";

// The pass lobby: the Pass view's home, where a pass starts. Not a dialog,
// so the sidebar's collections and tag filter stay usable: the files come
// from that selection. Resume (an unfinished pass); three kinds of suggested
// run, each a card showing what's coming (click it, or a tag in it to start
// there); and one line for a pass of your own.

const ORDERS: PassOrder[] = ["alphabetical", "rank", "fileSize", "added", "compared", "shuffled"];
const orderLabel = (o: PassOrder) => (o === "shuffled" ? "Shuffled" : SORTS[o].title.replace(/^Sort by /, ""));

const WHICH: [PassWhich, string, string][] = [
    ["needs-firm", "Unanswered", "Files with no answer for the tag yet."],
    [
        "recheck",
        "Recheck",
        "Unanswered files, plus tags and noes set by hand. Skips files a folder or another tag decides.",
    ],
    ["all", "Full audit", "Every file, including those a folder or another tag decides."],
    [
        "model",
        "Model round",
        "Unanswered files, the ones the model is least sure about first. Each video starts at the moment it picked: Space = yes, here.",
    ],
];

/** Tags shown on a card. */
const PREVIEW = 3;

const num = (n: number) => n.toLocaleString();
const files = (n: number) => `${num(n)} file${n === 1 ? "" : "s"}`;
const heading = "text-xs font-medium uppercase tracking-wider text-neutral-500";
const primary = "rounded bg-neutral-200 px-5 py-2 font-medium text-neutral-900 hover:bg-white";

export default function PassLobby({ active }: { active: boolean }): JSX.Element | null {
    const { lobby, updateOwn, startRun, run, resumeRun } = usePass();
    const unfinished = run && isUnfinished(run) ? run : null;
    const { tagMap, activeFilter, loadedFeed, filter } = useTags();
    const { folderPrefixes } = useFolders();
    const { passOrder, setPassOrder, passDirection, setPassDirection } = useSettings();
    const dataVersion = useDataVersion();

    const on = active && !!lobby;
    const scopeKey = JSON.stringify([folderPrefixes, filterKey(activeFilter)]);
    const feedName =
        loadedFeed && filterKey(loadedFeed.tree) === filterKey(filter) ? loadedFeed.name : null;

    // ── What's answered, here and in the library ──
    const [coverage, setCoverage] = useState<{ here: TagCoverageRaw; library: TagCoverageRaw } | null>(null);
    useEffect(() => {
        if (!on) return;
        let gone = false;
        // A moment's wait: ticking several collections reads it once.
        const t = setTimeout(() => {
            Promise.all([window.api.getTagCoverage(folderPrefixes, activeFilter), window.api.getTagCoverage()])
                .then(([here, library]) => !gone && setCoverage({ here, library }))
                .catch(() => {});
        }, 100);
        return () => {
            gone = true;
            clearTimeout(t);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [on, scopeKey, dataVersion, tagMap.size]);
    const lefts = useMemo(
        () => (coverage ? tagLefts(tagMap.values(), coverage.here, coverage.library) : []),
        [coverage, tagMap],
    );
    const totalLeft = lefts.reduce((n, x) => n + x.left, 0);

    // ── Your own ──
    const ownTag = lobby?.tagId != null ? tagMap.get(lobby.tagId) : undefined;
    const which = lobby?.which ?? "needs-firm";
    // A model round is one tag.
    const ownUpper = lobby?.upperId != null && which !== "model" ? tagMap.get(lobby.upperId) : undefined;
    const model = useModelStatus();
    // The model learns from a yes and a no (or goes by the description).
    const hasBothAnswers = (tagId: number) => {
        const c = coverage?.library.tags.find((x) => x.tagId === tagId);
        return !coverage || (!!c && c.yes > 0 && c.firmNo > 0);
    };
    const modelBlock =
        which !== "model"
            ? null
            : !model?.installed
              ? "Model rounds need the Model downloaded (Model view)."
              : model.indexError || model.pausedBy === "error"
                ? "The Model has a problem (see the Model view)."
                : ownTag && !ownTag.description && !hasBothAnswers(ownTag.id)
                  ? "Model rounds on this tag need a description, or at least one yes and one no."
                  : null;
    const [starting, setStarting] = useState(false);
    const [pairing, setPairing] = useState(false);
    const [count, setCount] = useState<number | undefined>(undefined);
    useEffect(() => {
        setCount(undefined);
        if (!on || !ownTag) return;
        let gone = false;
        window.api
            .getPassCounts(folderPrefixes, activeFilter, [{ tagId: ownTag.id, upperId: ownUpper?.id ?? null }], which)
            .then((c) => !gone && setCount(c[0]))
            .catch(() => {});
        return () => {
            gone = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [on, scopeKey, ownTag?.id, ownUpper?.id, which, dataVersion]);

    if (!lobby) return null;

    const byName = (name: string) => [...tagMap.values()].find((t) => t.name === name);
    const resumeRound = unfinished?.tags[unfinished.t];
    const resumeTag = resumeRound ? tagMap.get(resumeRound.tagId) : undefined;
    const resumeUpper = resumeRound?.upperId != null ? tagMap.get(resumeRound.upperId) : undefined;
    const takeOff = (what: () => void) => (
        <button onClick={what} title="Remove" className="px-1 text-xs text-neutral-500 hover:text-neutral-100">
            ✕
        </button>
    );

    return (
        <div className="min-h-0 flex-1 overflow-y-auto bg-neutral-950 text-sm">
            {unfinished && resumeRound && (
                <div className="flex flex-col gap-2 border-b border-neutral-800 px-8 py-4">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <button onClick={resumeRun} className={primary}>
                            Resume
                        </button>
                        {resumeTag && <TagPill tag={resumeTag} applied />}
                        {resumeUpper && <TagPill tag={resumeUpper} applied />}
                        <span className="tabular-nums text-neutral-400">
                            {num(
                                unfinished.pos >= 0
                                    ? unfinished.pos + 1
                                    : resumeRound.started
                                      ? resumeRound.files.length
                                      : 0,
                            )}{" "}
                            / {num(resumeRound.files.length)}
                            {unfinished.kind && ` · ${kindName(unfinished.kind)}`}
                        </span>
                    </div>
                    <ScopeSummary
                        folderPrefixes={unfinished.scope.folderPrefixes}
                        filter={unfinished.scope.filter}
                        feedName={unfinished.scope.feedName}
                    />
                </div>
            )}

            <div className="flex flex-col gap-6 px-8 py-6">
                {/* What applies to everything below. */}
                <div className="flex flex-wrap items-start gap-x-8 gap-y-3">
                    <div className="max-h-40 overflow-y-auto">
                        <ScopeSummary
                            folderPrefixes={folderPrefixes}
                            filter={activeFilter}
                            feedName={feedName}
                            files={coverage?.here.files ?? null}
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <span className="text-neutral-500">Order</span>
                        <select
                            value={passOrder}
                            onChange={(e) => setPassOrder(e.target.value as PassOrder)}
                            className="min-w-0 rounded bg-neutral-800 px-2 py-1 text-neutral-200 outline-none focus:ring-1 focus:ring-neutral-600"
                        >
                            {ORDERS.map((o) => (
                                <option key={o} value={o}>
                                    {orderLabel(o)}
                                </option>
                            ))}
                        </select>
                        {passOrder !== "shuffled" && (
                            <button
                                onClick={() => setPassDirection(passDirection === "down" ? "up" : "down")}
                                title="Reverse the order"
                                className="shrink-0 whitespace-nowrap rounded bg-neutral-800 px-2 py-1 text-neutral-300 hover:text-neutral-100"
                            >
                                {SORTS[passOrder as SortMode].order[passDirection]}
                            </button>
                        )}
                    </div>
                </div>

                {coverage &&
                    (coverage.here.files === 0 ? (
                        <p className="text-neutral-500">No files in the selected collections and filter.</p>
                    ) : lefts.length === 0 ? (
                        <p className="text-neutral-500">No tags have full coverage on.</p>
                    ) : totalLeft === 0 ? (
                        <p className="text-neutral-300">Everything here is covered.</p>
                    ) : (
                        <p className="tabular-nums text-neutral-400">
                            {num(totalLeft)} answer{totalLeft === 1 ? "" : "s"} to go here
                        </p>
                    ))}

                {totalLeft > 0 && (
                    <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(16rem, 1fr))" }}>
                        {KINDS.map(([kind, title]) => (
                            <KindCard
                                key={kind}
                                title={title}
                                kind={kind}
                                list={suggest(kind, lefts).slice(0, PREVIEW)}
                                onStart={(tag, skip) =>
                                    void startRun({ kind, tagId: tag.id, upperId: null, which: "needs-firm", skip })
                                }
                            />
                        ))}
                    </div>
                )}

                {/* Your own: one tag, maybe a second. */}
                <div className="flex flex-col gap-2">
                    <span className={heading}>Your own</span>
                    <div className="flex min-h-[2.5rem] flex-wrap items-center gap-3">
                        {ownTag ? (
                            <span className="flex items-center gap-1">
                                <TagPill tag={ownTag} applied />
                                {takeOff(() => updateOwn({ tagId: ownUpper?.id ?? null, upperId: null }))}
                            </span>
                        ) : (
                            <TagInput
                                exclude={[]}
                                onPick={(name) => {
                                    const tag = byName(name);
                                    if (tag) updateOwn({ tagId: tag.id, upperId: null });
                                }}
                                onCreate={() => {}}
                                className=""
                                placeholder="Tag…"
                            />
                        )}
                        {ownTag &&
                            which !== "model" &&
                            (ownUpper ? (
                                <span className="flex items-center gap-1">
                                    <span className="text-xs text-neutral-500">V</span>
                                    <TagPill tag={ownUpper} applied />
                                    {takeOff(() => updateOwn({ upperId: null }))}
                                </span>
                            ) : pairing ? (
                                <span className="flex items-center gap-1">
                                    <TagInput
                                        exclude={[ownTag]}
                                        onPick={(name) => {
                                            const tag = byName(name);
                                            if (tag && tag.id !== ownTag.id) updateOwn({ upperId: tag.id });
                                            setPairing(false);
                                        }}
                                        onCreate={() => {}}
                                        className=""
                                        placeholder="Secondary tag…"
                                        autoFocus
                                    />
                                    {takeOff(() => setPairing(false))}
                                </span>
                            ) : (
                                <button
                                    onClick={() => setPairing(true)}
                                    title="Answer a second tag alongside this one: V toggles it, E is a no for each tag the file doesn't have"
                                    className="text-neutral-500 hover:text-neutral-200"
                                >
                                    + secondary tag
                                </button>
                            ))}
                        {ownTag && (
                            <>
                                <WhichMenu value={which} count={count} onChange={(w) => updateOwn({ which: w })} />
                                <button
                                    disabled={!!modelBlock || starting}
                                    onClick={() => {
                                        setPairing(false);
                                        setStarting(true);
                                        void startRun({
                                            kind: null,
                                            tagId: ownTag.id,
                                            upperId: ownUpper?.id ?? null,
                                            which,
                                            skip: [],
                                        }).finally(() => setStarting(false));
                                    }}
                                    className={`${primary} ${starting ? "" : "disabled:opacity-40"}`}
                                >
                                    {starting && which === "model" ? "Getting the round ready…" : "Start"}
                                </button>
                                {modelBlock && <span className="text-xs text-amber-200">{modelBlock}</span>}
                            </>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

/** A suggested run: what's coming. A click starts with the first tag; on a
 *  tag, with that one (those above it are passed over). */
function KindCard({
    title,
    kind,
    list,
    onStart,
}: {
    title: string;
    kind: PassKind;
    list: TagLeft[];
    onStart: (tag: TagLeft, skip: number[]) => void;
}): JSX.Element | null {
    if (list.length === 0) return null;
    const detail = (x: TagLeft) =>
        kind === "rare"
            ? `${num(x.left)} left - Only ${files(x.libraryYes)} ${x.libraryYes === 1 ? "has" : "have"} this tag`
            : `${num(x.left)} left`;
    return (
        <div
            role="button"
            onClick={() => onStart(list[0], [])}
            className="flex cursor-pointer flex-col gap-1 rounded-lg border border-neutral-800 bg-neutral-900 p-4 hover:border-neutral-600 hover:bg-neutral-800/60"
        >
            <span className={`${heading} pb-1`}>{title}</span>
            {list.map((x, i) => (
                <button
                    key={x.id}
                    onClick={(e) => {
                        e.stopPropagation();
                        onStart(
                            x,
                            list.slice(0, i).map((y) => y.id),
                        );
                    }}
                    className="-mx-2 flex flex-col gap-2 rounded-md px-2 py-2 text-left hover:bg-neutral-700/60"
                >
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <TagRef name={x.name} />
                        <span className="tabular-nums text-neutral-400">{detail(x)}</span>
                    </span>
                    <CoverageBar yes={x.yes} no={x.no} total={x.files} className="w-full" />
                </button>
            ))}
        </div>
    );
}

/** Your own pass's count, which is also its setting: "840 unanswered ▾". */
function WhichMenu({
    value,
    count,
    onChange,
}: {
    value: PassWhich;
    count: number | undefined;
    onChange: (which: PassWhich) => void;
}): JSX.Element {
    const ref = useRef<HTMLButtonElement>(null);
    const [at, setAt] = useState<{ left: number; top: number } | null>(null);
    useEffect(() => {
        if (!at) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopImmediatePropagation();
            setAt(null);
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [at]);
    const n = count == null ? "…" : num(count);
    const label =
        value === "needs-firm"
            ? `${n} unanswered`
            : value === "recheck"
              ? `${n} to recheck`
              : value === "model"
                ? `${n} · model round`
                : `${n} · full audit`;
    const open = () => {
        const r = ref.current?.getBoundingClientRect();
        // Kept on screen (it's about this tall and wide).
        if (r) setAt({ left: Math.min(r.left, window.innerWidth - 340), top: Math.min(r.bottom + 4, window.innerHeight - 220) });
    };
    return (
        <>
            <button
                ref={ref}
                onClick={open}
                className={`rounded px-1.5 py-0.5 tabular-nums hover:bg-neutral-700/60 ${
                    value === "needs-firm" ? "text-neutral-400" : "text-amber-200"
                }`}
            >
                {label} <span className="text-neutral-500">▾</span>
            </button>
            {at &&
                createPortal(
                    <div className="fixed inset-0 z-50" onMouseDown={() => setAt(null)}>
                        <div
                            className="absolute flex w-80 flex-col rounded-md border border-neutral-700 bg-neutral-900 py-1 text-sm shadow-2xl"
                            style={at}
                            onMouseDown={(e) => e.stopPropagation()}
                        >
                            {WHICH.map(([w, name, hint]) => (
                                <button
                                    key={w}
                                    onClick={() => {
                                        onChange(w);
                                        setAt(null);
                                    }}
                                    className="flex flex-col items-start px-3 py-1.5 text-left hover:bg-neutral-800"
                                >
                                    <span className={w === value ? "font-medium text-white" : "text-neutral-300"}>
                                        {w === value && "✓ "}
                                        {name}
                                    </span>
                                    <span className="text-xs text-neutral-500">{hint}</span>
                                </button>
                            ))}
                        </div>
                    </div>,
                    document.body,
                )}
        </>
    );
}
