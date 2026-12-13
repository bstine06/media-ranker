import React, {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import type { DbFile, DbTagWithCategory } from "@renderer/shared/types/types";
import { useTags } from "./TagsContext";
import { useSettings } from "./SettingsContext";
import { publishFileTags } from "@renderer/hooks/useFileTags";
import { isTyping, passScrolling } from "@renderer/lib/keys";
import { fullCoverage } from "@renderer/lib/fullCoverage";
import { byTagOrder } from "@renderer/lib/tagGroups";
import { searchTags } from "@renderer/lib/tagSearch";
import { noteRecentTag } from "@renderer/lib/recentTags";
import { notePick, pickWeights } from "@renderer/lib/pickWeights";
import { useFolders } from "./FolderContext";

// The tag pointer: one tag carried on the cursor wherever it's over media
// (Sweep, Pass, the scroll and single file views; not Compare or Browse's grid).
// The same keys everywhere a pointer surface is active:
//   Space  toggle the tag on the file under the pointer
//   Tab / T (or right click on media)  hold: the picker. Tab steps back
//     through earlier tags, Shift+Tab forward, Space picks; or type to
//     search. Tab (or T) held + 1 / 2: same category / related.
//     Esc (or right click) lets go.
//   `  new random tag, in the picker too until something's typed (and, with Random on, a new one every interval)
//   H  put the pointer away (no pointer, nothing counted) / bring it back
// Coverage: while a tag is up, time a file is really looked at with it
// counts toward a "no" (see sweep coverage). Only Sweep counts it (its lanes
// report their own time); the other views count nothing.

export type FlashKind = "on" | "already" | "denied";

/** The file under the pointer, as a surface reports it. */
export interface PointerTarget {
    file: DbFile;
    /** Sweep draws its own pointer (it has lanes and a resting spot);
     *  everywhere else the cursor overlay draws it. */
    ownPointer?: boolean;
    /** Feedback after a toggle (Sweep flashes the tile). */
    onFlash?: (kind: FlashKind) => void;
    /** Space, before the toggle: true when it took the press itself
     *  (Pass's Doubts: Space keeps a tag rather than taking it off). */
    onSpace?: () => boolean;
    /** The pointer's height on screen (px), for which way search results
     *  open. Default: the mouse. */
    anchorY?: () => number | null;
    /** Off Sweep: draw the pointer here (screen px) instead of on the
     *  mouse. */
    pointAt?: { x: number; y: number };
}

type ListMode = "category" | "related";



interface TagPointerValue {
    /** A pointer surface is active (the keys work). */
    enabled: boolean;
    /** The tag being carried (null: none picked). */
    tag: DbTagWithCategory | null;
    /** H: put away. No pointer drawn, nothing counted, nothing tagged, no
     *  rerolls (random pauses). Tab / T / right click bring it back. */
    hidden: boolean;
    /** The tag a press applies: the one on screen (the old one mid-roll). */
    applyTag: DbTagWithCategory | null;
    /** Mid-reroll: tag names flicking past (null otherwise). */
    rolling: DbTagWithCategory | null;
    reroll: () => void;
    // ── Picker ──
    picking: boolean;
    pickingRef: React.MutableRefObject<boolean>;
    openPicker: () => void;
    closePicker: (picked?: DbTagWithCategory) => void;
    togglePicker: () => void;
    query: string;
    searchMode: boolean;
    setSearchMode: (on: boolean) => void;
    highlight: number;
    setHighlight: (i: number) => void;
    matches: DbTagWithCategory[];
    /** What's typed, as a tag name, when no tag has that name: the last
     *  suggestion makes it (null: a tag has it, or nothing's typed). */
    makeName: string | null;
    /** Picks the highlighted suggestion, or row `at` (making the tag, on
     *  the last row). */
    pickHighlighted: (at?: number) => void;
    stack: DbTagWithCategory[];
    cursor: number;
    listMode: ListMode | null;
    listItems: DbTagWithCategory[];
    listIndex: number;
    /** Related tags, null while loading. */
    related: DbTagWithCategory[] | null;
    resultsAbove: boolean;
    // ── Target ──
    target: PointerTarget | null;
    setTarget: (t: PointerTarget | null) => void;
    /** Clears the target if it's still `t` (a later one wins). */
    clearTarget: (t: PointerTarget) => void;
    /** Space or a click: toggle the tag on a file. */
    toggleTagOn: (file: DbFile) => Promise<FlashKind | null>;
    // ── Surfaces ──
    registerSurface: () => () => void;
    /** The file view's tag box, shown while the pointer is put away: Tab
     *  focuses it instead of bringing the pointer back. Returns the
     *  unregister. */
    registerTagBox: (focus: () => void) => () => void;
    // ── Pass mode ──
    /** A Sweep pass is running: its tag replaces the carried one, the
     *  picker only reorders the job's tags, and nothing random happens. */
    passMode: PassPointer | null;
    setPassMode: (p: PassPointer | null) => void;
}

/** What a running pass hands the pointer. */
export interface PassPointer {
    /** The tag being passed on. */
    tagId: number | null;
}

const TagPointerContext = createContext<TagPointerValue | null>(null);

export function useTagPointer(): TagPointerValue {
    const v = useContext(TagPointerContext);
    if (!v) throw new Error("useTagPointer outside TagPointerProvider");
    return v;
}

/** A view that shows media with the pointer over it: while `active`, the
 *  pointer's keys work. */
export function useTagPointerSurface(active: boolean): void {
    const { registerSurface } = useTagPointer();
    useEffect(() => {
        if (!active) return;
        return registerSurface();
    }, [active, registerSurface]);
}

/** A toggle's feedback on the media, `n` counting so each one restarts. */
/** "skip": a pass's 2 (no answer), flashed across its whole lane. */
export type MediaFlashState = { kind: FlashKind | "skip"; n: number } | null;

/** While the pointer shows over media, the cursor hides (the pointer's
 *  triangle stands in for it), over everything in it too. */
export function usePointerCursorClass(active: boolean): string {
    const { enabled, hidden, picking } = useTagPointer();
    return active && enabled && !hidden && !picking ? "cursor-none [&_*]:!cursor-none" : "";
}

/**
 * For a piece of media off Sweep: hovering it makes `file` the pointer's
 * target (Space toggles on it, its time counts), right click holds the
 * picker, and the cursor hides (the overlay draws the pointer in its place).
 * `flash`: the last toggle's feedback, for <MediaFlash>.
 */
export function usePointerTarget(
    file: DbFile | null,
    active: boolean,
    /** Whether the mouse is over the media right now. For media that can
     *  arrive under a still mouse (a player flown into the file view), which
     *  gets no mouse-enter: checked when the target or `active` changes. */
    isOver?: () => boolean,
): {
    handlers: {
        onMouseEnter: () => void;
        onMouseLeave: () => void;
        onContextMenu: (e: React.MouseEvent) => void;
    };
    cursorClass: string;
    flash: MediaFlashState;
} {
    const { setTarget, clearTarget, togglePicker } = useTagPointer();
    const cursorClass = usePointerCursorClass(active);
    const hovered = useRef(false);
    const [flash, setFlash] = useState<MediaFlashState>(null);
    const target = useMemo<PointerTarget | null>(
        () =>
            file
                ? { file, onFlash: (kind) => setFlash((f) => ({ kind, n: (f?.n ?? 0) + 1 })) }
                : null,
        [file],
    );
    const current = useRef<PointerTarget | null>(null);
    const isOverRef = useRef(isOver);
    isOverRef.current = isOver;
    useEffect(() => {
        if (!hovered.current && isOverRef.current?.()) hovered.current = true;
        const prev = current.current;
        if (hovered.current && active && target) {
            current.current = target;
            setTarget(target);
        } else if (prev) {
            current.current = null;
            clearTarget(prev);
        }
    }, [target, active, setTarget, clearTarget]);
    useEffect(
        () => () => {
            if (current.current) clearTarget(current.current);
        },
        [clearTarget],
    );
    return {
        handlers: {
            onMouseEnter: () => {
                hovered.current = true;
                if (active && target) {
                    current.current = target;
                    setTarget(target);
                }
            },
            onMouseLeave: () => {
                hovered.current = false;
                if (current.current) clearTarget(current.current);
                current.current = null;
            },
            onContextMenu: (e) => {
                if (!active) return;
                e.preventDefault();
                togglePicker();
            },
        },
        cursorClass,
        flash,
    };
}

export function TagPointerProvider({ children }: { children: React.ReactNode }) {
    const { allTags: everyTag, tagMap, refreshTags } = useTags();
    const { rootPath } = useFolders();
    const rootRef = useRef(rootPath);
    rootRef.current = rootPath;
    const {
        sweepTagId,
        setSweepTagId,
    } = useSettings();

    // Random only lands on tags meant for full coverage; any tag can be picked.
    const randomTags = useMemo(() => everyTag.filter(fullCoverage), [everyTag]);

    // A running pass: its tag is carried instead of Sweep's, and there's
    // no picker, no randomness (no `, no rerolls), no H, no Tab+1/2.
    const [passMode, setPassModeState] = useState<PassPointer | null>(null);
    const passRef = useRef<PassPointer | null>(null);
    passRef.current = passMode;

    const tag = passMode
        ? passMode.tagId != null
            ? (tagMap.get(passMode.tagId) ?? null)
            : null
        : sweepTagId != null
          ? (tagMap.get(sweepTagId) ?? null)
          : null;

    // ── Surfaces ─────────────────────────────────────────────────────────
    const [surfaces, setSurfaces] = useState(0);
    const registerSurface = useCallback(() => {
        setSurfaces((n) => n + 1);
        return () => setSurfaces((n) => n - 1);
    }, []);
    const enabled = surfaces > 0;
    const tagBoxRef = useRef<(() => void) | null>(null);
    const registerTagBox = useCallback((focus: () => void) => {
        tagBoxRef.current = focus;
        return () => {
            if (tagBoxRef.current === focus) tagBoxRef.current = null;
        };
    }, []);

    const [hidden, setHidden] = useState(false);
    const hiddenRef = useRef(false);
    hiddenRef.current = hidden;
    // The pointer is always on in a pass.
    const setPassMode = useCallback((p: PassPointer | null) => {
        if (p) setHidden(false);
        setPassModeState(p);
    }, []);

    const [picking, setPicking] = useState(false);
    const pickingRef = useRef(false);
    pickingRef.current = picking;

    // ── Target ───────────────────────────────────────────────────────────
    const [target, setTargetState] = useState<PointerTarget | null>(null);
    const targetRef = useRef<PointerTarget | null>(null);
    // Left while the picker was open: cleared once it closes (so the
    // overlay stays to click a result).
    const leftWhilePicking = useRef(false);
    const setTarget = useCallback((t: PointerTarget | null) => {
        leftWhilePicking.current = false;
        targetRef.current = t;
        setTargetState(t);
    }, []);
    const clearTarget = useCallback((t: PointerTarget) => {
        if (targetRef.current !== t) return;
        if (pickingRef.current && !t.ownPointer) {
            leftWhilePicking.current = true;
            return;
        }
        targetRef.current = null;
        setTargetState(null);
    }, []);

    // The mouse, for which way search results open.
    const mouseY = useRef(0);
    useEffect(() => {
        const onMove = (e: MouseEvent) => {
            mouseY.current = e.clientY;
        };
        window.addEventListener("mousemove", onMove, true);
        return () => window.removeEventListener("mousemove", onMove, true);
    }, []);

    // ── Tag, history, random ─────────────────────────────────────────────
    // Tags carried before this one, most recent last, for going back.
    const tagHistory = useRef<number[]>([]);
    // Counts rerolls, so the pointer can play its roll animation.
    const [rollSeq, setRollSeq] = useState(0);
    const reroll = useCallback(() => {
        if (passRef.current) return;
        const pool = randomTags.filter((t) => t.id !== sweepTagId);
        if (pool.length === 0) return;
        if (sweepTagId != null) tagHistory.current.push(sweepTagId);
        setSweepTagId(pool[Math.floor(Math.random() * pool.length)].id);
        setRollSeq((n) => n + 1);
    }, [randomTags, sweepTagId, setSweepTagId]);

    const pickTag = useCallback(
        (t: DbTagWithCategory) => {
            // In a pass the run decides the tag.
            if (passRef.current) return;
            if (sweepTagId != null && sweepTagId !== t.id) tagHistory.current.push(sweepTagId);
            setSweepTagId(t.id);
            noteRecentTag(rootRef.current, t.id);
        },
        [sweepTagId, setSweepTagId],
    );

    // Earlier tags, most recent first, each once, leaving out the current
    // one and any since deleted: the picker's history stack. Read while
    // rendering (it only changes with the tag).
    const pastTags = (() => {
        const out: DbTagWithCategory[] = [];
        const seenIds = new Set<number>(sweepTagId != null ? [sweepTagId] : []);
        const h = tagHistory.current;
        for (let i = h.length - 1; i >= 0 && out.length < 50; i--) {
            if (seenIds.has(h[i])) continue;
            seenIds.add(h[i]);
            // Any tag still there.
            const t = tagMap.get(h[i]);
            if (t) out.push(t);
        }
        return out;
    })();

    // Reroll animation: tag names flick past, slowing down, then it lands
    // on the new tag. Until it lands, presses still use the tag that was
    // showing before: the new one hasn't been seen yet.
    const [rolling, setRolling] = useState<DbTagWithCategory | null>(null);
    const [rollFrom, setRollFrom] = useState<DbTagWithCategory | null>(null);
    const shownTag = useRef(tag);
    const firstRoll = useRef(rollSeq);
    useEffect(() => {
        if (rollSeq === firstRoll.current || randomTags.length < 2) return;
        setRollFrom(shownTag.current);
        const steps = [40, 45, 50, 60, 70, 85, 105, 130, 160];
        const timers: ReturnType<typeof setTimeout>[] = [];
        let at = 0;
        steps.forEach((delay) => {
            at += delay;
            timers.push(
                setTimeout(
                    () => setRolling(randomTags[Math.floor(Math.random() * randomTags.length)]),
                    at - delay,
                ),
            );
        });
        timers.push(
            setTimeout(() => {
                setRolling(null);
                setRollFrom(null);
            }, at),
        );
        return () => {
            timers.forEach(clearTimeout);
            setRolling(null);
            setRollFrom(null);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rollSeq]);
    // After the roll effect, so it still sees the tag from before a reroll.
    useEffect(() => {
        shownTag.current = tag;
    }, [tag]);
    const applyTag = rollFrom ?? tag;
    const applyTagRef = useRef(applyTag);
    applyTagRef.current = applyTag;

    // ── Toggle ───────────────────────────────────────────────────────────
    // Failsafe: a file that already had the tag before the pointer touched
    // it (added some other way) isn't untagged by the first press: that
    // just flashes as if adding it. The second one removes it. Tags added
    // with the pointer come off in one, as usual. A new tag starts over.
    const addedHere = useRef(new Set<number>());
    const confirmed = useRef(new Set<number>());
    useEffect(() => {
        addedHere.current = new Set();
        confirmed.current = new Set();
    }, [tag?.id]);
    const toggleTagOn = useCallback(async (file: DbFile): Promise<FlashKind | null> => {
        // Put away (H): no tagging by any route (Space, a click on a tile),
        // since the tag can't be seen.
        if (hiddenRef.current) return null;
        const t = applyTagRef.current;
        if (!t) return null;
        const current = await window.api.getTags(file.id);
        const has = current.find((x) => x.id === t.id);
        const state = has ? (has.inherited ? "inherited" : "own") : null;
        const id = file.id;
        if (state === "inherited") return "denied";
        if (state === "own" && !addedHere.current.has(id) && !confirmed.current.has(id)) {
            confirmed.current.add(id);
            return "already";
        }
        const next =
            state === "own"
                ? await window.api.removeTag(file.id, t.name)
                : await window.api.addTag(file.id, t.name);
        publishFileTags(file.id, next);
        if (state === null) {
            // Refused: the file's folder rules the tag out.
            if (!next.some((x) => x.id === t.id)) return "denied";
            addedHere.current.add(id);
            return "on";
        }
        addedHere.current.delete(id);
        confirmed.current.delete(id);
        return null;
    }, []);
    const toggleTarget = useCallback(async () => {
        const t = targetRef.current;
        if (!t || t.onSpace?.()) return;
        const kind = await toggleTagOn(t.file);
        if (kind) t.onFlash?.(kind);
    }, [toggleTagOn]);

    // ── Picker ───────────────────────────────────────────────────────────
    // Typing replaces the pill's text, searching every tag
    // (forgiving small typos), with suggestions (8 at most): Tab or ↓
    // steps down, round to the top after the last, Shift+Tab or ↑ up; Enter,
    // two spaces in a row or a click picks (one space types). Before typing, the history rolodex: Tab back,
    // Shift+Tab forward, Space picks. Esc lets go (the tag stays). While
    // it's open, letters and digits type, so every other key waits.
    const [query, setQuery] = useState("");
    const [searchMode, setSearchMode] = useState(false);
    const searchModeRef = useRef(false);
    searchModeRef.current = searchMode;
    const [highlight, setHighlight] = useState(0);
    // The history stack: 0 is the current tag, 1 the one before, and so on.
    const [cursor, setCursor] = useState(0);
    const stack = useMemo(() => (tag ? [tag, ...pastTags] : pastTags), [tag, pastTags]);
    // Holding Tab (or T), a digit opens a list, a rolodex of its own that
    // stays open: 1 the current tag's category, 2 tags often on the same
    // files. In it, Tab /
    // Shift+Tab move, Space or Enter picks, Esc leaves as it was.
    const [listMode, setListMode] = useState<ListMode | null>(null);
    const listModeRef = useRef<ListMode | null>(null);
    listModeRef.current = listMode;
    const [listIndex, setListIndex] = useState(0);
    // Hold keys down right now (Tab, or the T that opened it): with one
    // held, 1 / 2 open the lists.
    const heldKeys = useRef(new Set<string>());
    // 1: the current tag's category (no category: the other uncategorized
    // tags), in Tag Manager order, starting after the current tag.
    const categoryList = useMemo(() => {
        if (!tag) return [];
        const same = [...everyTag]
            .filter((t) => (t.category_id ?? null) === (tag.category_id ?? null))
            .sort(byTagOrder);
        const at = same.findIndex((t) => t.id === tag.id);
        const from = at >= 0 ? [...same.slice(at + 1), ...same.slice(0, at)] : same;
        return from.filter((t) => t.id !== tag.id);
    }, [tag, everyTag]);
    // Fetched when the picker opens: tag ids most often on the same files as
    // the current tag (null while loading).
    const [relatedIds, setRelatedIds] = useState<number[] | null>(null);
    useEffect(() => {
        if (!picking) return;
        let stale = false;
        setRelatedIds(tag ? null : []);
        if (tag) {
            window.api.getRelatedTags(tag.id).then((rows) => {
                if (!stale) setRelatedIds(rows.map((r) => r.id).filter((id) => id !== tag.id));
            });
        }
        return () => {
            stale = true;
        };
    }, [picking, tag]);
    // 2: the related ones.
    const related = useMemo(() => {
        if (relatedIds === null) return null;
        return relatedIds
            .map((id) => tagMap.get(id))
            .filter((t): t is DbTagWithCategory => !!t)
            .slice(0, 30);
    }, [relatedIds, tagMap]);
    // Like the history rolodex, the current tag stays in front (0) and the
    // list rises behind it.
    const listItems = useMemo(() => {
        const list =
            listMode === "category" ? categoryList : listMode === "related" ? (related ?? []) : [];
        return tag && listMode ? [tag, ...list] : list;
    }, [listMode, categoryList, related, tag]);
    // Results open above the pointer when it's in the lower half.
    const [resultsAbove, setResultsAbove] = useState(false);
    // What's picked from this search more often comes higher (lib/pickWeights).
    const matches = useMemo(() => {
        const w = pickWeights("tagging", rootRef.current);
        return searchTags(query.trim(), everyTag, 8, (t) => w[`tag:${t.id}`] ?? 0);
    }, [query, everyTag]);
    const makeName = useMemo(() => {
        const name = query.trim().replace(/\s+/g, " ").toLowerCase();
        return name && !everyTag.some((t) => t.name === name) ? name : null;
    }, [query, everyTag]);
    /** Rows in the suggestions: the matches, then "Make tag" if there is one. */
    const rowCount = matches.length + (makeName ? 1 : 0);
    // (Only a space added or removed: the same search, the highlight stays.)
    const searched = query.trim();
    useEffect(() => setHighlight(0), [searched]);

    const openPicker = useCallback(() => {
        if (pickingRef.current || passRef.current) return;
        // Opening it (Tab / T, right click) brings a put-away pointer back.
        if (hiddenRef.current) setHidden(false);
        setQuery("");
        setSearchMode(false);
        setCursor(0);
        setListMode(null);
        setListIndex(0);
        const y = targetRef.current?.anchorY?.() ?? mouseY.current;
        setResultsAbove(y > window.innerHeight / 2);
        pickingRef.current = true;
        setPicking(true);
    }, []);

    const closePicker = useCallback(
        (picked?: DbTagWithCategory) => {
            if (!pickingRef.current) return;
            pickingRef.current = false;
            setPicking(false);
            setSearchMode(false);
            setListMode(null);
            if (leftWhilePicking.current) {
                leftWhilePicking.current = false;
                targetRef.current = null;
                setTargetState(null);
            }
            if (picked) pickTag(picked);
        },
        [pickTag],
    );
    const togglePicker = useCallback(() => {
        if (pickingRef.current) closePicker();
        else openPicker();
    }, [openPicker, closePicker]);

    // Typing a letter or digit turns the front pill into the search, right
    // there (the rest of the rolodex goes).
    const startSearch = useCallback(
        (first: string) => {
            setQuery((q) => q + first);
            setSearchMode(true);
            setListMode(null);
        },
        [],
    );

    // No surface up (another view): it closes.
    useEffect(() => {
        if (!enabled) closePicker();
    }, [enabled, closePicker]);

    // ── Keys ─────────────────────────────────────────────────────────────
    // Caught first (capture) and kept from everything else: the views' own
    // keys, the app-wide Z.
    // A new tag from what's typed: made (no category), then picked.
    const makeAndPick = useCallback(
        async (name: string) => {
            const made = await window.api.createTag(name, null);
            notePick("tagging", rootRef.current, `tag:${made.id}`);
            await refreshTags();
            closePicker({ ...made, category: null });
        },
        [refreshTags, closePicker],
    );
    const pickState = useRef({ matches, highlight, query, makeName, rowCount });
    pickState.current = { matches, highlight, query, makeName, rowCount };
    const pickHighlighted = useCallback((at?: number) => {
        const { matches, highlight, makeName } = pickState.current;
        const row = at ?? highlight;
        if (matches[row]) {
            notePick("tagging", rootRef.current, `tag:${matches[row].id}`);
            closePicker(matches[row]);
        } else if (makeName && row === matches.length) void makeAndPick(makeName);
    }, [closePicker, makeAndPick]);
    const stackState = useRef({ stack, cursor, listItems, listIndex });
    stackState.current = { stack, cursor, listItems, listIndex };
    const actions = useRef({ reroll, toggleTarget });
    actions.current = { reroll, toggleTarget };
    useEffect(() => {
        if (!enabled) return;
        const isHoldKey = (code: string) => code === "Tab" || code === "KeyT";
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            // A pass's auto-scroll has the keys (any of them stops it).
            if (passScrolling.on) return;
            if (!pickingRef.current) {
                // A dialog over the view (Settings, a confirm) keeps its keys.
                if (isTyping() || document.querySelector("[data-modal]")) return;
                // Only over media (a target): elsewhere the keys are the
                // page's (T types, Tab moves focus). In a pass, Tab is
                // kept from the page everywhere.
                const pass = passRef.current;
                // Put away with the file view's tag box up: Tab goes to the
                // box (T, H or a right click still bring the pointer back).
                if (e.code === "Tab" && hiddenRef.current && tagBoxRef.current && !pass) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    tagBoxRef.current();
                    return;
                }
                if (!targetRef.current && !(pass && isHoldKey(e.code))) return;
                // In a pass, Tab is the run's (auto-scroll): only kept from
                // the page.
                if (pass && e.code === "Tab") {
                    e.preventDefault();
                    return;
                }
                const claim = () => {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                };
                // Put away (H), the pointer does nothing: Space and ` are
                // still caught (so they don't fall through to the view)
                // but tag nothing and roll nothing. Tab / T bring it back
                // and open the picker; H brings it back as it was.
                if (isHoldKey(e.code)) {
                    claim();
                    if (e.repeat) return;
                    // Nothing to pick in a pass.
                    if (pass) return;
                    heldKeys.current.add(e.code);
                    openPicker();
                } else if (e.code === "Space") {
                    claim();
                    if (!e.repeat && !hiddenRef.current) actions.current.toggleTarget();
                } else if (e.code === "Backquote") {
                    claim();
                    if (!e.repeat && !hiddenRef.current && !pass) actions.current.reroll();
                } else if (e.code === "KeyH") {
                    claim();
                    // The pointer is always on in a pass.
                    if (!e.repeat && !pass) setHidden((h) => !h);
                }
                return;
            }
            e.preventDefault();
            e.stopImmediatePropagation();
            const { query, rowCount } = pickState.current;
            const searching = searchModeRef.current;
            const step = (by: 1 | -1) =>
                setHighlight((i) => (rowCount ? (i + by + rowCount) % rowCount : 0));
            const { stack, cursor, listItems, listIndex } = stackState.current;
            const mode = listModeRef.current;
            // Holding Tab never steps on its own (no key repeat), and the T
            // that opened the picker doesn't type while it's held.
            if (e.code === "Tab" && e.repeat) return;
            if (e.code === "KeyT" && heldKeys.current.has("KeyT")) return;
            if (e.code === "Tab") heldKeys.current.add("Tab");
            const listKey =
                e.code === "Digit1" ? "category" : e.code === "Digit2" ? "related" : null;
            // (Held + 3 does nothing: not a search for "3" by a slip.)
            if (e.code === "Digit3" && heldKeys.current.size > 0) return;
            if (listKey && heldKeys.current.size > 0) {
                // Tab (or T) held + 1 / 2: open that list, or step down it.
                if (e.repeat) return;
                if (mode === listKey) {
                    setListIndex((i) => (listItems.length ? (i + 1) % listItems.length : 0));
                } else {
                    setListMode(listKey);
                    setListIndex(0);
                    setSearchMode(false);
                    setQuery("");
                }
                return;
            }
            if (e.key === "Escape") {
                closePicker();
            } else if (e.code === "Backquote" && !e.shiftKey && !(searching && query)) {
                // Nothing typed (no tag starts with `): a new random tag, as
                // outside the picker.
                if (e.repeat) return;
                closePicker();
                actions.current.reroll();
            } else if (mode && !searching && (e.code === "Space" || e.key === "Enter")) {
                // On the front card: keeps the current tag.
                if (e.repeat) return;
                if (listIndex > 0) closePicker(listItems[listIndex]);
                else closePicker();
            } else if (e.code === "Tab" && !searching && !mode) {
                // The history stack: Tab further back, Shift+Tab toward now.
                const next = e.shiftKey
                    ? Math.max(cursor - 1, 0)
                    : Math.min(cursor + 1, Math.max(0, stack.length - 1));
                // Nothing is picked until Space or Enter.
                setCursor(next);
            } else if (e.code === "Tab" && mode && !searching) {
                // A list works like the history: Tab further in, Shift+Tab
                // back toward the front card; Space or Enter picks.
                const next = e.shiftKey
                    ? Math.max(listIndex - 1, 0)
                    : Math.min(listIndex + 1, Math.max(0, listItems.length - 1));
                setListIndex(next);
            } else if (e.code === "Tab") {
                // Searching: the next suggestion (Shift: the one before),
                // round at the ends. It never picks.
                step(e.shiftKey ? -1 : 1);
            } else if (e.code === "Space" && searching) {
                // A space types (never first); a second one right after it
                // picks. Held down it's one press.
                if (e.repeat || !query) return;
                if (!query.endsWith(" ")) setQuery((q) => `${q} `);
                else pickHighlighted();
            } else if (e.key === "Enter" || e.code === "Space") {
                if (e.repeat) return;
                if (searching) {
                    pickHighlighted();
                } else if (cursor > 0) {
                    // An earlier tag: take it and carry on.
                    closePicker(stack[cursor]);
                } else {
                    // The current tag: just let go.
                    closePicker();
                }
            } else if (e.key === "ArrowDown") {
                step(1);
            } else if (e.key === "ArrowUp") {
                step(-1);
            } else if (e.key === "Backspace") {
                // Past the last letter: back to the history stack.
                if (query) setQuery((q) => q.slice(0, -1));
                else if (searching) {
                    setSearchMode(false);
                    setListMode(null);
                }
            } else if (e.key.length === 1) {
                if (searching) setQuery((q) => q + e.key.toLowerCase());
                else startSearch(e.key.toLowerCase());
            }
        };
        // The hold key is only tracked as held (held + 1 / 2 opens a
        // list, which then stays open until a pick or Esc).
        const onKeyUp = (e: KeyboardEvent) => {
            heldKeys.current.delete(e.code);
        };
        const onBlur = () => {
            heldKeys.current.clear();
        };
        window.addEventListener("keydown", onKey, true);
        window.addEventListener("keyup", onKeyUp, true);
        window.addEventListener("blur", onBlur);
        return () => {
            window.removeEventListener("keydown", onKey, true);
            window.removeEventListener("keyup", onKeyUp, true);
            window.removeEventListener("blur", onBlur);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, openPicker, closePicker, startSearch, pickHighlighted]);

    const value: TagPointerValue = {
        enabled,
        tag,
        hidden,
        applyTag,
        rolling,
        reroll,
        picking,
        pickingRef,
        openPicker,
        closePicker,
        togglePicker,
        query,
        searchMode,
        setSearchMode,
        highlight,
        setHighlight,
        matches,
        makeName,
        pickHighlighted,
        stack,
        cursor,
        listMode,
        listItems,
        listIndex,
        related,
        resultsAbove,
        target,
        setTarget,
        clearTarget,
        toggleTagOn,
        registerSurface,
        registerTagBox,
        passMode,
        setPassMode,
    };

    return <TagPointerContext.Provider value={value}>{children}</TagPointerContext.Provider>;
}
