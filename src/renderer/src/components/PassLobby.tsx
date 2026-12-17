import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePass, isUnfinished, type PassWhich } from "@renderer/contexts/PassContext";
import type { TagCoverageRaw } from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";
import { filterKey } from "@renderer/lib/tagFilters";
import {
    KINDS,
    kindName,
    leftOf,
    suggest,
    tagLefts,
    type ModelKind,
    type PassKind,
    type TagLeft,
} from "@renderer/lib/passSuggest";
import { SORTS, type PassOrder } from "@renderer/lib/sorts";
import type { SortMode } from "@renderer/browse/types/browserTypes";
import { ScopeSummary } from "./ScopeSummary";
import { TagPill } from "./TagPill";
import { TagInput } from "./TagInput";
import { TagRef } from "./InlineRefs";
import { CoverageBar } from "./CoverageBar";
import type { DbFile, TierSize } from "@renderer/shared/types/types";
import { startCull, cullCount, type CullRound } from "@renderer/lib/cull";
import { typedTier } from "@renderer/lib/tierSize";
import { useModelSkills } from "@renderer/hooks/useModelSkills";
import DupLobby from "./DupLobby";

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
        "doubts",
        "Doubts",
        "Answers the Model thinks may be slips, likeliest first. Only tags it can see; an answer looked at here isn't doubted again.",
    ],
    [
        "suggested",
        "Suggestions",
        "Unanswered files the Model thinks should have the tag, likeliest first. Only tags it can see.",
    ],
];

type DoubtLevel = "strict" | "normal" | "loose";
const LEVELS: [DoubtLevel, string][] = [
    ["strict", "Strict"],
    ["normal", "Normal"],
    ["loose", "Loose"],
];
/** A tag's doubts still standing here (or its suggestions still
 *  unanswered), per level. */
type DoubtRow = { tagId: number } & Record<DoubtLevel, number>;

/** Tags shown on a card. */
const PREVIEW = 3;

const num = (n: number) => n.toLocaleString();
const files = (n: number) => `${num(n)} file${n === 1 ? "" : "s"}`;
const heading = "text-xs font-medium uppercase tracking-wider text-neutral-500";
const primary = "rounded bg-neutral-200 px-5 py-2 font-medium text-neutral-900 hover:bg-white";

export default function PassLobby({
    active,
    onStartCull,
    onStartDuplicates,
}: {
    active: boolean;
    /** Start a cull round (see lib/cull). */
    onStartCull: (round: CullRound) => void;
    /** Start a duplicates round (see lib/dupRound). */
    onStartDuplicates: (groups: DbFile[][]) => void;
}): JSX.Element | null {
    const { lobby, updateOwn, startRun, run, resumeRun } = usePass();
    const unfinished = run && isUnfinished(run) ? run : null;
    const { tagMap, activeFilter } = useTags();
    const { folderPrefixes } = useFolders();
    const { passOrder, setPassOrder, passDirection, setPassDirection, doubtLevel } = useSettings();
    const dataVersion = useDataVersion();

    const on = active && !!lobby;
    const scopeKey = JSON.stringify([folderPrefixes, filterKey(activeFilter)]);

    // ── Doubts: tags with answers the Model thinks may be slips ──
    // Asking also starts checking tags that need it; when that's done the
    // list is read again.
    const [checked, setChecked] = useState(0);
    useEffect(() => window.api.onModelSkills((x) => x.done && setChecked((n) => n + 1)), []);
    // While they run, the Model section says so.
    const checking = useModelSkills()?.checking ?? null;
    const [doubts, setDoubts] = useState<DoubtRow[]>([]);
    // ── Suggestions: tags with unanswered files the Model thinks have it ──
    const [suggested, setSuggested] = useState<DoubtRow[]>([]);
    useEffect(() => {
        if (!on) return;
        let gone = false;
        window.api
            .getDoubtTags(folderPrefixes, activeFilter)
            .then((rows) => !gone && setDoubts(rows.filter((r) => tagMap.has(r.tagId))))
            .catch(() => {});
        window.api
            .getSuggestTags(folderPrefixes, activeFilter)
            .then((rows) => !gone && setSuggested(rows.filter((r) => tagMap.has(r.tagId))))
            .catch(() => {});
        return () => {
            gone = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [on, scopeKey, dataVersion, checked, tagMap.size]);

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
    // (A model round, saved as the choice before they were removed: Unanswered.)
    const which: PassWhich = (lobby?.which as string) === "model" ? "needs-firm" : (lobby?.which ?? "needs-firm");
    const ownUpper = lobby?.upperId != null ? tagMap.get(lobby.upperId) : undefined;
    const [pairing, setPairing] = useState(false);
    const [passCount, setCount] = useState<number | undefined>(undefined);
    const modelRows = which === "doubts" ? doubts : which === "suggested" ? suggested : null;
    const ownDoubts = ownTag && modelRows ? modelRows.find((r) => r.tagId === ownTag.id) : undefined;
    const count = modelRows ? (ownDoubts?.[doubtLevel] ?? 0) : passCount;
    useEffect(() => {
        setCount(undefined);
        if (!on || !ownTag || which === "doubts" || which === "suggested") return;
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
                            files={coverage?.here.files ?? null}
                        />
                    </div>
                    <div className="flex items-center gap-2">
                        <span className="text-neutral-500" title="The order files come in during a tag round (a cull always goes worst first)">
                            Tag round order
                        </span>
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
                                list={suggest(kind, lefts).slice(0, PREVIEW)}
                                detail={(x) => kindDetail(kind, x)}
                                onStart={(tag, skip) =>
                                    void startRun({ kind, tagId: tag.id, upperId: null, which: "needs-firm", skip })
                                }
                            />
                        ))}
                    </div>
                )}

                <CullSection active={on} scopeKey={scopeKey} dataVersion={dataVersion} onStart={onStartCull} />
                <DupLobby active={on} onStart={onStartDuplicates} />

                {coverage && (
                    <ModelSection
                        doubts={doubts}
                        suggested={suggested}
                        checking={checking}
                        coverage={coverage}
                        onStart={(kind, tagId, skip) =>
                            void startRun({ kind, tagId, upperId: null, which: kind, skip })
                        }
                    />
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
                                {modelRows && <DoubtLevelSwitch counts={ownDoubts} />}
                                <button
                                    onClick={() => {
                                        setPairing(false);
                                        void startRun({
                                            kind: null,
                                            tagId: ownTag.id,
                                            upperId: ownUpper?.id ?? null,
                                            which,
                                            skip: [],
                                        });
                                    }}
                                    className={primary}
                                >
                                    Start
                                </button>
                            </>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

/** The Model's cards: Doubts (answers it thinks may be slips) and
 *  Suggestions (unanswered files it thinks have the tag), as the suggested
 *  runs' cards, under one Strict · Normal · Loose switch. Tags with the
 *  most to look at first. Nothing shows while there are none at any level,
 *  unless tags are being checked (more may come): then a line says so. */
function ModelSection({
    doubts,
    suggested,
    checking,
    coverage,
    onStart,
}: {
    doubts: DoubtRow[];
    suggested: DoubtRow[];
    checking: { done: number; total: number } | null;
    coverage: { here: TagCoverageRaw; library: TagCoverageRaw };
    onStart: (kind: ModelKind, tagId: number, skip: number[]) => void;
}): JSX.Element | null {
    const { tagMap } = useTags();
    const { doubtLevel } = useSettings();
    const note = checking && (
        <span className="flex items-center gap-2 text-xs text-neutral-400">
            Checking tags · {num(checking.done)} of {num(checking.total)}
            <span className="h-0.5 w-16 overflow-hidden rounded bg-neutral-700">
                <span
                    className="block h-full bg-neutral-300 transition-[width] duration-300"
                    style={{ width: `${checking.total ? (checking.done / checking.total) * 100 : 0}%` }}
                />
            </span>
        </span>
    );
    if (doubts.length === 0 && suggested.length === 0) {
        if (!note) return null;
        return (
            <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className={heading}>Model</span>
                    {note}
                </div>
            </div>
        );
    }
    const all = [...doubts, ...suggested];
    const total = (level: DoubtLevel) => all.reduce((n, r) => n + r[level], 0);
    const lefts = (rows: DoubtRow[]): TagLeft[] =>
        rows
            .filter((r) => r[doubtLevel] > 0 && tagMap.has(r.tagId))
            .sort((a, b) => b[doubtLevel] - a[doubtLevel])
            .slice(0, PREVIEW)
            .map((r) => ({ ...leftOf(tagMap.get(r.tagId)!, coverage.here, coverage.library), count: r[doubtLevel] }));
    const card = (kind: ModelKind, rows: DoubtRow[], one: string, many: string) => (
        <KindCard
            title={kindName(kind)}
            list={lefts(rows)}
            detail={(x) => `${num(x.count ?? 0)} ${x.count === 1 ? one : many}`}
            empty="None at this level."
            onStart={(tag, skip) => onStart(kind, tag.id, skip)}
        />
    );
    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className={heading}>Model</span>
                <DoubtLevelSwitch counts={{ strict: total("strict"), normal: total("normal"), loose: total("loose") }} />
                {note}
            </div>
            <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(16rem, 1fr))" }}>
                {card("doubts", doubts, "doubt", "doubts")}
                {card("suggested", suggested, "suggested", "suggested")}
            </div>
        </div>
    );
}

/** How sure the Model must be to doubt an answer; each with its count. */
function DoubtLevelSwitch({ counts }: { counts: Record<DoubtLevel, number> | undefined }): JSX.Element {
    const { doubtLevel, setDoubtLevel } = useSettings();
    return (
        <span className="flex items-center gap-0.5 rounded bg-neutral-900 p-0.5">
            {LEVELS.map(([level, name]) => (
                <button
                    key={level}
                    onClick={() => setDoubtLevel(level)}
                    className={`rounded px-2 py-0.5 ${
                        level === doubtLevel ? "bg-neutral-700 text-white" : "text-neutral-400 hover:text-neutral-200"
                    }`}
                >
                    {name}
                    <span className="ml-1.5 tabular-nums text-neutral-400">{num(counts?.[level] ?? 0)}</span>
                </button>
            ))}
        </span>
    );
}

/** A suggested run: what's coming. A click starts with the first tag; on a
 *  tag, with that one (those above it are passed over). */
function KindCard({
    title,
    list,
    detail,
    empty,
    onStart,
}: {
    title: string;
    list: TagLeft[];
    /** A tag's line beside its name. */
    detail: (x: TagLeft) => string;
    /** Shown when there are no tags; without it, no card. */
    empty?: string;
    onStart: (tag: TagLeft, skip: number[]) => void;
}): JSX.Element | null {
    if (list.length === 0) {
        if (!empty) return null;
        return (
            <div className="flex flex-col gap-1 rounded-lg border border-neutral-800 bg-neutral-900 p-4">
                <span className={`${heading} pb-1`}>{title}</span>
                <span className="py-2 text-neutral-500">{empty}</span>
            </div>
        );
    }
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

/** A suggested run's tag line. */
const kindDetail = (kind: PassKind, x: TagLeft) =>
    kind === "rare"
        ? `${num(x.left)} left - Only ${files(x.libraryYes)} ${x.libraryYes === 1 ? "has" : "have"} this tag`
        : `${num(x.left)} left`;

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
              : value === "doubts"
                ? `${n} doubt${count === 1 ? "" : "s"}`
                : value === "suggested"
                  ? `${n} suggested`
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

/**
 * Cull: the lowest-ranked files here, worst first, to delete or keep (see
 * lib/cull). Its size: a % of the ranked files here or a number of them,
 * kept for next time.
 */
function CullSection({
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
