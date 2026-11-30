import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    usePass,
    tagPosition,
    slotTagIds,
    countSlots,
    type PassWhich,
    type LobbySlot,
} from "@renderer/contexts/PassContext";
import type { TagCoverageRaw } from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";
import { filterKey } from "@renderer/lib/tagFilters";
import { SORTS, type PassOrder } from "@renderer/lib/sorts";
import type { SortMode } from "@renderer/browse/types/browserTypes";
import { ScopeSummary } from "./ScopeSummary";
import { TagPill } from "./TagPill";
import { TagInput } from "./TagInput";
import { TagRef } from "./InlineRefs";

// The pass lobby: the Pass view's home, where a pass is set up. Not a
// dialog, so the sidebar's collections and tag filter stay usable: the files
// come from that selection. Left: Resume (an unfinished pass), tag search
// and suggested tags for the selection. Right: the pass being built.
// Suggestions only ever count unanswered files, whatever an entry's own
// setting (Unanswered / Recheck / Full audit) is.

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
];

/** Suggestions per row. */
const PER_ROW = 3;
/** Tags tried for an entry's partner suggestion. */
const PARTNER_TRIES = 25;

const num = (n: number) => n.toLocaleString();
const files = (n: number) => `${num(n)} file${n === 1 ? "" : "s"}`;
const slotKey = (x: LobbySlot) => `${x.tagId}/${x.upperId ?? ""}/${x.which}`;

const heading = "text-xs font-medium uppercase tracking-wider text-neutral-500";

/** A tag's share of a selection (and of the library). */
interface Left {
    id: number;
    name: string;
    left: number;
    libraryLeft: number;
    libraryYes: number;
}

export default function PassLobby({ active }: { active: boolean }): JSX.Element | null {
    const { lobby, updateLobby, startRun, run, resumeRun } = usePass();
    const unfinished = run && run.t < run.tags.length ? run : null;
    const tp = unfinished ? tagPosition(unfinished) : null;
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

    const lefts = useMemo<Left[]>(() => {
        if (!coverage) return [];
        const { here, library } = coverage;
        const hereBy = new Map(here.tags.map((t) => [t.tagId, t]));
        const libraryBy = new Map(library.tags.map((t) => [t.tagId, t]));
        return [...tagMap.values()].map((tag) => {
            const h = hereBy.get(tag.id);
            const l = libraryBy.get(tag.id);
            return {
                id: tag.id,
                name: tag.name,
                left: here.files - (h ? h.yes + h.firmNo : 0),
                libraryLeft: library.files - (l ? l.yes + l.firmNo : 0),
                libraryYes: l?.yes ?? 0,
            };
        });
    }, [coverage, tagMap]);
    const totalLeft = lefts.reduce((n, x) => n + x.left, 0);

    // ── The pass being built ──
    const slots = useMemo(
        () =>
            (lobby?.slots ?? [])
                .filter((x) => tagMap.has(x.tagId))
                .map((x) => (x.upperId != null && !tagMap.has(x.upperId) ? { ...x, upperId: null } : x)),
        [lobby?.slots, tagMap],
    );
    // Every tag in the job (each can only be in it once).
    const used = useMemo(
        () => slotTagIds(slots).map((id) => tagMap.get(id)).filter((t): t is NonNullable<typeof t> => !!t),
        [slots, tagMap],
    );
    const usedKey = used.map((t) => t.id).join(",");
    const slotsKey = slots.map(slotKey).join(",");
    // Each entry's list size (later ones may shrink as earlier ones answer
    // them). A pair's is files needing an answer for either.
    const [counts, setCounts] = useState<Record<string, number>>({});
    useEffect(() => {
        if (!on || slots.length === 0) return;
        let gone = false;
        countSlots({ folderPrefixes, filter: activeFilter }, slots)
            .then((c) => {
                if (!gone) setCounts(Object.fromEntries(slots.map((x, i) => [slotKey(x), c[i]])));
            })
            .catch(() => {});
        return () => {
            gone = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [on, scopeKey, slotsKey, dataVersion]);
    const total = slots.reduce((n, x) => n + (counts[slotKey(x)] ?? 0), 0);

    // ── Suggestions: three kinds, each tag in one only, none already in ──
    const rows = useMemo(() => {
        const inScope = coverage?.here.files ?? 0;
        const usedIds = new Set(usedKey ? usedKey.split(",").map(Number) : []);
        const open = lefts.filter((x) => x.left > 0 && !usedIds.has(x.id));
        const taken = new Set<number>();
        const take = (list: Left[], by: (a: Left, b: Left) => number) => {
            const best = list
                .filter((x) => !taken.has(x.id))
                .sort((a, b) => by(a, b) || a.name.localeCompare(b.name))
                .slice(0, PER_ROW);
            best.forEach((x) => taken.add(x.id));
            return best;
        };
        return [
            {
                title: "Most unanswered",
                tags: take(open, (a, b) => b.left - a.left || b.libraryLeft - a.libraryLeft),
                detail: (x: Left) => `${num(x.left)} left`,
            },
            {
                // (Something's answered here: not a tag that's all to do.)
                title: "Almost done",
                tags: take(
                    open.filter((x) => x.left < inScope),
                    (a, b) => a.left - b.left,
                ),
                detail: (x: Left) => `${num(x.left)} left`,
            },
            {
                // From one yes: a new tag has none, and isn't rare.
                title: "Rare",
                tags: take(
                    open.filter((x) => x.libraryYes > 0),
                    (a, b) => a.libraryYes - b.libraryYes || b.left - a.left,
                ),
                detail: (x: Left) =>
                    `${num(x.left)} left - Only ${files(x.libraryYes)} ${x.libraryYes === 1 ? "has" : "have"} this tag`,
            },
        ].filter((r) => r.tags.length > 0);
    }, [lefts, coverage, usedKey]);

    // ── Reordering by dragging ──
    const listRef = useRef<HTMLDivElement>(null);
    const dragFrom = useRef<number | null>(null);
    /** Where a dragged entry would go: before this one (or at the end). */
    const [dropAt, setDropAt] = useState<number | null>(null);

    if (!lobby) return null;

    const setSlots = (next: LobbySlot[]) => updateLobby({ slots: next });
    const patch = (i: number, p: Partial<LobbySlot>) =>
        setSlots(slots.map((x, k) => (k === i ? { ...x, ...p } : x)));
    const addId = (id: number) => {
        if (!used.some((u) => u.id === id)) setSlots([...slots, { tagId: id, upperId: null, which: "needs-firm" }]);
    };
    const byName = (name: string) => [...tagMap.values()].find((t) => t.name === name);
    const endDrag = () => {
        dragFrom.current = null;
        setDropAt(null);
    };
    const drop = () => {
        const from = dragFrom.current;
        if (from != null && dropAt != null) {
            const next = [...slots];
            const [moved] = next.splice(from, 1);
            next.splice(dropAt > from ? dropAt - 1 : dropAt, 0, moved);
            setSlots(next);
        }
        endDrag();
    };
    const resumeTag = unfinished ? tagMap.get(unfinished.tags[unfinished.t].tagId) : undefined;

    return (
        <div className="flex min-h-0 flex-1 bg-neutral-950 text-sm">
            {/* ── Left: resume, search, suggestions ── */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto border-r border-neutral-800">
                {unfinished && tp && (
                    <div className="flex flex-col gap-2 border-b border-neutral-800 px-6 py-4">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                            <button
                                onClick={resumeRun}
                                className="rounded bg-neutral-200 px-5 py-2 font-medium text-neutral-900 hover:bg-white"
                            >
                                Resume
                            </button>
                            {resumeTag && <TagPill tag={resumeTag} applied />}
                            <span className="tabular-nums text-neutral-400">
                                {num(Math.max(0, unfinished.pos + 1))} /{" "}
                                {num(unfinished.tags[unfinished.t].files?.length ?? 0)}
                                {(tp.of > 1 || tp.rest) && ` · tag ${tp.n} of ${tp.of}`}
                                {tp.rest && " (rest)"}
                            </span>
                        </div>
                        <ScopeSummary
                            folderPrefixes={unfinished.scope.folderPrefixes}
                            filter={unfinished.scope.filter}
                            feedName={unfinished.scope.feedName}
                        />
                    </div>
                )}
                <div className="flex max-w-3xl flex-col gap-6 px-6 py-5">
                    <TagInput
                        exclude={used}
                        onPick={(name) => {
                            const tag = byName(name);
                            if (tag) addId(tag.id);
                        }}
                        onCreate={() => {}}
                        className=""
                        placeholder="Search tags…"
                    />
                    {coverage &&
                        (coverage.here.files === 0 ? (
                            <p className="text-neutral-500">No files in the selected collections and filter.</p>
                        ) : totalLeft === 0 ? (
                            <p className="text-neutral-300">Everything here is covered.</p>
                        ) : (
                            <p className="tabular-nums text-neutral-400">
                                {num(totalLeft)} answer{totalLeft === 1 ? "" : "s"} to go here
                            </p>
                        ))}
                    {totalLeft > 0 && rows.length === 0 && (
                        <p className="text-neutral-500">Every tag with files left is in the pass.</p>
                    )}
                    {rows.map((r) => (
                        <div key={r.title} className="flex flex-col gap-1">
                            <span className={heading}>{r.title}</span>
                            {r.tags.map((x) => (
                                <button
                                    key={x.id}
                                    onClick={() => addId(x.id)}
                                    className="-mx-3 flex items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-neutral-800/70"
                                >
                                    <TagRef name={x.name} />
                                    <span className="tabular-nums text-neutral-400">{r.detail(x)}</span>
                                </button>
                            ))}
                        </div>
                    ))}
                </div>
            </div>

            {/* ── Right: the pass ── */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-neutral-900">
                <div className="flex flex-col gap-3 border-b border-neutral-800 px-6 py-4">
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

                <div
                    ref={listRef}
                    className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
                    onDragOver={(e) => {
                        if (dragFrom.current == null) return;
                        e.preventDefault();
                        const els = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])];
                        const at = els.findIndex((el) => {
                            const r = el.getBoundingClientRect();
                            return e.clientY < r.top + r.height / 2;
                        });
                        setDropAt(at < 0 ? els.length : at);
                    }}
                    onDrop={(e) => {
                        if (dragFrom.current == null) return;
                        e.preventDefault();
                        drop();
                    }}
                >
                    {slots.length === 0 && (
                        <p className="px-3 py-2 text-neutral-500">Click a suggestion or search for a tag to add it.</p>
                    )}
                    {slots.map((x, i) => (
                        <div
                            key={x.tagId}
                            data-entry
                            className={`border-t-2 ${dropAt === i ? "border-blue-500" : "border-transparent"} ${
                                dropAt === slots.length && i === slots.length - 1
                                    ? "border-b-2 border-b-blue-500"
                                    : "border-b-2 border-b-transparent"
                            }`}
                        >
                            <Entry
                                slot={x}
                                index={i}
                                count={counts[slotKey(x)]}
                                on={on}
                                scopeKey={scopeKey}
                                usedKey={usedKey}
                                lefts={lefts}
                                onPatch={(p) => patch(i, p)}
                                onRemove={() => setSlots(slots.filter((_, k) => k !== i))}
                                onDragStart={() => (dragFrom.current = i)}
                                onDragEnd={endDrag}
                            />
                        </div>
                    ))}
                </div>

                <div className="flex items-center gap-4 border-t border-neutral-800 px-6 py-4">
                    <button
                        onClick={() => void startRun()}
                        disabled={slots.length === 0}
                        className={`rounded px-8 py-2 font-medium transition-colors ${
                            slots.length === 0
                                ? "cursor-default bg-neutral-800 text-neutral-600"
                                : "bg-neutral-200 text-neutral-900 hover:bg-white"
                        }`}
                    >
                        Start
                    </button>
                    {slots.length > 0 && (
                        <span
                            className="tabular-nums text-neutral-400"
                            title={slots.length > 1 ? "Later tags can shrink as earlier ones answer them." : undefined}
                        >
                            {slots.length > 1 && "About "}
                            {files(total)}
                        </span>
                    )}
                </div>
            </div>
        </div>
    );
}

/** One entry of the pass: its tag (or pair), and which files. */
function Entry({
    slot,
    index,
    count,
    on,
    scopeKey,
    usedKey,
    lefts,
    onPatch,
    onRemove,
    onDragStart,
    onDragEnd,
}: {
    slot: LobbySlot;
    index: number;
    count: number | undefined;
    on: boolean;
    scopeKey: string;
    usedKey: string;
    lefts: Left[];
    onPatch: (p: Partial<LobbySlot>) => void;
    onRemove: () => void;
    onDragStart: () => void;
    onDragEnd: () => void;
}): JSX.Element | null {
    const { tagMap, activeFilter } = useTags();
    const { folderPrefixes } = useFolders();
    const lower = tagMap.get(slot.tagId);
    const upper = slot.upperId != null ? tagMap.get(slot.upperId) : undefined;
    const [pairing, setPairing] = useState(false);

    // A partner worth answering along with it: a related tag (often on the
    // same files), else one of its category. Only for unanswered files.
    const wanted = on && slot.upperId == null && slot.which === "needs-firm";
    const [partner, setPartner] = useState<{ tagId: number; shared: number } | null>(null);
    useEffect(() => {
        setPartner(null);
        if (!wanted || !lower || lefts.length === 0) return;
        let gone = false;
        void (async () => {
            try {
                const related = (await window.api.getRelatedTags(slot.tagId)).map((r) => r.id);
                const leftOf = new Map(lefts.map((x) => [x.id, x.left]));
                const taken = new Set(usedKey.split(",").map(Number));
                const ok = (id: number) => !taken.has(id) && (leftOf.get(id) ?? 0) > 0;
                const sameCategory =
                    lower.category_id == null
                        ? []
                        : [...tagMap.values()]
                              .filter((t) => t.category_id === lower.category_id)
                              .map((t) => t.id)
                              .sort((a, b) => (leftOf.get(b) ?? 0) - (leftOf.get(a) ?? 0));
                const relatedOk = related.filter(ok).slice(0, PARTNER_TRIES);
                const seen = new Set(relatedOk);
                const rest = sameCategory.filter((id) => ok(id) && !seen.has(id)).slice(0, PARTNER_TRIES);
                if (gone) return;
                const found = await window.api.findPassPartner(folderPrefixes, activeFilter, slot.tagId, [
                    ...relatedOk,
                    ...rest,
                ]);
                if (!gone) setPartner(found);
            } catch {
                // just no suggestion
            }
        })();
        return () => {
            gone = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wanted, slot.tagId, scopeKey, usedKey, lefts]);
    const partnerTag = wanted && partner ? tagMap.get(partner.tagId) : undefined;

    if (!lower) return null;
    const used = usedKey.split(",").map((id) => tagMap.get(Number(id))).filter((t): t is NonNullable<typeof t> => !!t);
    const key = (k: string) => (
        <kbd className="w-12 rounded bg-neutral-800 px-1 text-center text-[11px] text-neutral-400">{k}</kbd>
    );
    return (
        <div
            draggable={!pairing}
            onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", "");
                onDragStart();
            }}
            onDragEnd={onDragEnd}
            className={`group flex items-start gap-3 rounded-md px-3 py-2 hover:bg-neutral-800/50 ${
                pairing ? "" : "cursor-grab"
            }`}
        >
            <span className="w-5 pt-0.5 text-right tabular-nums text-neutral-600">{index + 1}</span>
            <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
                {/* A pair: the upper tag (V) over the lower one (Space). */}
                {upper && (
                    <span className="flex items-center gap-2">
                        {key("V")}
                        <TagPill tag={upper} applied />
                        <button
                            onClick={() => onPatch({ upperId: null })}
                            title="Remove the upper tag"
                            className="invisible px-1 text-xs text-neutral-500 hover:text-neutral-100 group-hover:visible"
                        >
                            ✕
                        </button>
                    </span>
                )}
                <span className="flex flex-wrap items-center gap-2">
                    {upper && key("Space")}
                    <TagPill tag={lower} applied />
                    <WhichMenu value={slot.which} count={count} onChange={(which) => onPatch({ which })} />
                </span>
                {!upper &&
                    (pairing ? (
                        <div
                            className="flex items-center gap-1"
                            onKeyDown={(e) => e.key === "Escape" && setPairing(false)}
                        >
                            <TagInput
                                exclude={used}
                                onPick={(name) => {
                                    const tag = [...tagMap.values()].find((t) => t.name === name);
                                    if (tag && !used.some((u) => u.id === tag.id)) onPatch({ upperId: tag.id });
                                    setPairing(false);
                                }}
                                onCreate={() => {}}
                                className=""
                                placeholder="Upper tag…"
                            />
                            <button
                                onClick={() => setPairing(false)}
                                className="px-1 text-xs text-neutral-500 hover:text-neutral-200"
                            >
                                Cancel
                            </button>
                        </div>
                    ) : (
                        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-neutral-500">
                            {partnerTag && partner && (
                                // An empty slot, not a tag yet: dashed and
                                // faded, filling in under the mouse.
                                <span className="flex flex-wrap items-center gap-1.5">
                                    Suggested pair:
                                    <button
                                        onClick={() => onPatch({ upperId: partnerTag.id })}
                                        title="Answer both tags in one trip through the files"
                                        className="group/pair flex items-center gap-1 rounded-full border border-dashed border-neutral-600 px-2 py-0.5 text-neutral-500 hover:border-solid hover:border-neutral-500 hover:bg-neutral-800 hover:text-neutral-300"
                                    >
                                        <span>+</span>
                                        {partnerTag.category && (
                                            <span
                                                className="text-[10px] leading-none opacity-50 group-hover/pair:opacity-100"
                                                style={{ color: partnerTag.category.color }}
                                            >
                                                {partnerTag.category.icon}
                                            </span>
                                        )}
                                        {partnerTag.name}
                                    </button>
                                    <span className="tabular-nums">{num(partner.shared)} of the same files</span>
                                </span>
                            )}
                            <button
                                onClick={() => setPairing(true)}
                                title="Answer a second tag alongside this one: V toggles it, 3 is a no for each tag the file doesn't have"
                                className="hover:text-neutral-200"
                            >
                                {partnerTag ? "other…" : "+ upper tag (V)"}
                            </button>
                        </span>
                    ))}
            </div>
            <button
                onClick={onRemove}
                title="Remove"
                className="invisible px-1.5 text-neutral-500 hover:text-neutral-100 group-hover:visible"
            >
                ✕
            </button>
        </div>
    );
}

/** An entry's count, which is also its setting: "840 unanswered ▾". */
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
        value === "needs-firm" ? `${n} unanswered` : value === "recheck" ? `${n} to recheck` : `${n} · full audit`;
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
