import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { DbFile, FilterNode, TagCoverageRaw } from "@renderer/shared/types/types";
import { useTags } from "./TagsContext";
import { useFolders } from "./FolderContext";
import { useSettings, type SortDirection } from "./SettingsContext";
import { filterKey } from "@renderer/lib/tagFilters";
import { orderFiles, type PassOrder } from "@renderer/lib/sorts";
import ConfirmDialog from "@renderer/components/ConfirmDialog";

// Pass mode: going through a fixed list of files, one tag at a time,
// stepping by hand. Here: the lobby (where a run is set up) and the run.
//
// A run is: tag card → that tag's files → next tag card → … → end card.
// Each tag's list is built when its card is reached (so earlier tags'
// work, e.g. implied tags, is reflected), then stays fixed while you work
// in it. Picking another tag in the picker splits the current tag at your
// place: what you've been through stays behind you (1 still goes back
// through it), the rest goes to the end of the queue. Reaching that rest
// later drops files that got a firm answer meanwhile (e.g. implied).

/** Which files a pass goes through: Unanswered (needs-firm: no firm answer
 *  for the tag: yes, hard no, pass no), Recheck (those plus files answered
 *  by hand; skips what a rule decides), or Full audit (all: every file). */
export type PassWhich = "needs-firm" | "recheck" | "all";

/** A stretch of the run: its tag (the lower one, Space) and optionally a
 *  second (the upper one, V), answered together. */
export interface PassSlot {
    tagId: number;
    upperId: number | null;
}

/** An entry of the pass being set up: its tag(s), and which files. */
export interface LobbySlot extends PassSlot {
    which: PassWhich;
}

export interface LobbyDraft {
    /** Slots in the order the run will go through them. */
    slots: LobbySlot[];
}

/** How many files each slot's pass would have, in order. */
export async function countSlots(scope: Pick<PassScope, "folderPrefixes" | "filter">, slots: LobbySlot[]): Promise<number[]> {
    const out = slots.map(() => 0);
    for (const which of new Set(slots.map((x) => x.which))) {
        const at = slots.flatMap((x, i) => (x.which === which ? [i] : []));
        const n = await window.api.getPassCounts(
            scope.folderPrefixes,
            scope.filter,
            at.map((i) => ({ tagId: slots[i].tagId, upperId: slots[i].upperId })),
            which,
        );
        at.forEach((i, k) => (out[i] = n[k] ?? 0));
    }
    return out;
}

export interface PassScope {
    folderPrefixes: string[] | null;
    filter: FilterNode | null;
    /** The saved feed the filter came from, if unedited. */
    feedName: string | null;
}

/** One stretch of the queue: a tag's card and its files. A tag set aside
 *  with the picker has two: the part done (where it was) and the rest. */
export interface TagRun {
    /** Unique in the run (a tag can have two parts). */
    id: number;
    /** The lower tag (Space). */
    tagId: number;
    /** The upper tag (V), if this stretch is a pair. Its files are those
     *  needing a firm answer for either; 3 is a no for each one missing. */
    upperId: number | null;
    which: PassWhich;
    /** Its fixed list, once its card has been reached. */
    files: DbFile[] | null;
    /** The rest of a tag set aside with the picker. */
    rest: boolean;
    /** Its card has been reached since it was made or set aside (an
     *  arrival builds the list, or re-checks a set-aside one). */
    arrived: boolean;
    /** Files a folder no took out of what's ahead: back if it's undone. */
    dropped?: DbFile[];
    /** The list's order (file ids) before anything was dropped. */
    fullOrder?: number[];
}

export interface PassRun {
    scope: PassScope;
    order: PassOrder;
    direction: SortDirection;
    tags: TagRun[];
    /** Index in `tags`; tags.length = the end card. */
    t: number;
    /** -1 = on the tag's card; otherwise the file's index in its list. */
    pos: number;
    /** Estimated list sizes (by part id) for parts not built yet. */
    estimates: Record<number, number>;
    /** Coverage when the run started, per tag, for the end card. */
    before: Record<number, CoverageSnap>;
    /** Left with Exit: Pass opens the lobby, where it can be resumed. */
    exited?: boolean;
}

/** Whether this is the run Pass goes to: unfinished, and not exited. */
export const isRunning = (r: PassRun | null): r is PassRun => !!r && !r.exited && r.t < r.tags.length;

/** Files checked for a tag in the run's scope and in the library. */
export interface CoverageSnap {
    scope: { checked: number; files: number };
    library: { checked: number; files: number };
}

/** Files checked for a tag: a yes or a firm no. (Sweep time on screen is
 *  kept but doesn't count: it's a guess, not an answer.) */
export function checkedOf(raw: TagCoverageRaw, tagId: number): number {
    const t = raw.tags.find((x) => x.tagId === tagId);
    if (!t) return 0;
    return t.yes + t.firmNo;
}

/** Coverage right now for these tags, over the run's scope and the library. */
export async function snapCoverage(
    scope: PassScope,
    tagIds: number[],
): Promise<Record<number, CoverageSnap>> {
    const [inScope, lib] = await Promise.all([
        window.api.getTagCoverage(scope.folderPrefixes, scope.filter),
        window.api.getTagCoverage(),
    ]);
    const out: Record<number, CoverageSnap> = {};
    for (const id of tagIds) {
        out[id] = {
            scope: { checked: checkedOf(inScope, id), files: inScope.files },
            library: { checked: checkedOf(lib, id), files: lib.files },
        };
    }
    return out;
}

// Saved form (file ids instead of file records).
interface SavedRun {
    v: 1;
    scope: PassScope;
    /** Older saves: one for the whole run. */
    which?: PassWhich;
    order: PassOrder;
    direction: SortDirection;
    tags: {
        which?: PassWhich;
        id: number;
        tagId: number;
        upperId?: number | null;
        fileIds: number[] | null;
        rest: boolean;
        arrived: boolean;
    }[];
    t: number;
    pos: number;
    estimates: Record<number, number>;
    before: Record<number, CoverageSnap>;
    exited?: boolean;
}

const toSaved = (r: PassRun): SavedRun => ({
    v: 1,
    scope: r.scope,
    order: r.order,
    direction: r.direction,
    tags: r.tags.map((x) => ({
        id: x.id,
        tagId: x.tagId,
        upperId: x.upperId,
        which: x.which,
        fileIds: x.files ? x.files.map((f) => f.id) : null,
        rest: x.rest,
        arrived: x.arrived,
    })),
    t: r.t,
    pos: r.pos,
    estimates: r.estimates,
    before: r.before,
    exited: r.exited,
});

/** A saved run back as a run: files that are gone (deleted, missing) drop
 *  out of the lists, and the place moves to match. Null if unreadable. */
async function fromSaved(json: string): Promise<PassRun | null> {
    let saved: SavedRun;
    try {
        saved = JSON.parse(json);
    } catch {
        return null;
    }
    if (saved?.v !== 1 || !Array.isArray(saved.tags)) return null;
    const ids = saved.tags.flatMap((x) => x.fileIds ?? []);
    const byId = new Map((await window.api.getFilesByIds([...new Set(ids)])).map((f) => [f.id, f]));
    let pos = saved.pos;
    const tags: TagRun[] = saved.tags.map((x, i) => {
        const upperId = x.upperId ?? null;
        const which = x.which ?? saved.which ?? "needs-firm";
        if (!x.fileIds) return { id: x.id, tagId: x.tagId, upperId, which, files: null, rest: x.rest, arrived: x.arrived };
        const files = x.fileIds.map((id) => byId.get(id)).filter((f): f is DbFile => !!f);
        if (i === saved.t && pos >= 0) {
            // The place: as many files in as were kept before it.
            pos = x.fileIds.slice(0, pos).filter((id) => byId.has(id)).length;
            if (pos >= files.length) pos = -1;
        }
        return { id: x.id, tagId: x.tagId, upperId, which, files, rest: x.rest, arrived: x.arrived };
    });
    return {
        scope: saved.scope,
        order: saved.order,
        direction: saved.direction,
        tags,
        t: Math.min(saved.t, tags.length),
        pos,
        estimates: saved.estimates ?? {},
        before: saved.before ?? {},
        exited: saved.exited,
    };
}

/** What's in the lane at a spot. */
export type PassItem =
    | { kind: "card"; t: number }
    | { kind: "file"; t: number; pos: number; file: DbFile }
    | { kind: "end" };

interface PassContextValue {
    /** The lobby (the Pass view's home), or null while the run shows. */
    lobby: LobbyDraft | null;
    /** Opens the lobby on the pass being set up, with these tags added
     *  (e.g. Coverage's "Pass with this tag"). */
    openLobby: (tagIds?: number[]) => void;
    updateLobby: (patch: Partial<LobbyDraft>) => void;
    closeLobby: () => void;

    /** The run (kept while away from it, so it can be resumed). */
    run: PassRun | null;
    /** Showing the run (false: in the lobby, or away from the Pass view). */
    runActive: boolean;
    startRun: () => Promise<void>;
    resumeRun: () => void;
    /** Opening Pass: the running pass, or the lobby if there's none. */
    enterPass: () => void;
    /** Out of the run to the lobby (it can still be resumed there). */
    exitRun: () => Promise<void>;
    /** The library's saved run (if any) has been read. */
    loaded: boolean;
    /** Back to free sweep; the run is kept for resuming. */
    leaveRun: () => void;
    /** 3 / 2: the next spot (building the next tag's list on its card). */
    forward: () => Promise<void>;
    /** 1: the spot before. */
    back: () => void;
    /** The picker: this tag comes up now; the current one goes to the end. */
    pickTag: (tagId: number) => Promise<void>;
    /** Replaces a file's record in the run's lists (e.g. after a turn). */
    replaceFile: (file: DbFile) => void;
    /** A folder no (or tag) was added from the file on screen: what it decides
     *  leaves the lists, that file too. */
    folderRuleAdded: (fileId: number) => Promise<void>;
}

const noop = () => {};
const PassContext = createContext<PassContextValue>({
    lobby: null,
    openLobby: noop,
    updateLobby: noop,
    closeLobby: noop,
    run: null,
    runActive: false,
    startRun: async () => {},
    resumeRun: noop,
    enterPass: noop,
    exitRun: async () => {},
    loaded: false,
    leaveRun: noop,
    forward: async () => {},
    back: noop,
    pickTag: async () => {},
    replaceFile: noop,
    folderRuleAdded: async () => {},
});

/** The item at (t, pos), if there is one there. */
export function itemAt(run: PassRun, t: number, pos: number): PassItem | null {
    if (t === run.tags.length) return pos === -1 ? { kind: "end" } : null;
    const tr = run.tags[t];
    if (!tr) return null;
    if (pos === -1) return { kind: "card", t };
    const file = tr.files?.[pos];
    return file ? { kind: "file", t, pos, file } : null;
}

/** The spot after (t, pos), or null at the end or where the next list
 *  isn't built yet (only its card can be shown). */
export function nextSpot(run: PassRun, t: number, pos: number): [number, number] | null {
    if (t >= run.tags.length) return null;
    const tr = run.tags[t];
    if (pos === -1) {
        if (!tr.files) return null;
        return tr.files.length > 0 ? [t, 0] : [t + 1, -1];
    }
    if (tr.files && pos < tr.files.length - 1) return [t, pos + 1];
    return [t + 1, -1];
}

/** The spot before (t, pos), or null at the very start. */
export function prevSpot(run: PassRun, t: number, pos: number): [number, number] | null {
    if (pos > 0) return [t, pos - 1];
    if (pos === 0) return [t, -1];
    // On a card (or the end card): the previous tag's last file, or its card.
    if (t === 0) return null;
    const prev = run.tags[t - 1];
    const n = prev.files?.length ?? 0;
    return n > 0 ? [t - 1, n - 1] : [t - 1, -1];
}

export function PassProvider({ children }: { children: React.ReactNode }): JSX.Element {
    const { activeFilter, loadedFeed, filter, tagMap } = useTags();
    const { folderPrefixes, rootPath } = useFolders();
    const { passOrder, passDirection } = useSettings();

    const [lobby, setLobby] = useState<LobbyDraft | null>(null);
    // The pass being set up: kept while the lobby's closed, until Start.
    const draft = useRef<LobbySlot[]>([]);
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
    const [confirmReplace, setConfirmReplace] = useState(false);
    // Ids for the queue's parts.
    const nextId = useRef(1);

    // The unfinished run belongs to the library: a library opening loads
    // its saved one (Pass opens on it, unless it was exited).
    const [loaded, setLoaded] = useState(false);
    useEffect(() => {
        setRun(null);
        setRunActive(false);
        setLobby(null);
        draft.current = [];
        setLoaded(false);
        if (!rootPath) return;
        let gone = false;
        window.api
            .loadPassRun()
            .then(async (json) => {
                if (!json || gone) return;
                const r = await fromSaved(json);
                if (!r || gone) return;
                nextId.current = Math.max(0, ...r.tags.map((x) => x.id)) + 1;
                if (r.t < r.tags.length) setRun(r);
                else window.api.clearPassRun().catch(() => {});
            })
            .catch(() => {})
            .finally(() => {
                if (!gone) setLoaded(true);
            });
        return () => {
            gone = true;
        };
    }, [rootPath, setRun]);

    // Saved after every change (one row); cleared once it's finished. (A
    // null run saves nothing: replacing clears it explicitly.)
    useEffect(() => {
        if (!run) return;
        const t = setTimeout(() => {
            if (run.t >= run.tags.length) window.api.clearPassRun().catch(() => {});
            else window.api.savePassRun(JSON.stringify(toSaved(run))).catch(() => {});
        }, 250);
        return () => clearTimeout(t);
    }, [run]);

    const openLobbyNow = useCallback((tagIds: number[]) => {
        setRunActive(false);
        const used = new Set(slotTagIds(draft.current));
        draft.current = [
            ...draft.current,
            ...tagIds
                .filter((id) => !used.has(id))
                .map((tagId): LobbySlot => ({ tagId, upperId: null, which: "needs-firm" })),
        ];
        setLobby({ slots: draft.current });
    }, []);
    // The lobby opens straight away; with an unfinished run it offers to
    // resume it, and Start asks before replacing it.
    const openLobby = useCallback((tagIds: number[] = []) => openLobbyNow(tagIds), [openLobbyNow]);
    const updateLobby = useCallback((patch: Partial<LobbyDraft>) => {
        if (patch.slots) draft.current = patch.slots;
        setLobby((l) => (l ? { ...l, ...patch } : l));
    }, []);
    const closeLobby = useCallback(() => setLobby(null), []);

    // Moving is one step at a time (a list may be loading).
    const busy = useRef(false);

    /** A card reached for the first time since its part was made: build
     *  the list, or (the rest of a set-aside tag) drop files that got a
     *  firm answer meanwhile. Later visits (going back) change nothing. */
    const arrive = useCallback(async (r: PassRun, t: number): Promise<PassRun> => {
        if (t >= r.tags.length) return r;
        const tr = r.tags[t];
        if (tr.arrived && tr.files) return r;
        let files: DbFile[];
        if (!tr.files) {
            const found = await window.api.getPassFiles(
                r.scope.folderPrefixes,
                r.scope.filter,
                { tagId: tr.tagId, upperId: tr.upperId },
                tr.which,
            );
            files = orderFiles(found, r.order, r.direction);
        } else if (tr.which !== "all" && tr.files.length > 0) {
            const keep = new Set(
                await window.api.prunePassList(
                    { tagId: tr.tagId, upperId: tr.upperId },
                    tr.files.map((f) => f.id),
                    tr.which,
                ),
            );
            files = tr.files.filter((f) => keep.has(f.id));
        } else {
            files = tr.files;
        }
        const tags = r.tags.map((x, i) => (i === t ? { ...x, files, arrived: true } : x));
        // Later tags' estimates, now that this tag's work may have changed them.
        const later = tags.slice(t + 1).filter((x) => !x.files);
        let estimates = r.estimates;
        if (later.length > 0) {
            try {
                const counts = await countSlots(r.scope, later);
                estimates = { ...estimates };
                later.forEach((x, i) => (estimates[x.id] = counts[i] ?? 0));
            } catch {
                // keep the old ones
            }
        }
        return { ...r, tags, estimates };
    }, []);

    // Where folder noes and tags were added from, so undoing one goes back there.
    const ruleSpots = useRef<{ part: number; fileId: number }[]>([]);

    /** What folder rules (noes and tags) decide leaves the lists (from your place on; what's
     *  behind you stays), and what they no longer decide comes back. */
    const refreshRuled = useCallback(
        async ({ current, undo = false }: { current: boolean; undo?: boolean }) => {
            // A step may be loading the next list.
            for (let i = 0; busy.current && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
            const start = runRef.current;
            if (!start || busy.current || start.t >= start.tags.length) return;
            busy.current = true;
            try {
                const ruledBy = new Map<number, Set<number>>();
                for (const tr of start.tags.slice(start.t)) {
                    if (!tr.files) continue;
                    const ids = [...tr.files, ...(tr.dropped ?? [])].map((f) => f.id);
                    const slot = { tagId: tr.tagId, upperId: tr.upperId };
                    ruledBy.set(tr.id, new Set(await window.api.passFolderRuled(slot, ids, tr.which)));
                }
                // The run as it is now (a file may have gone meanwhile).
                const r = runRef.current;
                if (!r || r.t !== start.t) return;
                let pos = r.pos;
                let changed = false;
                const tags = r.tags.map((tr, i) => {
                    const ruled = ruledBy.get(tr.id);
                    if (i < r.t || !tr.files || !ruled) return tr;
                    const here = i === r.t;
                    const from = !here ? 0 : r.pos < 0 ? 0 : current ? r.pos : r.pos + 1;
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
                let next: PassRun = { ...r, tags, pos };
                // Nothing left of this tag from here on: its next stop.
                if (pos >= 0 && pos >= (tags[r.t].files?.length ?? 0)) {
                    next = { ...(await arrive(next, r.t + 1)), t: r.t + 1, pos: -1 };
                }
                setRun(next);
            } finally {
                busy.current = false;
            }
        },
        [arrive, setRun],
    );

    const folderRuleAdded = useCallback(
        async (fileId: number) => {
            const r = runRef.current;
            if (r && r.t < r.tags.length) ruleSpots.current.push({ part: r.tags[r.t].id, fileId });
            await refreshRuled({ current: true });
        },
        [refreshRuled],
    );

    // Undoing the no that emptied the rest of a tag: the run has moved on to
    // the next card, so step back to that tag before its files come back.
    const stepBackForUndo = useCallback(async (): Promise<void> => {
        const r = runRef.current;
        const spot = ruleSpots.current[ruleSpots.current.length - 1];
        if (!r || !spot || !runActiveRef.current || r.pos !== -1 || r.t === 0) return;
        const prev = r.tags[r.t - 1];
        const file = prev.dropped?.find((f) => f.id === spot.fileId);
        if (prev.id !== spot.part || !file) return;
        const slot = { tagId: prev.tagId, upperId: prev.upperId };
        if ((await window.api.passFolderRuled(slot, [file.id], prev.which)).length > 0) return;
        if (runRef.current !== r) return;
        setRun({ ...r, t: r.t - 1, pos: -1 });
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

    const startNow = useCallback(async () => {
        // (A tag may have been deleted since it was added.)
        const slots = (lobby?.slots ?? [])
            .filter((x) => tagMap.has(x.tagId))
            .map((x) => (x.upperId != null && !tagMap.has(x.upperId) ? { ...x, upperId: null } : x));
        if (slots.length === 0 || busy.current) return;
        busy.current = true;
        try {
            const scope: PassScope = {
                folderPrefixes,
                filter: activeFilter,
                feedName:
                    loadedFeed && filterKey(loadedFeed.tree) === filterKey(filter)
                        ? loadedFeed.name
                        : null,
            };
            const fresh: PassRun = {
                scope,
                order: passOrder,
                direction: passDirection,
                tags: slots.map((slot) => ({
                    id: nextId.current++,
                    tagId: slot.tagId,
                    upperId: slot.upperId,
                    which: slot.which,
                    files: null,
                    rest: false,
                    arrived: false,
                })),
                t: 0,
                pos: -1,
                estimates: {},
                before: {},
            };
            try {
                fresh.before = await snapCoverage(scope, slotTagIds(slots));
            } catch {
                // the end card just won't show before → after
            }
            const r = await arrive(fresh, 0);
            setRun(r);
            draft.current = [];
            setLobby(null);
            setRunActive(true);
        } finally {
            busy.current = false;
        }
    }, [lobby, tagMap, folderPrefixes, activeFilter, loadedFeed, filter, passOrder, passDirection, arrive, setRun]);

    const startRun = useCallback(async () => {
        const r = runRef.current;
        if (r && r.t < r.tags.length) setConfirmReplace(true);
        else await startNow();
    }, [startNow]);

    const resumeRun = useCallback(() => {
        const r = runRef.current;
        if (!r) return;
        if (r.exited) setRun({ ...r, exited: false });
        setLobby(null);
        setRunActive(true);
        // Folder noes and tags added meanwhile (in Browse).
        void refreshRuled({ current: true });
    }, [refreshRuled, setRun]);
    const enterPass = useCallback(() => {
        // Already on screen: stays as it is (a finished one gives way).
        if (isRunning(runRef.current)) {
            if (!runActiveRef.current) resumeRun();
        } else if (loaded) openLobby();
        else setLobby(null);
    }, [resumeRun, openLobby, loaded]);
    const exitRun = useCallback(async () => {
        // A step may be loading the next list (and would undo this).
        for (let i = 0; busy.current && i < 100; i++) await new Promise((res) => setTimeout(res, 20));
        const r = runRef.current;
        if (r) setRun({ ...r, exited: true });
        openLobby();
    }, [setRun, openLobby]);
    const leaveRun = useCallback(() => setRunActive(false), []);

    const forward = useCallback(async () => {
        const r = runRef.current;
        if (!r || busy.current) return;
        const next = nextSpot(r, r.t, r.pos);
        if (!next) return;
        const [t, pos] = next;
        if (t !== r.t && t < r.tags.length) {
            busy.current = true;
            try {
                const built = await arrive(r, t);
                setRun({ ...built, t, pos });
            } finally {
                busy.current = false;
            }
        } else {
            setRun({ ...r, t, pos });
        }
    }, [arrive, setRun]);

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
                if (tr.files?.[pos]?.id !== fileId) return;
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
                if (!r.tags.some((x) => x.files?.some((f) => f.path === relativePath))) return;
                let pos = r.pos;
                const tags = r.tags.map((x, i) => {
                    if (!x.files) return x;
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
                if (!r || !r.tags.some((x) => x.files?.some((f) => f.path === oldRelativePath))) return;
                const filename = relativePath.split("/").pop() ?? relativePath;
                const tags = r.tags.map((x) =>
                    x.files?.some((f) => f.path === oldRelativePath)
                        ? { ...x, files: x.files.map((f) => (f.path === oldRelativePath ? { ...f, path: relativePath, filename } : f)) }
                        : x,
                );
                setRun({ ...r, tags });
            }),
        [setRun],
    );

    const back = useCallback(() => {
        const r = runRef.current;
        if (!r || busy.current) return;
        const prev = prevSpot(r, r.t, r.pos);
        if (prev) setRun({ ...r, t: prev[0], pos: prev[1] });
    }, [setRun]);

    const pickTag = useCallback(
        async (tagId: number) => {
            const r = runRef.current;
            if (!r || busy.current || r.t >= r.tags.length) return;
            const c = r.tags.findIndex((x, i) => i > r.t && x.tagId === tagId);
            if (c < 0) return;
            const cur = r.tags[r.t];
            const files = cur.files ?? [];
            // Split at your place: files before it stay here, done (1 goes
            // back through them); the current file and the rest go last.
            const doneCount = r.pos > 0 ? r.pos : 0;
            const done: TagRun[] =
                doneCount > 0 ? [{ ...cur, files: files.slice(0, doneCount), arrived: true, dropped: undefined, fullOrder: undefined }] : [];
            const restPart: TagRun = {
                id: nextId.current++,
                tagId: cur.tagId,
                upperId: cur.upperId,
                which: cur.which,
                files: cur.files ? files.slice(doneCount) : null,
                rest: true,
                arrived: false,
                dropped: cur.dropped,
                fullOrder: cur.fullOrder,
            };
            const others = r.tags.filter((_, i) => i > r.t && i !== c);
            const before = [...r.tags.slice(0, r.t), ...done];
            const tags = [...before, r.tags[c], ...others, restPart];
            const t = before.length;
            busy.current = true;
            try {
                const built = await arrive({ ...r, tags, t, pos: -1 }, t);
                setRun({ ...built, t, pos: -1 });
            } finally {
                busy.current = false;
            }
        },
        [arrive, setRun],
    );

    const replaceFile = useCallback(
        (file: DbFile) => {
            const r = runRef.current;
            if (!r || !r.tags.some((x) => x.files?.some((f) => f.id === file.id))) return;
            setRun({
                ...r,
                tags: r.tags.map((x) =>
                    x.files ? { ...x, files: x.files.map((f) => (f.id === file.id ? file : f)) } : x,
                ),
            });
        },
        [setRun],
    );

    const value = useMemo(
        () => ({
            lobby,
            openLobby,
            updateLobby,
            closeLobby,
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
            pickTag,
            replaceFile,
            folderRuleAdded,
        }),
        [lobby, openLobby, updateLobby, closeLobby, run, runActive, startRun, resumeRun, enterPass, exitRun, loaded, leaveRun, forward, back, pickTag, replaceFile, folderRuleAdded],
    );
    return (
        <PassContext.Provider value={value}>
            {children}
            {confirmReplace && (
                <ConfirmDialog
                    title="Start a new pass?"
                    message="You have an unfinished pass. Starting this one replaces it (everything you answered in it is already saved)."
                    confirmText="Start new pass"
                    danger={false}
                    onConfirm={() => {
                        setConfirmReplace(false);
                        void startNow();
                    }}
                    onCancel={() => setConfirmReplace(false)}
                />
            )}
        </PassContext.Provider>
    );
}

export const usePass = () => useContext(PassContext);

/** Files done and total (later tags estimated), for the progress bar. */
export function runProgress(run: PassRun): { done: number; total: number } {
    let done = 0;
    let total = 0;
    run.tags.forEach((tr, i) => {
        const n = tr.files ? tr.files.length : (run.estimates[tr.id] ?? 0);
        total += n;
        if (i < run.t) done += n;
        else if (i === run.t) done += Math.max(0, run.pos);
    });
    return { done, total };
}

/** Where the run is by tag, counting each tag once: "tag 2 of 3", and
 *  whether this is the rest of a tag set aside. Null on the end card. */
export function tagPosition(run: PassRun): { n: number; of: number; rest: boolean } | null {
    if (run.t >= run.tags.length) return null;
    const order: number[] = [];
    for (const tr of run.tags) if (!order.includes(tr.tagId)) order.push(tr.tagId);
    const cur = run.tags[run.t];
    return { n: order.indexOf(cur.tagId) + 1, of: order.length, rest: cur.rest };
}

/** Every tag in these slots, lower and upper, each once. */
export function slotTagIds(slots: { tagId: number; upperId: number | null }[]): number[] {
    return [...new Set(slots.flatMap((x) => (x.upperId != null ? [x.tagId, x.upperId] : [x.tagId])))];
}
