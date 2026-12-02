import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { DbFile, FilterNode, TagCoverageRaw } from "@renderer/shared/types/types";
import { useTags } from "./TagsContext";
import { useFolders } from "./FolderContext";
import { useSettings, type SortDirection } from "./SettingsContext";
import { filterKey } from "@renderer/lib/tagFilters";
import { orderFiles, type PassOrder } from "@renderer/lib/sorts";
import { findPartner, suggest, tagLefts, type PassKind, type TagLeft } from "@renderer/lib/passSuggest";
import ConfirmDialog from "@renderer/components/ConfirmDialog";

// Pass mode: going through a fixed list of files, one tag at a time,
// stepping by hand. Here: the lobby (where a run starts) and the run.
//
// A run is made of rounds: start card → the tag's files → end card. One of
// your own is one round. A suggested one (a kind, see lib/passSuggest) goes
// on as long as you like: 3 on the end card makes the next round, with the
// kind's next tag as things are then; each tag comes up once per run. A
// round's list is fixed once made. On the start card a suggested second tag
// can be added (V).

/** Which files a pass goes through: Unanswered (needs-firm: no firm answer
 *  for the tag: yes, hard no, pass no), Recheck (those plus files answered
 *  by hand; skips what a rule decides), Full audit (all: every file), or a
 *  Model round (model: the unanswered files, the ones the model is least
 *  sure about first, each video at the moment it thinks shows the tag;
 *  re-ordered as answers come in). */
export type PassWhich = "needs-firm" | "recheck" | "all" | "model";

/** A round's tag (the lower one, Space) and optionally a second (the upper
 *  one, V), answered together. */
export interface PassSlot {
    tagId: number;
    upperId: number | null;
}

/** The lobby's own pass, being chosen. */
export interface OwnPass {
    tagId: number | null;
    upperId: number | null;
    which: PassWhich;
}

export interface PassScope {
    folderPrefixes: string[] | null;
    filter: FilterNode | null;
    /** The saved feed the filter came from, if unedited. */
    feedName: string | null;
}

/** Answers for a tag, over some files. */
export interface Answers {
    yes: number;
    no: number;
    files: number;
}
/** A tag's answers in the run's scope and in the library. */
export interface CoverageSnap {
    scope: Answers;
    library: Answers;
}

/** One round: a tag's start card, its files, its end card. */
export interface Round {
    /** Unique in the run. */
    id: number;
    /** The lower tag (Space). */
    tagId: number;
    /** The upper tag (V), if it's a pair. Its files are those needing a
     *  firm answer for either; 3 is a no for each one missing. */
    upperId: number | null;
    which: PassWhich;
    files: DbFile[];
    /** Stepped off its start card (its tags are settled). */
    started: boolean;
    /** The suggested second tag on its start card; undefined: none (yet). */
    partner?: { tagId: number; shared: number };
    /** Answers when it began, per tag, for the end card. */
    before: Record<number, CoverageSnap>;
    /** Files a folder rule took out of what's ahead: back if it's undone. */
    dropped?: DbFile[];
    /** Files answered with B (a batch over a collection): out of what's
     *  ahead while their answers stand, back if it's undone. */
    batched?: number[];
    /** The list's order (file ids) before anything was dropped. */
    fullOrder?: number[];
    /** A model round: each video's best moment (seconds), and answers since
     *  the files ahead were last re-ordered. */
    moments?: Record<number, number>;
    sinceRank?: number;
    /** A model round the model couldn't order (in plain words): its files
     *  are in the round's own order. `detail`: the raw error. */
    modelError?: { text: string; detail: string };
    /** The latest re-order that failed, said once in the round. */
    modelNote?: { text: string; n: number };
}

/** A model round re-orders the files ahead after this many answers. */
const RERANK_EVERY = 5;

/** Why the model couldn't order a round, in plain words. */
export function modelErrorText(error: string): string {
    if (error.startsWith("Needs at least")) return "this tag needs a description, or a yes and a no among files the Model has read";
    if (error.includes("isn't ready") || error === "No library") return "the Model isn't ready";
    if (error.startsWith("Description:")) return "the tag's description couldn't be read";
    if (error.includes("stopped")) return "the Model stopped unexpectedly";
    return "the Model hit a problem";
}

/** A model round's files: the model's order, and each video's moment; on
 *  failure, the files as given and why. */
async function modelOrder(
    tagId: number,
    files: DbFile[],
): Promise<{ files: DbFile[]; moments: Record<number, number>; error?: { text: string; detail: string } }> {
    if (files.length === 0) return { files, moments: {} };
    let r: { order: number[]; moments: Record<number, number>; error?: string };
    try {
        r = await window.api.modelRank(tagId, files.map((f) => f.id));
    } catch (err) {
        r = { order: files.map((f) => f.id), moments: {}, error: String(err) };
    }
    if (r.error) console.error("Model round:", r.error);
    const byId = new Map(files.map((f) => [f.id, f]));
    const ordered = r.order.map((id) => byId.get(id)).filter((f): f is DbFile => !!f);
    return {
        files: ordered,
        moments: r.moments,
        ...(r.error ? { error: { text: modelErrorText(r.error), detail: r.error } } : {}),
    };
}

/** `pos` on a round's start card / its end card. */
export const CARD = -1;
export const END = -2;

export interface PassRun {
    scope: PassScope;
    order: PassOrder;
    direction: SortDirection;
    /** A suggested run's kind; null: one round of your own. */
    kind: PassKind | null;
    tags: Round[];
    /** Index in `tags`. */
    t: number;
    /** CARD, END, or the file's index in the round's list. */
    pos: number;
    /** Tags that don't come up again (had, or passed over at the start). */
    done: number[];
    /** On the last end card: what 3 goes on to; null: nothing left,
     *  undefined: being worked out. */
    next?: TagLeft | null;
    /** Left with Exit: Pass opens the lobby, where it can be resumed. */
    exited?: boolean;
}

/** Not on its last end card. */
export const isUnfinished = (r: PassRun | null): boolean =>
    !!r && !(r.pos === END && r.t === r.tags.length - 1);
/** Whether this is the run Pass goes to: unfinished, and not exited. */
export const isRunning = (r: PassRun | null): boolean => isUnfinished(r) && !r?.exited;

const answersOf = (raw: TagCoverageRaw, tagId: number): Answers => {
    const t = raw.tags.find((x) => x.tagId === tagId);
    return { yes: t?.yes ?? 0, no: t?.firmNo ?? 0, files: raw.files };
};

/** The answers right now for these tags, over the run's scope and the
 *  library. (Sweep time on screen doesn't count: it's a guess.) */
export async function snapCoverage(scope: PassScope, tagIds: number[]): Promise<Record<number, CoverageSnap>> {
    const [here, library] = await Promise.all([
        window.api.getTagCoverage(scope.folderPrefixes, scope.filter),
        window.api.getTagCoverage(),
    ]);
    return Object.fromEntries(
        tagIds.map((id) => [id, { scope: answersOf(here, id), library: answersOf(library, id) }]),
    );
}

// Saved form (file ids instead of file records): the current round (and, if
// stepped back, the ones after it).
interface SavedRun extends Omit<PassRun, "tags" | "next"> {
    v: 2;
    tags: (Omit<Round, "files" | "dropped" | "fullOrder" | "batched"> & { fileIds: number[] })[];
}

const toSaved = ({ next: _next, ...r }: PassRun): SavedRun => ({
    ...r,
    v: 2,
    t: 0,
    tags: r.tags.slice(r.t).map(({ files, dropped: _d, fullOrder: _o, batched: _b, ...x }) => ({
        ...x,
        fileIds: files.map((f) => f.id),
    })),
});

/** A saved run back as a run: files that are gone (deleted, missing) drop
 *  out of the lists, and the place moves to match. Null if unreadable. */
async function fromSaved(json: string): Promise<PassRun | null> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let raw: any;
    try {
        raw = JSON.parse(json);
    } catch {
        return null;
    }
    if (!Array.isArray(raw?.tags)) return null;
    let saved: SavedRun;
    if (raw.v === 2) saved = raw;
    else if (raw.v === 1 && raw.tags[raw.t]?.fileIds) {
        // Before rounds: the tag it was on, as one of your own.
        const x = raw.tags[raw.t];
        saved = {
            v: 2,
            scope: raw.scope,
            order: raw.order,
            direction: raw.direction,
            kind: null,
            t: 0,
            pos: raw.pos,
            done: [],
            exited: raw.exited,
            tags: [
                {
                    id: 1,
                    tagId: x.tagId,
                    upperId: x.upperId ?? null,
                    which: x.which ?? raw.which ?? "needs-firm",
                    started: raw.pos !== CARD,
                    before: {},
                    fileIds: x.fileIds,
                },
            ],
        };
    } else return null;
    if (saved.tags.length === 0) return null;
    const ids = saved.tags.flatMap((x) => x.fileIds);
    const byId = new Map((await window.api.getFilesByIds([...new Set(ids)])).map((f) => [f.id, f]));
    let pos = saved.pos;
    const tags: Round[] = saved.tags.map(({ fileIds, ...x }, i) => {
        const files = fileIds.map((id) => byId.get(id)).filter((f): f is DbFile => !!f);
        if (i === 0 && pos >= 0) {
            // The place: as many files in as were kept before it.
            pos = fileIds.slice(0, pos).filter((id) => byId.has(id)).length;
            if (pos >= files.length) pos = CARD;
        }
        return { ...x, files };
    });
    const { v: _v, ...rest } = saved;
    return { ...rest, tags, t: 0, pos };
}

/** What's in the lane at a spot. */
export type PassItem =
    | { kind: "card"; t: number }
    | { kind: "file"; t: number; pos: number; file: DbFile }
    | { kind: "end"; t: number };

/** A pass to start. */
export interface PassStart extends PassSlot {
    kind: PassKind | null;
    which: PassWhich;
    /** Tags passed over: they don't come up in this run. */
    skip: number[];
}

/** What B answered. */
export interface PassBatch {
    tagId: number;
    fileIds: number[];
}

/** Of these files, the ones that leave the round's list: decided by a
 *  folder rule, or answered with B (and needing nothing more). */
async function settledIn(round: Round, ids: number[]): Promise<number[]> {
    if (round.which === "all") return [];
    const slot = { tagId: round.tagId, upperId: round.upperId };
    const batched = new Set(round.batched);
    const mine = ids.filter((id) => batched.has(id));
    const [ruled, open] = await Promise.all([
        window.api.passFolderRuled(slot, ids, round.which),
        mine.length > 0 ? window.api.prunePassList(slot, mine, "needs-firm") : [],
    ]);
    const stillOpen = new Set(open);
    return [...ruled, ...mine.filter((id) => !stillOpen.has(id))];
}

interface PassContextValue {
    /** The lobby (the Pass view's home), or null while the run shows. */
    lobby: OwnPass | null;
    /** Opens the lobby; with a tag, as its own pass's tag (Coverage's "Pass
     *  with this tag"). */
    openLobby: (tagId?: number) => void;
    updateOwn: (patch: Partial<OwnPass>) => void;

    /** The run (kept while away from it, so it can be resumed). */
    run: PassRun | null;
    /** Showing the run (false: in the lobby, or away from the Pass view). */
    runActive: boolean;
    startRun: (start: PassStart) => Promise<void>;
    resumeRun: () => void;
    /** Opening Pass: the running pass, or the lobby if there's none. */
    enterPass: () => void;
    /** Out of the run to the lobby (it can still be resumed there). */
    exitRun: () => Promise<void>;
    /** The library's saved run (if any) has been read. */
    loaded: boolean;
    leaveRun: () => void;
    /** 3 / 2: the next spot; on the last end card, the next round. */
    forward: () => Promise<void>;
    /** 1: the spot before. */
    back: () => void;
    /** V on the start card: the suggested second tag on / off. */
    togglePartner: () => Promise<void>;
    /** Replaces a file's record in the run's lists (e.g. after a turn). */
    replaceFile: (file: DbFile) => void;
    /** A folder no (or tag) was added from the file on screen: what it decides
     *  leaves the lists, that file too. Or B: these files were answered
     *  for the tag. */
    folderRuleAdded: (fileId: number, batch?: PassBatch) => Promise<void>;
}

const PassContext = createContext<PassContextValue>(null as unknown as PassContextValue);

/** The item at (t, pos), if there is one there. */
export function itemAt(run: PassRun, t: number, pos: number): PassItem | null {
    const tr = run.tags[t];
    if (!tr) return null;
    if (pos === CARD) return { kind: "card", t };
    if (pos === END) return { kind: "end", t };
    const file = tr.files[pos];
    return file ? { kind: "file", t, pos, file } : null;
}

/** The spot after (t, pos), or null on the last end card. */
export function nextSpot(run: PassRun, t: number, pos: number): [number, number] | null {
    if (pos === END) return t < run.tags.length - 1 ? [t + 1, CARD] : null;
    const n = run.tags[t].files.length;
    return pos + 1 < n ? [t, pos + 1] : [t, END];
}

/** The spot before (t, pos), or null at the very start. */
export function prevSpot(run: PassRun, t: number, pos: number): [number, number] | null {
    if (pos === CARD) return t > 0 ? [t - 1, END] : null;
    if (pos === END) {
        const n = run.tags[t].files.length;
        return n > 0 ? [t, n - 1] : [t, CARD];
    }
    return [t, pos - 1];
}

const NO_OWN: OwnPass = { tagId: null, upperId: null, which: "needs-firm" };
const slotIds = (x: PassSlot) => (x.upperId != null ? [x.tagId, x.upperId] : [x.tagId]);
export const roundTagIds = slotIds;

export function PassProvider({ children }: { children: React.ReactNode }): JSX.Element {
    const { activeFilter, loadedFeed, filter, tagMap } = useTags();
    const { folderPrefixes, rootPath } = useFolders();
    const { passOrder, passDirection } = useSettings();
    const tagMapRef = useRef(tagMap);
    tagMapRef.current = tagMap;

    const [lobby, setLobby] = useState<OwnPass | null>(null);
    // The lobby's own pass: kept while it's closed, until it's started.
    const own = useRef<OwnPass>(NO_OWN);
    const [run, setRunState] = useState<PassRun | null>(null);
    const runRef = useRef<PassRun | null>(null);
    const setRun = useCallback((r: PassRun | null) => {
        runRef.current = r;
        setRunState(r);
    }, []);
    const [runActive, setRunActive] = useState(false);
    const runActiveRef = useRef(runActive);
    runActiveRef.current = runActive;
    // Start pressed with an unfinished run: waiting on the confirm.
    const [confirmStart, setConfirmStart] = useState<PassStart | null>(null);
    // Ids for the rounds.
    const nextId = useRef(1);

    // The unfinished run belongs to the library: a library opening loads
    // its saved one (Pass opens on it, unless it was exited).
    const [loaded, setLoaded] = useState(false);
    useEffect(() => {
        setRun(null);
        setRunActive(false);
        setLobby(null);
        setConfirmStart(null);
        own.current = NO_OWN;
        setLoaded(false);
        if (!rootPath) return;
        let gone = false;
        window.api
            .loadPassRun()
            .then(async (json) => {
                if (!json || gone) return;
                const r = await fromSaved(json);
                if (gone) return;
                if (!r || !isUnfinished(r)) {
                    window.api.clearPassRun().catch(() => {});
                    return;
                }
                nextId.current = Math.max(0, ...r.tags.map((x) => x.id)) + 1;
                setRun(r);
            })
            .catch(() => {})
            .finally(() => {
                if (!gone) setLoaded(true);
            });
        return () => {
            gone = true;
        };
    }, [rootPath, setRun]);

    // Saved after every change (one row); cleared once it's finished.
    useEffect(() => {
        if (!run) return;
        const t = setTimeout(() => {
            if (!isUnfinished(run)) window.api.clearPassRun().catch(() => {});
            else window.api.savePassRun(JSON.stringify(toSaved(run))).catch(() => {});
        }, 250);
        return () => clearTimeout(t);
    }, [run]);

    const openLobby = useCallback((tagId?: number) => {
        setRunActive(false);
        if (tagId != null) own.current = { ...NO_OWN, tagId };
        setLobby(own.current);
    }, []);
    const updateOwn = useCallback((patch: Partial<OwnPass>) => {
        own.current = { ...own.current, ...patch };
        setLobby((l) => (l ? own.current : l));
    }, []);

    // Moving is one step at a time (a list may be loading).
    const busy = useRef(false);
    const settle = async () => {
        for (let i = 0; busy.current && i < 250; i++) await new Promise((r) => setTimeout(r, 20));
    };

    /** A round's list, for its tag(s), as things are now. */
    const listFor = useCallback(async (r: Pick<PassRun, "scope" | "order" | "direction">, slot: PassSlot, which: PassWhich) => {
        const found = await window.api.getPassFiles(
            r.scope.folderPrefixes,
            r.scope.filter,
            { tagId: slot.tagId, upperId: slot.upperId },
            which,
        );
        return orderFiles(found, r.order, r.direction);
    }, []);

    const makeRound = useCallback(
        async (
            r: Pick<PassRun, "scope" | "order" | "direction">,
            slot: PassSlot,
            which: PassWhich,
        ): Promise<Round> => {
            let files = await listFor(r, slot, which);
            let moments: Record<number, number> | undefined;
            let modelError: Round["modelError"];
            if (which === "model") ({ files, moments, error: modelError } = await modelOrder(slot.tagId, files));
            return {
                id: nextId.current++,
                tagId: slot.tagId,
                upperId: slot.upperId,
                which,
                files,
                started: false,
                // (Without it the end card just won't show before → after.)
                before: await snapCoverage(r.scope, slotIds(slot)).catch(() => ({})),
                ...(moments ? { moments, sinceRank: 0 } : {}),
                ...(modelError ? { modelError } : {}),
            };
        },
        [listFor],
    );

    /** Looks for a second tag to offer on a round's start card. */
    const offerPartner = useCallback(
        (roundId: number) => {
            const r = runRef.current;
            const x = r?.tags.find((y) => y.id === roundId);
            if (!r || !x || x.upperId != null || x.which !== "needs-firm") return;
            findPartner(r.scope, x.tagId, tagMapRef.current)
                .then((partner) => {
                    const now = runRef.current;
                    if (!partner || !now) return;
                    setRun({
                        ...now,
                        tags: now.tags.map((y) => (y.id === roundId && !y.started ? { ...y, partner } : y)),
                    });
                })
                .catch(() => {});
        },
        [setRun],
    );

    /** What comes after the last round: the kind's first tag that hasn't
     *  had its turn. A pair's upper tag has had it too, unless it needs
     *  files that weren't in the round. */
    const findNext = useCallback(async (r: PassRun): Promise<TagLeft | null> => {
        if (!r.kind) return null;
        const [here, library] = await Promise.all([
            window.api.getTagCoverage(r.scope.folderPrefixes, r.scope.filter),
            window.api.getTagCoverage(),
        ]);
        const lefts = tagLefts(tagMapRef.current.values(), here, library);
        const done = new Set([...r.done, ...r.tags.map((x) => x.tagId)]);
        const pair = r.tags[r.tags.length - 1];
        if (pair.upperId != null) {
            const ids = [...pair.files, ...(pair.dropped ?? [])].map((f) => f.id);
            const inside = await window.api.prunePassList({ tagId: pair.upperId, upperId: null }, ids, "needs-firm");
            const left = lefts.find((x) => x.id === pair.upperId)?.left ?? 0;
            if (left <= inside.length) done.add(pair.upperId);
        }
        // Already named on the end card (stepped back and forward): kept.
        const list = suggest(r.kind, lefts).filter((x) => !done.has(x.id));
        return list.find((x) => x.id === r.next?.id) ?? list[0] ?? null;
    }, []);
    // Reached the last end card (also by a folder rule, or an undo): name it.
    const endOf = run && !isUnfinished(run) ? run.tags[run.t].id : null;
    useEffect(() => {
        const r = runRef.current;
        if (endOf == null || !r) return;
        let gone = false;
        findNext(r)
            .catch(() => null)
            .then((next) => {
                const now = runRef.current;
                if (!gone && now && !isUnfinished(now)) setRun({ ...now, next });
            });
        return () => {
            gone = true;
        };
    }, [endOf, findNext, setRun]);

    // Where folder noes and tags were added from, so undoing one goes back there.
    const ruleSpots = useRef<{ part: number; fileId: number }[]>([]);

    /** What folder rules (noes and tags) decide leaves the lists (from your place on; what's
     *  behind you stays), and what they no longer decide comes back. */
    const refreshRuled = useCallback(
        async ({ current, undo = false, batch }: { current: boolean; undo?: boolean; batch?: PassBatch }) => {
            // A step may be loading the next list.
            for (let i = 0; busy.current && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
            if (!runRef.current || busy.current) return;
            if (batch) {
                const r = runRef.current;
                setRun({
                    ...r,
                    tags: r.tags.map((tr, i) =>
                        i >= r.t && (tr.tagId === batch.tagId || tr.upperId === batch.tagId)
                            ? { ...tr, batched: [...new Set([...(tr.batched ?? []), ...batch.fileIds])] }
                            : tr,
                    ),
                });
            }
            const start = runRef.current;
            busy.current = true;
            try {
                const ruledBy = new Map<number, Set<number>>();
                for (const tr of start.tags.slice(start.t)) {
                    const ids = [...tr.files, ...(tr.dropped ?? [])].map((f) => f.id);
                    ruledBy.set(tr.id, new Set(await settledIn(tr, ids)));
                }
                // The run as it is now (a file may have gone meanwhile).
                const r = runRef.current;
                if (!r || r.t !== start.t) return;
                let pos = r.pos;
                let changed = false;
                const tags = r.tags.map((tr, i) => {
                    const ruled = ruledBy.get(tr.id);
                    if (i < r.t || !ruled) return tr;
                    const here = i === r.t;
                    const from = !here || r.pos === CARD ? 0 : r.pos === END ? tr.files.length : current ? r.pos : r.pos + 1;
                    const behind = tr.files.slice(0, from);
                    const ahead = tr.files.slice(from);
                    const wasDropped = tr.dropped ?? [];
                    const back = wasDropped.filter((f) => !ruled.has(f.id));
                    const gone = ahead.filter((f) => ruled.has(f.id));
                    if (back.length === 0 && gone.length === 0) return tr;
                    changed = true;
                    const fullOrder = tr.fullOrder ?? tr.files.map((f) => f.id);
                    const at = new Map(fullOrder.map((id, n) => [id, n]));
                    const inOrder = (files: DbFile[]) =>
                        back.length === 0
                            ? files
                            : [...files].sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0));
                    let files = [...behind, ...inOrder([...ahead.filter((f) => !ruled.has(f.id)), ...back])];
                    // Undoing the no: back to the file it was added from.
                    const spot = ruleSpots.current[ruleSpots.current.length - 1];
                    if (undo && here && spot?.part === tr.id && back.some((f) => f.id === spot.fileId)) {
                        ruleSpots.current.pop();
                        files = inOrder(files);
                        if (runActiveRef.current) pos = files.findIndex((f) => f.id === spot.fileId);
                    }
                    return {
                        ...tr,
                        files,
                        fullOrder,
                        dropped: [...wasDropped.filter((f) => ruled.has(f.id)), ...gone],
                    };
                });
                if (!changed) return;
                // Nothing left of this tag from here on: its end card.
                if (pos >= 0 && pos >= tags[r.t].files.length) pos = END;
                setRun({ ...r, tags, pos });
            } finally {
                busy.current = false;
            }
        },
        [setRun],
    );

    const folderRuleAdded = useCallback(
        async (fileId: number, batch?: PassBatch) => {
            const r = runRef.current;
            if (r && (!batch || batch.fileIds.includes(fileId))) ruleSpots.current.push({ part: r.tags[r.t].id, fileId });
            await refreshRuled({ current: true, batch });
        },
        [refreshRuled],
    );

    // Undoing the rule that emptied the rest of a round: the run is on its
    // end card, so it's off that before its files come back.
    const stepBackForUndo = useCallback(async (): Promise<void> => {
        const r = runRef.current;
        const spot = ruleSpots.current[ruleSpots.current.length - 1];
        if (!r || !spot || !runActiveRef.current || r.pos !== END) return;
        const tr = r.tags[r.t];
        const file = tr.dropped?.find((f) => f.id === spot.fileId);
        if (tr.id !== spot.part || !file) return;
        if ((await settledIn(tr, [file.id])).length > 0) return;
        if (runRef.current !== r) return;
        setRun({ ...r, pos: CARD });
    }, [setRun]);

    useEffect(
        () =>
            window.api.onHistoryApplied((a) => {
                if (a.error || !runRef.current) return;
                if (a.direction === "redo") void refreshRuled({ current: true });
                else void stepBackForUndo().then(() => refreshRuled({ current: false, undo: true }));
            }),
        [refreshRuled, stepBackForUndo],
    );

    const startNow = useCallback(
        async (start: PassStart) => {
            // A tag may have been deleted since it was picked.
            await settle();
            if (busy.current || !tagMap.has(start.tagId)) return;
            // (A model round is one tag.)
            const upperId =
                start.which !== "model" && start.upperId != null && tagMap.has(start.upperId) ? start.upperId : null;
            busy.current = true;
            try {
                const base = {
                    scope: {
                        folderPrefixes,
                        filter: activeFilter,
                        feedName:
                            loadedFeed && filterKey(loadedFeed.tree) === filterKey(filter) ? loadedFeed.name : null,
                    },
                    order: passOrder,
                    direction: passDirection,
                };
                const round = await makeRound(base, { tagId: start.tagId, upperId }, start.which);
                ruleSpots.current = [];
                setRun({ ...base, kind: start.kind, tags: [round], t: 0, pos: CARD, done: start.skip });
                if (!start.kind) own.current = NO_OWN;
                setLobby(null);
                setRunActive(true);
                offerPartner(round.id);
            } catch (err) {
                console.error("Couldn't start the pass:", err);
            } finally {
                busy.current = false;
            }
        },
        [tagMap, folderPrefixes, activeFilter, loadedFeed, filter, passOrder, passDirection, makeRound, offerPartner, setRun],
    );
    const startRun = useCallback(
        async (start: PassStart) => {
            if (isUnfinished(runRef.current)) setConfirmStart(start);
            else await startNow(start);
        },
        [startNow],
    );

    const resumeRun = useCallback(() => {
        const r = runRef.current;
        if (!r) return;
        if (r.exited) setRun({ ...r, exited: false });
        setLobby(null);
        setRunActive(true);
        // (A start card waiting since before a restart has no offer yet.)
        if (r.pos === CARD && !r.tags[r.t].partner && !r.tags[r.t].started) offerPartner(r.tags[r.t].id);
        // Folder noes and tags added meanwhile (in Browse).
        void refreshRuled({ current: true });
    }, [refreshRuled, setRun, offerPartner]);
    const enterPass = useCallback(() => {
        // Already on screen: stays as it is (a finished one gives way).
        if (isRunning(runRef.current)) {
            if (!runActiveRef.current) resumeRun();
        } else if (loaded) openLobby();
        else setLobby(null);
    }, [resumeRun, openLobby, loaded]);
    const exitRun = useCallback(async () => {
        // A step may be loading the next list (and would undo this).
        await settle();
        const r = runRef.current;
        if (r) setRun({ ...r, exited: true });
        openLobby();
    }, [setRun, openLobby]);
    const leaveRun = useCallback(() => setRunActive(false), []);

    /** A model round: learns again from the answers so far and re-orders
     *  the files after the current one (what's on screen stays). */
    const rerank = useCallback(
        async (roundId: number) => {
            const r = runRef.current;
            const tr = r?.tags.find((x) => x.id === roundId);
            if (!r || !tr || r.tags[r.t] !== tr || r.pos < 0) return;
            const from = r.pos + 1;
            const ahead = tr.files.slice(from);
            if (ahead.length < 2) return;
            try {
                const ordered = await modelOrder(tr.tagId, ahead);
                const now = runRef.current;
                const cur = now?.tags.find((x) => x.id === roundId);
                if (!now || !cur || now.tags[now.t] !== cur || now.pos < 0) return;
                // Only the files still ahead now (it may have moved on).
                const keep = new Set(cur.files.slice(now.pos + 1).map((f) => f.id));
                const reordered = ordered.files.filter((f) => keep.has(f.id));
                const rest = cur.files.slice(now.pos + 1).filter((f) => !reordered.some((g) => g.id === f.id));
                const files = [...cur.files.slice(0, now.pos + 1), ...reordered, ...rest];
                const err = ordered.error;
                setRun({
                    ...now,
                    tags: now.tags.map((x) =>
                        x.id !== roundId
                            ? x
                            : err
                              ? { ...x, modelNote: { text: err.text, n: (x.modelNote?.n ?? 0) + 1 } }
                              : { ...x, files, moments: { ...x.moments, ...ordered.moments } },
                    ),
                });
            } catch (err) {
                console.error("Model round: couldn't re-order:", err);
            }
        },
        [setRun],
    );

    const forward = useCallback(async () => {
        const r = runRef.current;
        if (!r || busy.current) return;
        const next = nextSpot(r, r.t, r.pos);
        if (next) {
            let tags =
                r.pos === CARD && !r.tags[r.t].started
                    ? r.tags.map((x, i) => (i === r.t ? { ...x, started: true } : x))
                    : r.tags;
            // A model round: every few answers, the files ahead re-ordered.
            const tr = tags[r.t];
            let rerankId: number | null = null;
            if (tr.which === "model" && r.pos >= 0 && next[0] === r.t && next[1] >= 0) {
                const since = (tr.sinceRank ?? 0) + 1;
                if (since >= RERANK_EVERY) rerankId = tr.id;
                tags = tags.map((x, i) => (i === r.t ? { ...x, sinceRank: since >= RERANK_EVERY ? 0 : since } : x));
            }
            // (What's next is worked out afresh on each arrival at the end.)
            setRun({ ...r, tags, t: next[0], pos: next[1] });
            if (rerankId != null) void rerank(rerankId);
            return;
        }
        // The last end card: the next round.
        if (!r.kind || r.next === null) return;
        busy.current = true;
        try {
            const tag = r.next ?? (await findNext(r));
            if (!tag) {
                const now = runRef.current;
                if (now) setRun({ ...now, next: null });
                return;
            }
            const round = await makeRound(r, { tagId: tag.id, upperId: null }, "needs-firm");
            const now = runRef.current;
            if (!now || isUnfinished(now) || now.exited) return;
            const last = now.tags[now.tags.length - 1];
            // A pair's upper tag, fully gone through, has had its turn.
            let done = [...now.done, last.tagId];
            if (last.upperId != null && last.upperId !== tag.id) {
                const ids = [...last.files, ...(last.dropped ?? [])].map((f) => f.id);
                const inside = await window.api.prunePassList({ tagId: last.upperId, upperId: null }, ids, "needs-firm");
                const all = await window.api.getPassCounts(
                    now.scope.folderPrefixes,
                    now.scope.filter,
                    [{ tagId: last.upperId, upperId: null }],
                    "needs-firm",
                );
                if ((all[0] ?? 0) <= inside.length) done = [...done, last.upperId];
            }
            const cur = runRef.current;
            if (!cur || isUnfinished(cur) || cur.exited) return;
            const tags = [...cur.tags, round];
            setRun({ ...cur, tags, t: tags.length - 1, pos: CARD, done, next: undefined });
            offerPartner(round.id);
        } catch (err) {
            console.error("Couldn't go on to the next tag:", err);
        } finally {
            busy.current = false;
        }
    }, [findNext, makeRound, offerPartner, setRun, rerank]);

    const back = useCallback(() => {
        const r = runRef.current;
        if (!r || busy.current) return;
        const prev = prevSpot(r, r.t, r.pos);
        if (prev) setRun({ ...r, t: prev[0], pos: prev[1] });
    }, [setRun]);

    const togglePartner = useCallback(async () => {
        const r = runRef.current;
        if (!r || busy.current || r.pos !== CARD) return;
        const x = r.tags[r.t];
        if (!x.partner || x.started) return;
        busy.current = true;
        try {
            const upperId = x.upperId == null ? x.partner.tagId : null;
            const slot = { tagId: x.tagId, upperId };
            const files = await listFor(r, slot, x.which);
            const before = await snapCoverage(r.scope, slotIds(slot)).catch(() => x.before);
            const now = runRef.current;
            if (!now) return;
            setRun({
                ...now,
                tags: now.tags.map((y) =>
                    y.id === x.id && !y.started
                        ? { ...y, upperId, files, before, dropped: undefined, fullOrder: undefined }
                        : y,
                ),
            });
        } catch (err) {
            console.error("Couldn't change the pair:", err);
        } finally {
            busy.current = false;
        }
    }, [listFor, setRun]);

    // Undoing a pass no, or a tag put on / taken off (Space, V) before
    // moving on: back to that file, but only from the very next spot (2
    // and 3 move on by one); from further on, the run stays put. Only while
    // the run is on screen: an undo in another view never moves it.
    useEffect(
        () =>
            window.api.onHistoryApplied((a) => {
                if (a.direction !== "undo" || a.error || (a.meta?.kind !== "pass-no" && a.meta?.kind !== "file-tag")) return;
                const r = runRef.current;
                if (!r || !runActiveRef.current) return;
                const { fileId, tagId } = a.meta;
                const prev = prevSpot(r, r.t, r.pos);
                if (!prev) return;
                const [t, pos] = prev;
                const tr = r.tags[t];
                if (pos < 0 || !tr || (tr.tagId !== tagId && tr.upperId !== tagId)) return;
                if (tr.files[pos]?.id !== fileId) return;
                setRun({ ...r, t, pos });
            }),
        [setRun],
    );

    // A file deleted (here, by a redo, in Finder) leaves the run's lists.
    // The place stays on the same file; if it was the file on screen, the
    // next one takes its place (the one before, if it was the last; its
    // card, if none are left). Undone deletes don't come back into the run.
    useEffect(
        () =>
            window.api.onMediaRemoved(({ relativePath }) => {
                const r = runRef.current;
                if (!r) return;
                if (!r.tags.some((x) => x.files.some((f) => f.path === relativePath))) return;
                let pos = r.pos;
                const tags = r.tags.map((x, i) => {
                    const at = x.files.findIndex((f) => f.path === relativePath);
                    if (at < 0) return x;
                    const files = x.files.filter((_, j) => j !== at);
                    if (i === r.t && pos >= 0) {
                        if (at < pos) pos -= 1;
                        if (pos >= files.length) pos = files.length - 1;
                    }
                    return { ...x, files };
                });
                setRun({ ...r, tags, pos });
            }),
        [setRun],
    );

    // Renamed or moved (Finder, the app, an undo): the run follows the new
    // path, so a later delete still finds it.
    useEffect(
        () =>
            window.api.onMediaRenamed(({ oldRelativePath, relativePath }) => {
                const r = runRef.current;
                if (!r || !r.tags.some((x) => x.files.some((f) => f.path === oldRelativePath))) return;
                const filename = relativePath.split("/").pop() ?? relativePath;
                const tags = r.tags.map((x) =>
                    x.files.some((f) => f.path === oldRelativePath)
                        ? { ...x, files: x.files.map((f) => (f.path === oldRelativePath ? { ...f, path: relativePath, filename } : f)) }
                        : x,
                );
                setRun({ ...r, tags });
            }),
        [setRun],
    );

    const replaceFile = useCallback(
        (file: DbFile) => {
            const r = runRef.current;
            if (!r || !r.tags.some((x) => x.files.some((f) => f.id === file.id))) return;
            setRun({
                ...r,
                tags: r.tags.map((x) =>
                    ({ ...x, files: x.files.map((f) => (f.id === file.id ? file : f)) }),
                ),
            });
        },
        [setRun],
    );

    const value = useMemo(
        () => ({
            lobby,
            openLobby,
            updateOwn,
            run,
            runActive,
            startRun,
            resumeRun,
            enterPass,
            exitRun,
            loaded,
            leaveRun,
            forward,
            back,
            togglePartner,
            replaceFile,
            folderRuleAdded,
        }),
        [lobby, openLobby, updateOwn, run, runActive, startRun, resumeRun, enterPass, exitRun, loaded, leaveRun, forward, back, togglePartner, replaceFile, folderRuleAdded],
    );
    return (
        <PassContext.Provider value={value}>
            {children}
            {confirmStart && (
                <ConfirmDialog
                    title="Start a new pass?"
                    message="You have an unfinished pass. Starting this one replaces it (everything you answered in it is already saved)."
                    confirmText="Start new pass"
                    danger={false}
                    onConfirm={() => {
                        setConfirmStart(null);
                        void startNow(confirmStart);
                    }}
                    onCancel={() => setConfirmStart(null)}
                />
            )}
        </PassContext.Provider>
    );
}

export const usePass = () => useContext(PassContext);
