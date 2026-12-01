import {
    useEffect,
    useLayoutEffect,
    useMemo,
    useState,
    useCallback,
    useRef,
} from "react";
import type {
    DbFile,
    DbTag,
    PoolFilter,
    View,
} from "../shared/types/types";
import { toMediaUrl } from "../lib/media";
import { preloadImage } from "../lib/imageCache";
import { MediaSpot, playerSelector, useMediaScope } from "@renderer/media/MediaLayer";
import { Liftable } from "@renderer/media/Liftable";
import { claimSpaceAndTab, isTyping } from "@renderer/lib/keys";
import { isEditable, setUndoOverride } from "@renderer/lib/undoOverride";
import { useTags } from "@renderer/contexts/TagsContext";
import { useFolders } from "@renderer/contexts/FolderContext";
import { showInFolder } from "@renderer/lib/filesystem";
import { TagPill } from "./TagPill";
import { PinIcon } from "./icons/PinIcon";
import { useRotation } from "@renderer/hooks/useRotation";
import { RankScale, useRankScale, type ScaleState } from "./RankScale";
import { CollectionChip } from "./ScopeSummary";
import { usePin } from "@renderer/contexts/PinContext";
import { tapeStop } from "@renderer/lib/tapeStop";
import { useLaneFullscreen } from "./lane";
import SingleFileView from "./SingleFileView";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useStatus } from "@renderer/contexts/StatusContext";
import { INSPECT_EASE, INSPECT_MS, INSPECT_OUT_MS, flightCss, flyTo, pictureRect, shownVideo } from "@renderer/lib/inspect";

async function preloadFile(rootPath: string, file: DbFile): Promise<void> {
    if (file.media_type === "video") return;
    preloadImage(toMediaUrl(rootPath, file.path, file.content_hash));
}

/** How many files − / + step through. */
const SIZES = [2, 3, 4, 6, 8];
/** Where 1 / 2 / 3 point among `n` files side by side (−1: nowhere). */
const digitPlace = (code: string, n: number): number =>
    n > 3
        ? ["Digit1", "Digit2", "Digit3"].indexOf(code)
        : code === "Digit1"
          ? 0
          : code === "Digit3"
            ? n - 1
            : code === "Digit2" && n === 3
              ? 1
              : -1;

/** Up to this many are in one row (and in order, with the scale). */
const ONE_ROW = 4;

/** Where a file is (% of the width and height). */
interface Place {
    left: number;
    top: number;
    width: number;
    height: number;
    /** It has a place (a marked one still does). */
    live: boolean;
}
interface Layout {
    places: Place[];
    /** Left to right; of one row, also the ones dropped from it. */
    rows: number[][];
    /** The ones with a place, in reading order. */
    order: number[];
}
/** Over four start in two rows; all but four get marked to go first. */
const marksOf = (n: number): number => Math.max(0, n - ONE_ROW);
/**
 * Where each of `n` files is. Over four are in two rows: the first ones
 * dropped are only marked, and nothing moves until there are four left, which
 * then become one row (left to right as they were). In one row, a dropped
 * file at an end is off its own side at the size it had, another stays where
 * it was and its neighbours close over it. `removed` (−) ones have no place.
 */
function layoutOf(n: number, out: number[], removed: number[]): Layout {
    const places: Place[] = Array.from({ length: n }, () => ({ left: 0, top: 0, width: 0, height: 100, live: true }));
    const all = places.map((_, i) => i);
    let rows = n > ONE_ROW ? [all.slice(0, Math.ceil(n / 2)), all.slice(Math.ceil(n / 2))] : [all];
    const liveIn = (row: number[]): number[] => row.filter((i) => places[i].live);
    const share = (): void => {
        const full = rows.filter((row) => liveIn(row).length > 0);
        full.forEach((row, y) => {
            const ids = liveIn(row);
            ids.forEach((i, x) => {
                const width = 100 / ids.length;
                Object.assign(places[i], { left: x * width, width, top: (y * 100) / full.length, height: 100 / full.length });
            });
        });
    };
    share();
    let rest = out;
    if (rows.length === 2) {
        for (const i of removed) if (places[i]) places[i].live = false;
        share();
        const dropped = out.filter((i) => !removed.includes(i));
        const marks = marksOf(n - removed.length);
        if (marks > 0 && dropped.length < marks) return { places, rows, order: rows.flatMap(liveIn) };
        for (const i of dropped.slice(0, marks)) if (places[i]) places[i].live = false;
        const middle = (k: number): number => places[k].left + places[k].width / 2;
        rows = [rows.flatMap(liveIn).sort((a, b) => middle(a) - middle(b) || places[a].top - places[b].top)];
        share();
        rest = dropped.slice(marks);
    }
    for (const i of rest) {
        const p = places[i];
        if (!p?.live) continue;
        const row = liveIn(rows[0]);
        p.live = false;
        if (i === row[0]) p.left = -p.width;
        else if (i === row[row.length - 1]) p.left = 100;
        share();
    }
    return { places, rows, order: rows.flatMap(liveIn) };
}
const indexesOf = (files: DbFile[], out: number[]): number[] =>
    out.map((id) => files.findIndex((f) => f.id === id)).filter((i) => i >= 0);
const layoutFor = (files: DbFile[], out: number[], removed: number[]): Layout =>
    layoutOf(files.length, indexesOf(files, out), indexesOf(files, removed));

const allActive = (files: (DbFile | undefined)[]): files is DbFile[] => files.every((f) => f?.status === "active");
const sameFiles = (a: DbFile[] | null, b: DbFile[] | null): boolean =>
    a?.length === b?.length && !!a && a.every((f, i) => f.id === b?.[i].id);

// After a new pair appears, ignore S this long so an extra keypress meant
// for the last round doesn't pick on the new one.
const PICK_LOCKOUT_MS = 175;
/** The transition setting is the whole of it: this share for the loser
 *  blurring while the ticks glide, the rest for the next pair coming in. */
const SHOW_SHARE = 0.7;
const LOSE_BLUR = 4;
/** The lens going from one file to another. */
const LENS_MS = 120;
/** A file being marked to go. */
const MARK_MS = 150;
/** After the grid becomes a row, or a drop leaves two: Space and clicks wait. */
const PAIR_GUARD_MS = 400;

// Matchups remembered for undo (⌘Z): undoing a pick puts it back on screen.
const UNDO_LIMIT = 200;
/** Pairs remembered for replaying after an undo (see replayRef). */
const REPLAY_LIMIT = 5;

/** A set on its way out (see show). */
interface OldPage {
    key: number;
    files: DbFile[];
    cols: number[];
    out: number[];
    removed: number[];
    scale: ScaleState;
}

interface UndoEntry {
    pair: DbFile[];
    focus: number;
    held: DbFile[];
}

export default function CompareView({
    active,
    setView,
    immersive,
    setImmersive,
}: {
    active: boolean;
    setView: (view: View) => void;
    immersive: boolean;
    setImmersive: (on: boolean) => void;
}): JSX.Element {
    const [pair, setPair] = useState<DbFile[] | null>(null);
    const [loading, setLoading] = useState(true);
    const [comparing, setComparing] = useState(false);
    // Always one file focused (its place in `pair`): it has the sound and
    // gets Space / Q / E / R / K / G. The keys and the mouse move it.
    const [focusAt, setFocusAt] = useState(0);
    // Dropped so far, in order, with the ones that don't count any more
    // (− was pressed) among them. Nothing is saved until two are left and
    // one of them is picked.
    const [out, setOutState] = useState<number[]>([]);
    const [removed, setRemovedState] = useState<number[]>([]);
    const outRef = useRef(out);
    const removedRef = useRef(removed);
    const setOut = (ids: number[], gone: number[]): void => {
        outRef.current = ids;
        removedRef.current = gone;
        setOutState(ids);
        setRemovedState(gone);
    };
    const dropped = out.filter((id) => !removed.includes(id));
    const focus = ((): number => {
        if (!pair) return 0;
        const { order } = layoutFor(pair, out, removed);
        const ok = (i: number): boolean => order.includes(i);
        for (let d = 0; d <= pair.length; d++) {
            if (ok(focusAt + d)) return focusAt + d;
            if (ok(focusAt - d)) return focusAt - d;
        }
        return 0;
    })();
    // A side open in the file view, as an inspection: its very player flies
    // from that side to the file view and back on closing (Compare stays
    // underneath, dimmed).
    const [inspect, setInspect] = useState<{
        file: DbFile;
        closing: boolean;
        /** The file view is up: Compare dims from now. */
        shown: boolean;
    } | null>(null);
    const inspectRef = useRef(inspect);
    inspectRef.current = inspect;
    // Sound: none from Compare while a file view is up. Once it's going back,
    // the other side may be heard again at once (focus can move there during
    // the flight); the opened side's player is the file view's till it lands.
    const audibleDuringInspect = (id: number): boolean =>
        !inspect || (inspect.closing && inspect.file.id !== id);
    // The file changed in place (rotated, renamed): same inspection.
    const setInspectedFile = useCallback(
        (update: (f: DbFile) => DbFile) =>
            setInspect((i) => {
                if (!i) return i;
                const file = update(i.file);
                return file === i.file ? i : { ...i, file };
            }),
        [],
    );
    const cardsRef = useRef<HTMLDivElement>(null);
    // A file's player: drawn by the media layer (over the card's spot), one
    // per file.
    const mediaScope = useMediaScope();
    const rootOf = (id: number): HTMLElement | null => document.querySelector(playerSelector(mediaScope, id));
    const videoOf = (id: number): HTMLVideoElement | null => shownVideo(rootOf(id));
    const openInspect = useCallback((file: DbFile) => {
        if (!inspectRef.current) setInspect({ file, closing: false, shown: false });
    }, []);
    // The file view's spot goes: the player flies back to its side if that
    // side still shows it (the layer's claims do that by themselves).
    const closeInspect = useCallback(() => {
        const i = inspectRef.current;
        if (!i || i.closing) return;
        const next = { ...i, closing: true };
        inspectRef.current = next;
        setInspect(next);
        // Compare is back in charge from now, not from the landing: the other
        // side plays again at once (its keys are on again too; see
        // keysEnabled).
        resumeOthers();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // G again, or Esc, closes the file view (back to its side, like ← Back).
    // An open tag picker keeps Esc for itself.
    const inspecting = !!inspect && !inspect.closing;
    // F / Esc: full screen, as in Sweep and Pass.
    const noPicking = useRef(false);
    useLaneFullscreen({
        active,
        immersive,
        setImmersive,
        pickingRef: noPicking,
        inspected: inspecting,
        closeInspected: closeInspect,
        ownKeys: true,
    });
    useEffect(() => {
        if (!active || !inspecting) return;
        const onKey = (e: KeyboardEvent) => {
            if ((e.code !== "KeyG" && e.code !== "Escape") || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
            if (document.querySelector("[data-modal]")) return;
            e.preventDefault();
            closeInspect();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active, inspecting, closeInspect]);
    // Nothing moves behind the file view: the other videos pause as
    // Compare dims, and pick up again on closing if they were playing.
    const resumeOther = useRef<number[]>([]);
    const resumeOthers = (): void => {
        for (const id of resumeOther.current) videoOf(id)?.play().catch(() => {});
        resumeOther.current = [];
    };
    const onInspectShown = useCallback(() => {
        const i = inspectRef.current;
        if (!i || i.shown) return;
        const others = (pairRef.current ?? []).map((f) => f.id).filter((id) => id !== i.file.id);
        resumeOther.current = others.filter((id) => videoOf(id)?.paused === false);
        others.forEach((id) => videoOf(id)?.pause());
        // Marked at once: a second call (development's strict mode runs it
        // twice) would find the other side paused and forget it was playing.
        inspectRef.current = { ...i, shown: true };
        setInspect((s) => (s && !s.shown ? { ...s, shown: true } : s));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Landed back (or faded out): the file view goes.
    const onInspectClosed = useCallback(() => {
        resumeOthers();
        inspectRef.current = null;
        setInspect(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const undoStackRef = useRef<UndoEntry[]>([]);
    // What a delete took away, by the deleted file: the matchup on screen
    // (if the file was in it) as it was, with the focus, the pin and
    // the undo list before the delete dropped its pairs.
    // Undoing that delete (here or in any view) puts them back.
    type LostToDelete = {
        n: number;
        pair: DbFile[] | null;
        focus: number;
        pinned: DbFile | null;
        held: DbFile[];
        undoStack: UndoEntry[];
    };
    const lostRef = useRef(new Map<number, LostToDelete>());
    const lostCount = useRef(0);
    const pairShownAtRef = useRef(0);
    // Each card's rotate-left, for R on the focused file (by file).
    const rotates = useRef(new Map<number, () => void>()).current;
    // Files taken off the screen before they were picked (−): they come back
    // with +, or with the next pick.
    const heldRef = useRef<DbFile[]>([]);

    const { activeFilter, activeFilterKey: tagKey } = useTags();
    const {
        compareBothAudio,
        toggleCompareBothAudio,
        compareUnsettled,
        toggleCompareUnsettled,
        compareTransition,
        compareInfo,
        compareCount,
        setCompareCount,
        toggleCompareInfo,
        showLibraryRank,
    } = useSettings();
    const transitionMs = useRef(compareTransition);
    transitionMs.current = compareTransition;
    // Read by loadPair, so flipping it only changes the next pair.
    const unsettledRef = useRef(compareUnsettled);
    unsettledRef.current = compareUnsettled;
    const countRef = useRef(compareCount);
    countRef.current = compareCount;
    const { setStatus, resetStatus } = useStatus();
    // Status messages from Compare: a new one cancels the previous one's
    // timer, so an older message's reset can't wipe a newer message.
    const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const flashStatus = (message: string, ms: number) => {
        if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
        setStatus(message);
        statusTimerRef.current = setTimeout(resetStatus, ms);
    };
    const { rootPath, folderPrefixes } = useFolders();
    // Everything comes from the sidebar's ticked collections (the shared
    // selection).
    const laneKey = JSON.stringify(folderPrefixes);

    // Next pair, fetched + preloaded in the background. Tagged with the filter
    // state it was fetched under so it's discarded if filters change.
    const prefetchedRef = useRef<{
        key: string;
        pair: DbFile[];
    } | null>(null);

    // ── Replaying after an undo ─────────────────────────────────────────────
    // Undoing a pick brings its pair back; the pair that was on screen goes
    // to the front of this list (the last REPLAY_LIMIT, sides kept). Picking
    // again, or redoing, shows those pairs again in order instead of new
    // ones. A different pin, selection, filter or number of files drops the
    // list.
    type ReplayEntry = {
        pair: DbFile[];
        scope: string;
    };
    const replayRef = useRef<ReplayEntry[]>([]);
    /** The undone picks, by pair. */
    const undonePairs = useRef<Set<string>>(new Set());
    // Pinned: in every set until it's unpinned.
    const { pinned, pin, unpin } = usePin();
    const pinnedRef = useRef(pinned);
    pinnedRef.current = pinned;
    const scopeRef = useRef("");
    scopeRef.current = `${laneKey}|${tagKey}|${compareCount}|${pinned?.id ?? ""}`;
    const pairKey = (p: DbFile[]) => p.map((f) => f.id).sort((x, y) => x - y).join("-");
    const dropReplay = () => {
        replayRef.current = [];
        undonePairs.current.clear();
    };

    const pool: PoolFilter = { folderPrefixes, filter: activeFilter };
    const poolRef = useRef(pool);
    poolRef.current = pool;
    /** What the next files are fetched under. */
    const fetchKey = (): string =>
        JSON.stringify([
            laneKey,
            tagKey,
            rootPath,
            pinnedRef.current?.id ?? null,
            unsettledRef.current,
            countRef.current,
            heldRef.current.map((f) => f.id),
        ]);
    const fetchNext = async (onScreen: DbFile[] | null): Promise<DbFile[] | null> => {
        const pinId = pinnedRef.current?.id ?? null;
        const next = await window.api.getSet(
            pool,
            countRef.current,
            { unsettled: unsettledRef.current, avoid: onScreen?.map((f) => f.id) ?? [] },
            heldRef.current.map((f) => f.id),
            pinId,
        );
        // The pinned one keeps its place.
        const was = onScreen?.findIndex((f) => f.id === pinId) ?? -1;
        if (!next || was < 0) return next;
        const at = Math.min(was, next.length - 1);
        const others = next.filter((f) => f.id !== pinId);
        const mine = next.find((f) => f.id === pinId);
        return mine ? [...others.slice(0, at), mine, ...others.slice(at)] : next;
    };
    /** Fetches what comes after `onScreen`, in the background. */
    const prefetch = (onScreen: DbFile[] | null): void => {
        const key = fetchKey();
        prefetchedRef.current = null;
        fetchNext(onScreen)
            .then((next) => {
                // Don't queue up the very files we're showing right now.
                if (!next || next.every((f) => onScreen?.some((o) => o.id === f.id))) return;
                prefetchedRef.current = { key, pair: next };
                for (const f of next) preloadFile(rootPath!, f);
            })
            .catch(() => {});
    };
    const prefetchRef = useRef(prefetch);
    prefetchRef.current = prefetch;

    const loadPair = useCallback(
        async (
            // Filters changed with these on screen: keep whichever still fit
            // and replace only the rest.
            refit?: DbFile[],
        ): Promise<void> => {
            const prefetched = prefetchedRef.current;
            prefetchedRef.current = null;
            const pinId = pinnedRef.current?.id;

            let result: DbFile[] | null;
            if (refit) {
                result = await window.api.refitSet(
                    refit.map((f) => f.id),
                    pool,
                    pinId != null ? [pinId] : [],
                    unsettledRef.current,
                );
            } else {
                if (prefetched && prefetched.key === fetchKey()) {
                    result = prefetched.pair;
                } else {
                    setLoading(true);
                    result = await fetchNext(pairRef.current);
                }
                // In it now, or they aren't among the files any more.
                heldRef.current = heldRef.current.slice(countRef.current - (pinId != null ? 1 : 0));
            }
            show(result);
            setLoading(false);
            prefetch(result);
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [laneKey, rootPath, tagKey, activeFilter],
    );

    // Filters changed (or first load). With a pair already up from the same
    // library, refit it so only sides that no longer fit get swapped.
    // A file edited in place (e.g. rotated in the single file view) shows
    // its new version here too: same record, new content hash.
    const replaceFile = useCallback(
        (file: DbFile) => {
            const swap = (f: DbFile): DbFile => (f.id === file.id ? file : f);
            setPair((p) => p?.map(swap) ?? p);
            heldRef.current = heldRef.current.map(swap);
            if (pinnedRef.current?.id === file.id) pin(file);
            setInspectedFile(swap);
            undoStackRef.current = undoStackRef.current.map((e) => ({
                ...e,
                pair: e.pair.map(swap),
                held: e.held.map(swap),
            }));
            const pre = prefetchedRef.current;
            if (pre) pre.pair = pre.pair.map(swap);
        },
        [pin],
    );
    useEffect(() => {
        return window.api.onMediaUpdated(({ file }) => {
            if (file) replaceFile(file);
        });
    }, [replaceFile]);

    // After the launch catch-up scan the queued pair may include files that
    // turned out to be gone; fetch a fresh one when it's needed.
    useEffect(() => {
        return window.api.onLibraryScanned(() => {
            prefetchedRef.current = null;
        });
    }, []);

    const pairRef = useRef(pair);
    const focusRef = useRef(focus);
    focusRef.current = focus;
    // Another library: its history is gone, so nothing to bring back.
    useEffect(() => {
        lostRef.current.clear();
        heldRef.current = [];
    }, [rootPath]);
    pairRef.current = pair;
    const idsKey = pair?.map((f) => f.id).join(",") ?? "";
    useLayoutEffect(() => {
        const on = activeFiles(pairRef.current ?? []);
        heldRef.current = heldRef.current.filter((h) => !on.some((f) => f.id === h.id));
    }, [idsKey]);
    const loadedRootRef = useRef(rootPath);
    useEffect(() => {
        const current = pairRef.current;
        const sameLibrary = loadedRootRef.current === rootPath;
        loadedRootRef.current = rootPath;
        if (!sameLibrary) {
            unpin();
            pinnedRef.current = null;
        }
        if (current && sameLibrary) loadPair(activeFiles(current));
        else loadPair();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loadPair]);

    // Files deleted or moved from another view (or in Finder). The handlers
    // are subscribed once, so they reach loadPair through a ref.
    const loadPairRef = useRef(loadPair);
    loadPairRef.current = loadPair;
    useEffect(() => {
        const offRemoved = window.api.onMediaRemoved(({ relativePath }) => {
            const gone = (f: DbFile) => f.path === relativePath;
            // Kept for an undo of this delete (see lostRef).
            const onScreen = pairRef.current?.some(gone) ? activeFiles(pairRef.current) : null;
            const goneFile =
                onScreen?.find(gone) ??
                undoStackRef.current.flatMap((e) => e.pair).find(gone);
            if (goneFile) {
                lostRef.current.set(goneFile.id, {
                    n: ++lostCount.current,
                    pair: onScreen,
                    focus: focusRef.current,
                    pinned: pinnedRef.current,
                    held: heldRef.current,
                    undoStack: undoStackRef.current,
                });
            }
            const pre = prefetchedRef.current;
            if (pre && pre.pair.some(gone)) prefetchedRef.current = null;
            // Undoing would bring the deleted file back on screen.
            undoStackRef.current = undoStackRef.current.filter(
                (e) => !e.pair.some(gone),
            );
            heldRef.current = heldRef.current.filter((f) => !gone(f));
            // Its file deleted: the file view fades out (nothing to go back to).
            if (inspectRef.current && gone(inspectRef.current.file)) closeInspect();

            if (pinnedRef.current && gone(pinnedRef.current)) {
                unpin();
                pinnedRef.current = null;
            }
            const current = pairRef.current;
            if (!current?.some(gone)) return;
            // Refit keeps the ones still there (a dropped one comes back) and
            // replaces the rest.
            loadPairRef.current(activeFiles(current));
        });

        const offRenamed = window.api.onMediaRenamed(
            ({ oldRelativePath, relativePath }) => {
                const move = (f: DbFile): DbFile =>
                    f.path === oldRelativePath
                        ? {
                              ...f,
                              path: relativePath,
                              filename:
                                  relativePath.split("/").pop() ?? f.filename,
                          }
                        : f;
                setPair((p) => p?.map(move) ?? p);
                heldRef.current = heldRef.current.map(move);
                setInspectedFile(move);
                const pre = prefetchedRef.current;
                if (pre) pre.pair = pre.pair.map(move);
                undoStackRef.current = undoStackRef.current.map((e) => ({
                    ...e,
                    pair: e.pair.map(move),
                    held: e.held.map(move),
                }));
                if (pinnedRef.current) {
                    const moved = move(pinnedRef.current);
                    if (moved !== pinnedRef.current) pin(moved);
                }
            },
        );

        return () => {
            offRemoved();
            offRenamed();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pin, unpin]);

    // Pinned from elsewhere (Browse, Sweep…): not on screen yet, so a set
    // with it. One that's already showing just stays for the next.
    useEffect(() => {
        if (!pinned) return;
        if (pairRef.current?.some((f) => f.id === pinned.id)) return prefetchRef.current(pairRef.current);
        prefetchedRef.current = null;
        loadPair();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pinned?.id]);

    useEffect(() => {
        pairShownAtRef.current = performance.now();
    }, [pair]);

    /** The files this set is about (not ones taken away with −). */
    const activeFiles = (files: DbFile[]): DbFile[] => files.filter((f) => !removedRef.current.includes(f.id));

    // ── Dropping ────────────────────────────────────────────────────────────
    // The columns take their new places; otherwise (other files) they're
    // just there.
    const [moving, setMoving] = useState(0);
    const moveTimer = useRef<ReturnType<typeof setTimeout>>();
    useEffect(() => () => clearTimeout(moveTimer.current), []);
    const moveMs = (): number => (activeRef.current ? transitionMs.current * (1 - SHOW_SHARE) : 0);
    const startMoving = (): void => {
        lensAlong.current = true;
        const ms = moveMs();
        clearTimeout(moveTimer.current);
        setMoving(ms);
        if (ms > 0) moveTimer.current = setTimeout(() => setMoving(0), ms + 40);
    };
    /** Just come (back): under their neighbours while those open on them. */
    const [under, setUnder] = useState<number[]>([]);
    /** Just dropped: still seen as they go. (Ones dropped before aren't.) */
    const [going, setGoing] = useState<number[]>([]);
    /** When the last drop left two. */
    const pairSince = useRef(0);
    // What moved the focus last, and where the mouse was last over Compare.
    const lastInput = useRef<"keys" | "mouse">("keys");
    const mouseAt = useRef<{ x: number; y: number; sx: number; sy: number } | null>(null);
    useEffect(() => {
        if (!active) return;
        const onMove = (event: Event) => {
            const e = event as MouseEvent;
            const box = cardsRef.current?.getBoundingClientRect();
            if (!box || box.width === 0) return;
            if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) return;
            const last = mouseAt.current;
            mouseAt.current = {
                x: ((e.clientX - box.left) / box.width) * 100,
                y: ((e.clientY - box.top) / box.height) * 100,
                sx: e.screenX,
                sy: e.screenY,
            };
            if (!last || (last.sx === e.screenX && last.sy === e.screenY)) return;
            lastInput.current = "mouse";
            // The lens goes there now, not with the next drawing of the view
            // (with eight videos that's late enough to see); the focus and
            // the sound follow.
            const p = pairRef.current;
            const lens = lensRef.current;
            if (!p || !lens || oldPageRef.current || !(e.target instanceof Node) || !cardsRef.current?.contains(e.target)) return;
            const { places, order } = layoutNow(p);
            const { x, y } = mouseAt.current;
            const i = order.find((k) => {
                const at = places[k];
                return x >= at.left && x < at.left + at.width && y >= at.top && y < at.top + at.height;
            });
            if (i === undefined || i === focusRef.current) return;
            const at = places[i];
            Object.assign(lens.style, {
                transition: "none",
                left: `${at.left}%`,
                top: `${at.top}%`,
                width: `${at.width}%`,
                height: `${at.height}%`,
            });
            lensAlong.current = false;
            focusRef.current = i;
            setFocusAt(i);
        };
        // (Raw: as the mouse reports, not held back to the next frame.)
        window.addEventListener("pointerrawupdate", onMove, true);
        window.addEventListener("mousemove", onMove, true);
        return () => {
            window.removeEventListener("pointerrawupdate", onMove, true);
            window.removeEventListener("mousemove", onMove, true);
        };
    }, [active]);
    const lensRef = useRef<HTMLDivElement>(null);
    /** The lens moves along with the columns (not once the mouse takes it
     *  elsewhere meanwhile). */
    const lensAlong = useRef(false);
    const layoutCache = useRef<{ key: string; layout: Layout } | null>(null);
    const layoutNow = (files: DbFile[]): Layout => {
        const key = `${files.map((f) => f.id).join()}|${outRef.current.join()}|${removedRef.current.join()}`;
        if (layoutCache.current?.key !== key) {
            layoutCache.current = { key, layout: layoutFor(files, outRef.current, removedRef.current) };
        }
        return layoutCache.current.layout;
    };
    /** Where the focus goes when the file it's on leaves: with the mouse, to
     *  what ends up under it; else to the neighbour that closes in. */
    const focusWithout = (files: DbFile[], ids: number[], gone: number[], from: number): number => {
        const before = layoutFor(files, outRef.current, removedRef.current);
        const { places, order } = layoutFor(files, ids, gone);
        const m = mouseAt.current;
        if (lastInput.current === "mouse" && m) {
            const i = order.find((k) => {
                const p = places[k];
                return m.x >= p.left && m.x <= p.left + p.width && m.y >= p.top && m.y <= p.top + p.height;
            });
            if (i !== undefined) return i;
        }
        const row = before.rows.find((x) => x.includes(from)) ?? [];
        const at = row.indexOf(from);
        const near = [...row.slice(at + 1), ...row.slice(0, at).reverse()].find((k) => order.includes(k));
        return near ?? order[0] ?? 0;
    };
    // ── The grid becoming a row (or a grid again) ───────────────────────────
    // The files are put in their new places at once, and their pictures
    // moved from where they were by transforms only (nothing is laid out on
    // the way), while the marked ones fade.
    const [turning, setTurning] = useState(0);
    const turnTimer = useRef<ReturnType<typeof setTimeout>>();
    useEffect(() => () => clearTimeout(turnTimer.current), []);
    const turnFrom = useRef<Map<number, DOMRect> | null>(null);
    const startTurning = (p: DbFile[]): void => {
        const ms = moveMs();
        clearTimeout(turnTimer.current);
        setTurning(ms);
        setMoving(0);
        lensAlong.current = true;
        if (ms <= 0) return;
        turnFrom.current = new Map(
            p.flatMap((f) => {
                const rect = pictureRect(rootOf(f.id));
                return rect ? [[f.id, rect] as const] : [];
            }),
        );
        turnTimer.current = setTimeout(() => setTurning(0), ms + 40);
    };
    useLayoutEffect(() => {
        const from = turnFrom.current;
        turnFrom.current = null;
        if (!from || !pair) return;
        for (const f of pair) {
            const el = rootOf(f.id);
            const was = from.get(f.id);
            const now = pictureRect(el);
            if (!el || !was || !now || out.includes(f.id)) continue;
            const at = flyTo(el.getBoundingClientRect(), now, was);
            el.animate(
                [
                    { transform: flightCss(at), transformOrigin: "0 0" },
                    { transform: "none", transformOrigin: "0 0" },
                ],
                { duration: turning, easing: INSPECT_EASE },
            );
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [out]);
    /** Changes what's dropped, with the motion that goes with it. */
    const setDrops = (p: DbFile[], ids: number[], gone: number[], came: number[], left: number[]): void => {
        const before = layoutNow(p).rows.length;
        const after = layoutFor(p, ids, gone).rows.length;
        if (before !== after) startTurning(p);
        else if (after === 1) startMoving();
        setUnder(after === 1 && before === 1 ? came : []);
        setGoing(left);
        setOut(ids, gone);
        if ((before === 2 && after === 1) || p.length - ids.length === 2) pairSince.current = performance.now();
    };
    const leave = (p: DbFile[], at: number): void => {
        const id = p[at].id;
        const ids = [...outRef.current, id];
        const { order } = layoutFor(p, ids, removedRef.current);
        if (at === focus && !order.includes(at)) setFocusAt(focusWithout(p, ids, removedRef.current, at));
        setDrops(p, ids, removedRef.current, [], [id]);
    };
    /** Tab / ⌘Z: the last one dropped comes back, focused. */
    const bringBack = (): boolean => {
        const p = pairRef.current;
        const id = outRef.current.filter((x) => !removedRef.current.includes(x)).pop();
        if (!p || id === undefined) return false;
        setDrops(p, outRef.current.filter((x) => x !== id), removedRef.current, [id], []);
        setFocusAt(p.findIndex((f) => f.id === id));
        return true;
    };

    // ── The next set ────────────────────────────────────────────────────────
    // Another file in the same place pushes the old one out (enterRef). When
    // the places differ, the new set loads behind the old one, and once it's
    // all there it's a straight cut.
    const pageKey = useRef(0);
    const colKeys = useRef<number[]>([]);
    const nextCol = useRef(0);
    const [oldPage, setOldPage] = useState<OldPage | null>(null);
    const oldPageRef = useRef(oldPage);
    oldPageRef.current = oldPage;
    const pushTimer = useRef<ReturnType<typeof setTimeout>>();
    const arriving = useRef(new Set<number>());
    const endPage = (): void => {
        clearTimeout(pushTimer.current);
        arriving.current.clear();
        oldPageRef.current = null;
        setOldPage(null);
    };
    useEffect(() => () => clearTimeout(pushTimer.current), []);
    const onCardReady = (id: number): void => {
        if (oldPageRef.current && arriving.current.delete(id) && arriving.current.size === 0) endPage();
    };
    /** A pick leads to the next set (not an undo, a filter…). */
    const afterPick = useRef(false);
    /** A cut to the next set: the lens is just there, too. */
    const lensCut = useRef(-Infinity);
    const shownCount = useRef(2);
    const show = (files: DbFile[] | null): void => {
        const p = pairRef.current;
        const picked = afterPick.current;
        afterPick.current = false;
        endPage();
        clearTimeout(moveTimer.current);
        setMoving(0);
        setTurning(0);
        setUnder([]);
        setGoing([]);
        shownCount.current = files?.length ?? 2;
        if (p && files && picked && (outRef.current.length > 0 || files.length !== p.length)) {
            enterRef.current = null;
            const o: OldPage = {
                key: pageKey.current,
                files: p,
                cols: colKeys.current,
                out: outRef.current,
                removed: removedRef.current,
                scale: scaleRef.current!.frozen(),
            };
            lensCut.current = performance.now();
            pageKey.current++;
            colKeys.current = [];
            oldPageRef.current = o;
            setOldPage(o);
            // It waits for its pictures (a file that's in both is there).
            arriving.current = new Set(files.filter((f) => !p.some((x) => x.id === f.id)).map((f) => f.id));
            pushTimer.current = setTimeout(endPage, arriving.current.size > 0 ? 1200 : 32);
        }
        setOut([], []);
        setPair(files);
    };
    const showRef = useRef(show);
    showRef.current = show;

    const changeCount = async (n: number): Promise<void> => {
        countRef.current = n;
        setCompareCount(n);
        const p = pairRef.current;
        // (During a pick: from the next ones on.)
        if (comparing || oldPageRef.current || !p) return;
        const now = activeFiles(p);
        const gone = outRef.current.filter((id) => !removedRef.current.includes(id));
        const byId = (id: number): DbFile[] => p.filter((f) => f.id === id);
        if (n < now.length) {
            let ids = outRef.current;
            const away: number[] = [];
            while (now.length - away.length > n) {
                // Ones already dropped, only not counted any more; else the
                // middle one, or the ends of two rows.
                let id = gone.filter((x) => !away.includes(x)).pop();
                if (id === undefined) {
                    const { rows, order } = layoutFor(p, ids, [...removedRef.current, ...away]);
                    const row =
                        rows.length < 2
                            ? order
                            : rows
                                  .map((x) => x.filter((i) => order.includes(i)))
                                  .sort((x, y) => y.length - x.length)[0];
                    const free = row.filter((i) => p[i].id !== pinnedRef.current?.id);
                    const i = rows.length < 2 ? (free.includes(row[row.length >> 1]) ? row[row.length >> 1] : free[free.length - 1]) : free[free.length - 1];
                    id = p[i].id;
                    ids = [...ids, id];
                    if (i === focus) setFocusAt(focusWithout(p, ids, [...removedRef.current, ...away, id], i));
                }
                away.push(id);
            }
            heldRef.current = [...away.flatMap(byId), ...heldRef.current];
            setDrops(p, ids, [...removedRef.current, ...away], [], away);
            prefetch(p);
        } else if (removedRef.current.length > 0 && n > now.length) {
            // As many as that takes, the last ones taken away first.
            const back = removedRef.current.slice(-(n - now.length));
            heldRef.current = heldRef.current.filter((f) => !back.includes(f.id));
            setDrops(
                p,
                outRef.current.filter((id) => !back.includes(id)),
                removedRef.current.filter((id) => !back.includes(id)),
                back,
                [],
            );
            prefetch(p);
        } else if (n > now.length && outRef.current.length === 0) {
            setComparing(true);
            try {
                // New ones in the middle of one row, at the ends of two.
                const slots: (DbFile | null)[] = p.slice();
                while (slots.length < n) {
                    const add = n - slots.length;
                    if (n <= ONE_ROW) slots.splice(slots.length >> 1, 0, null);
                    else if (add > 1) slots.splice(p.length >> 1, 0, null);
                    else slots.push(null);
                }
                const keep = heldRef.current.slice();
                const ids = slots.map((f) => f?.id ?? keep.shift()?.id ?? null);
                const pinId = pinnedRef.current?.id;
                const fixed = [...p].sort((a, b) => Number(b.id === pinId) - Number(a.id === pinId)).map((f) => f.id);
                const next = await window.api.refitSet(ids, poolRef.current, fixed, unsettledRef.current);
                if (!next || next.length <= p.length || !sameFiles(pairRef.current, p)) return;
                const was = p[focus].id;
                heldRef.current = heldRef.current.filter((f) => !next.some((x) => x.id === f.id));
                // There already, under the others, which then open on them.
                colKeys.current = next.map((f) => {
                    const i = p.findIndex((x) => x.id === f.id);
                    return i >= 0 ? colKeys.current[i] : nextCol.current++;
                });
                setFocusAt(next.findIndex((f) => f.id === was));
                shownCount.current = next.length;
                if (n <= ONE_ROW) startMoving();
                setUnder(next.filter((f) => !p.some((x) => x.id === f.id)).map((f) => f.id));
                setPair(next);
                prefetchRef.current(next);
            } finally {
                setComparing(false);
            }
        }
    };
    const changeCountRef = useRef(changeCount);
    changeCountRef.current = changeCount;
    const stepCount = (by: 1 | -1): void => {
        const i = SIZES.indexOf(compareCount) + by;
        if (SIZES[i]) void changeCountRef.current(SIZES[i]);
    };

    /** After `picked` was decided (a re-pick or a redo): shows the next
     *  remembered pair, if it still fits. False: load a new pair as usual. */
    const playReplay = async (picked: DbFile[]): Promise<boolean> => {
        if (replayRef.current.length === 0) return false;
        // Only a pair that was undone leads into the remembered ones.
        if (!undonePairs.current.delete(pairKey(picked))) {
            dropReplay();
            return false;
        }
        while (replayRef.current.length > 0) {
            const e = replayRef.current.shift()!;
            if (e.scope !== scopeRef.current) {
                dropReplay();
                return false;
            }
            // Fresh copies (scores changed); skip a pair with a file gone.
            const rows = await window.api.getFilesByIds(e.pair.map((f) => f.id));
            const byId = new Map(rows.map((f) => [f.id, f]));
            const files = e.pair.map((f) => byId.get(f.id));
            if (!allActive(files)) continue;
            showRef.current(files);
            setLoading(false);
            if (replayRef.current.length === 0) undonePairs.current.clear();
            return true;
        }
        dropReplay();
        return false;
    };

    // ── Showing a pick ──────────────────────────────────────────────────────
    // In a pair, the loser blurs (a video stops) while the ticks glide; the
    // winner stays as it is, until the next pair pushes both out. Any key cuts it short (see below).
    const undoneRef = useRef(false);
    // The scale's files: those in order (one row; none while there are two).
    const lay = pair ? layoutFor(pair, out, removed) : null;
    const scaleKey =
        pair && lay?.rows.length === 1
            ? lay.rows[0].map((i) => pair[i].id).filter((id) => !removed.includes(id)).join(",")
            : "";
    const scaleFiles = useMemo(
        () => {
            const ids = scaleKey ? scaleKey.split(",").map(Number) : [];
            return pair ? ids.flatMap((id) => pair.filter((f) => f.id === id)) : null;
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [scaleKey],
    );
    const scale = useRankScale(
        scaleFiles,
        compareInfo && showLibraryRank,
        compareTransition * SHOW_SHARE,
        compareTransition * (1 - SHOW_SHARE),
        undoneRef,
        dropped,
        pair ? pair.map((f) => f.id).filter((id) => !removed.includes(id)) : [],
    );
    const scaleRef = useRef<ScaleState | null>(null);
    scaleRef.current = scale;
    const [losing, setLosing] = useState(false);
    const cutRef = useRef<(() => void) | null>(null);
    /** 1 / 2 / 3 pressed meanwhile: the focus for the next set. */
    const focusNext = useRef<string | null>(null);
    /** The look is on the loser's own player, not its spot: the player stays
     *  up over the spot until the next file is there, and would flash back
     *  to normal. It's put right only if its file is still in the pair. */
    const faded = useRef<{ fileId: number; anim: Animation; stopped: HTMLVideoElement | null }[]>([]);
    useLayoutEffect(() => {
        faded.current = faded.current.filter(({ fileId, anim, stopped }) => {
            if (!pair?.some((f) => f.id === fileId)) return true;
            anim.cancel();
            stopped?.play().catch(() => {});
            return false;
        });
        while (faded.current.length > 6) faded.current.shift();
    }, [pair]);
    // The next pair's new files slide in from the bottom. Only the pair a
    // pick leads to; read as it's drawn, then done with.
    const enterRef = useRef<{ ms: number; before: number[] } | null>(null);
    const enterOf = (f: DbFile): { from: "top" | "bottom"; ms: number } | null => {
        const e = enterRef.current;
        if (!e || e.before.includes(f.id)) return null;
        return { from: "bottom", ms: e.ms };
    };
    useEffect(() => {
        enterRef.current = null;
    }, [pair]);
    const enterNext = (): void => {
        const ms = activeRef.current ? transitionMs.current * (1 - SHOW_SHARE) : 0;
        enterRef.current =
            ms > 0 && pairRef.current ? { ms, before: activeFiles(pairRef.current).map((f) => f.id) } : null;
    };
    const activeRef = useRef(active);
    activeRef.current = active;
    const showPick = (loser: DbFile): Promise<void> => {
        const ms = transitionMs.current * SHOW_SHARE;
        if (ms <= 0 || !activeRef.current) return Promise.resolve();
        focusNext.current = null;
        setLosing(true);
        let endStop: (() => void) | null = null;
        const el = rootOf(loser.id);
        if (el) {
            // Clipped to the picture: the blur would spill over its edges.
            const box = el.getBoundingClientRect();
            const pic = pictureRect(el) ?? box;
            const px = (n: number): string => `${Math.max(0, n)}px`;
            const clipPath = `inset(${px(pic.top - box.top)} ${px(box.right - pic.right)} ${px(box.bottom - pic.bottom)} ${px(pic.left - box.left)})`;
            const video = shownVideo(el);
            const stopped = video && !video.paused ? video : null;
            endStop = stopped ? tapeStop(stopped, ms) : null;
            const anim = el.animate(
                [
                    { filter: "blur(0px)", clipPath },
                    { filter: `blur(${LOSE_BLUR}px)`, clipPath },
                ],
                { duration: ms, easing: "ease-out", fill: "forwards" },
            );
            faded.current.push({ fileId: loser.id, anim, stopped });
        }
        return new Promise((resolve) => {
            const done = (): void => {
                clearTimeout(timer);
                cutRef.current = null;
                endStop?.();
                scale.settle();
                for (const x of faded.current) if (x.fileId === loser.id) x.anim.finish();
                resolve();
            };
            const timer = setTimeout(done, ms);
            cutRef.current = done;
        });
    };
    useEffect(() => {
        if (!active) cutRef.current?.();
    }, [active]);
    // Meanwhile: any key goes straight to the next pair. 1 / 2 / 3 also focus
    // one there; the keys that would act on the pair going away only skip.
    useEffect(() => {
        if (!losing) return;
        const onKey = (e: KeyboardEvent) => {
            if (!cutRef.current || isTyping()) return;
            if (["Meta", "Control", "Alt", "Shift"].includes(e.key) || e.repeat) return;
            cutRef.current();
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.code.startsWith("Digit") && digitPlace(e.code, 3) >= 0) focusNext.current = e.code;
            else if (!["Space", "ArrowDown", "Tab", "KeyA", "KeyD", "KeyW", "KeyS", "KeyG", "KeyK", "KeyR"].includes(e.code)) return;
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [losing]);
    /** The pick under way (an undo waits for it). */
    const pickDone = useRef<Promise<unknown>>(Promise.resolve());

    const doPick = useCallback(
        async (winner: DbFile) => {
            const p = pairRef.current;
            if (comparing || !p) return;
            const left = p.filter((f) => !outRef.current.includes(f.id));
            const loser = left.find((f) => f.id !== winner.id);
            if (left.length !== 2 || !loser) return;
            const files = activeFiles(p);
            // Best first: the winner, the other, then the last dropped first.
            const order = [
                winner.id,
                loser.id,
                ...outRef.current.filter((id) => !removedRef.current.includes(id)).reverse(),
            ];
            const onLeft = left[0].id === winner.id;
            setComparing(true);
            scale.picking = transitionMs.current > 0;
            const undo: UndoEntry = {
                pair: files,
                focus: files.findIndex((f) => f.id === winner.id),
                held: heldRef.current,
            };
            try {
                scale.saving = true;
                const res = await window.api.recordPick(order);
                if (res) {
                    undoStackRef.current = [...undoStackRef.current, undo].slice(-UNDO_LIMIT);
                    await showPick(loser);
                    enterNext();
                    afterPick.current = true;
                }
                if (!(res && (await playReplay(files)))) await loadPair();
                // The focus stays on its side.
                const n = shownCount.current;
                const asked = focusNext.current ? digitPlace(focusNext.current, n) : -1;
                setFocusAt(asked >= 0 ? asked : onLeft ? 0 : n - 1);
            } finally {
                scale.saving = false;
                enterRef.current = null;
                afterPick.current = false;
                focusNext.current = null;
                setLosing(false);
                setComparing(false);
            }
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [comparing, loadPair],
    );
    /** Space or a click on a file: drops it, or, of two, picks it. */
    const act = (file: DbFile | undefined): void => {
        // A click on a picture meanwhile skips, like a key.
        if (cutRef.current) return cutRef.current();
        const p = pairRef.current;
        if (!p || !file || comparing || oldPageRef.current) return;
        const at = p.findIndex((f) => f.id === file.id);
        const { rows, order } = layoutNow(p);
        if (!order.includes(at)) return;
        // In the grid: marks it to go, or takes the mark off.
        if (rows.length === 2 && outRef.current.includes(file.id)) {
            return setDrops(p, outRef.current.filter((id) => id !== file.id), removedRef.current, [], []);
        }
        if (performance.now() - pairSince.current < PAIR_GUARD_MS) return;
        if (order.length > 2) return leave(p, at);
        pickDone.current = doPick(file).catch((err) => console.error("Pick failed:", err));
    };
    const actRef = useRef(act);
    actRef.current = act;
    // ⌘Z with one dropped brings it back (nothing is saved yet).
    const canBringBack = active && !inspecting && dropped.length > 0 && !comparing;
    const bringBackRef = useRef(bringBack);
    bringBackRef.current = bringBack;
    useEffect(() => {
        if (!canBringBack) return;
        return setUndoOverride((action) => {
            if (isEditable(document.activeElement)) return "pass";
            if (action === "redo") return "empty";
            lastInput.current = "keys";
            return bringBackRef.current() ? "done" : "empty";
        });
    }, [canBringBack]);

    // A pick undone from the app-wide history (⌘Z, here or in any view):
    // the scores are already back; that matchup returns to the screen as
    // it was. Redoing it moves on to a new pair. Any other undo or redo
    // may have changed scores, so the pair on screen is refetched.
    const loadPairForHistoryRef = useRef(loadPair);
    loadPairForHistoryRef.current = loadPair;
    const playReplayRef = useRef(playReplay);
    playReplayRef.current = playReplay;
    useEffect(() => {
        return window.api.onHistoryApplied(async (applied) => {
            const meta = applied.meta;
            // A pick still being shown: to its end first.
            cutRef.current?.();
            await pickDone.current;
            enterRef.current = null;
            // A delete undone: what it took away comes back (the earliest
            // of a batch's: the state before any of it).
            if (meta?.kind === "delete") {
                const found = meta.fileIds.flatMap((id) => {
                    const l = lostRef.current.get(id);
                    return l ? [l] : [];
                });
                meta.fileIds.forEach((id) => lostRef.current.delete(id));
                if (applied.error || applied.direction !== "undo" || found.length === 0) return;
                const lost = found.reduce((x, y) => (y.n < x.n ? y : x));
                undoStackRef.current = lost.undoStack;
                const withPair = found.filter((l) => l.pair).sort((x, y) => x.n - y.n)[0];
                if (!withPair?.pair) return;
                const rows = await window.api.getFilesByIds(withPair.pair.map((f) => f.id));
                const byId = new Map(rows.map((f) => [f.id, f]));
                const restored = withPair.pair.map((f) => byId.get(f.id));
                if (!allActive(restored)) return;
                prefetchedRef.current = null;
                // The pair that replaced it goes to the front of the replay,
                // as after undoing a pick.
                const now = pairRef.current;
                if (now && pairKey(activeFiles(now)) !== pairKey(restored)) {
                    replayRef.current = [
                        {
                            pair: activeFiles(now),
                            scope: scopeRef.current,
                        },
                        ...replayRef.current,
                    ].slice(0, REPLAY_LIMIT);
                }
                const p = withPair.pinned && byId.get(withPair.pinned.id);
                if (p) pin(p);
                heldRef.current = withPair.held;
                setFocusAt(withPair.focus);
                showRef.current(restored);
                return;
            }
            const ids = meta?.kind === "compare" ? meta.order : null;
            const samePair = (p: DbFile[] | null | undefined) =>
                !!p && !!ids && p.length === ids.length && ids.every((id) => p.some((f) => f.id === id));

            if (ids && !applied.error && applied.direction === "undo") {
                const stack = undoStackRef.current;
                let i = stack.length - 1;
                while (i >= 0 && !samePair(stack[i].pair)) i--;
                const entry = i >= 0 ? stack[i] : null;
                if (entry) undoStackRef.current = stack.slice(0, i);
                const order = entry ? entry.pair.map((f) => f.id) : ids;
                const rows = await window.api.getFilesByIds(order);
                const byId = new Map(rows.map((f) => [f.id, f]));
                const restored = order.map((id) => byId.get(id));
                if (!restored.every((f): f is DbFile => !!f)) return;
                prefetchedRef.current = null;
                // The pair on screen goes to the front of the replay, as it
                // was shown.
                const onScreen = pairRef.current && activeFiles(pairRef.current);
                if (onScreen && pairKey(onScreen) !== pairKey(restored)) {
                    replayRef.current = [
                        {
                            pair: onScreen,
                            scope: scopeRef.current,
                        },
                        ...replayRef.current,
                    ].slice(0, REPLAY_LIMIT);
                }
                undonePairs.current.add(pairKey(restored));
                if (entry) {
                    heldRef.current = entry.held;
                    setFocusAt(entry.focus);
                }
                undoneRef.current = true;
                showRef.current(restored);
                return;
            }

            const current = pairRef.current;
            if (ids && !applied.error && applied.direction === "redo" && current && samePair(activeFiles(current))) {
                // A redone pick moves on like picking it again: the
                // remembered next pair if there is one.
                const files = activeFiles(current);
                undoStackRef.current = [
                    ...undoStackRef.current,
                    { pair: files, focus: files.findIndex((f) => f.id === ids[0]), held: heldRef.current },
                ].slice(-UNDO_LIMIT);
                if (await playReplayRef.current(files)) return;
                loadPairForHistoryRef.current();
                return;
            }
            if (!current) return;
            const rows = await window.api.getFilesByIds(current.map((f) => f.id));
            const byId = new Map(rows.map((f) => [f.id, f]));
            setPair((p) =>
                p && sameFiles(p, current) ? p.map((f) => byId.get(f.id) ?? f) : p,
            );
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Space / ↓: acts on the focused one.
    const submit = (): void => {
        if (performance.now() - pairShownAtRef.current < PICK_LOCKOUT_MS) return;
        act(pairRef.current?.[focus]);
    };
    const focusKey = (i: number): void => {
        lastInput.current = "keys";
        setFocusAt(i);
    };
    const order = lay?.order ?? [];
    const cameFrom = useRef<{ from: number; to: number } | null>(null);
    const otherRow = (y: 0 | 1): number | null => {
        if (!lay || lay.rows.length < 2 || lay.rows[y].includes(focus)) return null;
        const there = lay.rows[y].filter((i) => lay.places[i].live);
        const back = cameFrom.current;
        const middle = (i: number): number => lay.places[i].left + lay.places[i].width / 2;
        const to =
            back?.to === focus && there.includes(back.from)
                ? back.from
                : [...there].sort((a, b) => Math.abs(middle(a) - middle(focus)) - Math.abs(middle(b) - middle(focus)))[0];
        if (to === undefined) return null;
        cameFrom.current = { from: focus, to };
        return to;
    };
    const keys = { submit, focusKey, focus, order, stepCount, otherRow };
    const keysRef = useRef(keys);
    keysRef.current = keys;

    // Off while a file view is up, back on the moment it starts going back
    // (not at its landing): Compare responds straight away.
    const keysEnabled = active && !inspecting;

    // No tag pointer in Compare (it's for scoring; tagging is Sweep's, Pass's
    // and the file view's). Its keys here: Space drops or picks, Tab brings
    // back the last one dropped.

    useEffect(() => {
        if (!keysEnabled) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            // Leave keys alone only while typing. A focused checkbox (the
            // sidebar's collection boxes) or button shouldn't swallow hotkeys.
            if (isTyping()) return;

            // Physical keys, so the left-hand layout holds on any keyboard
            // layout. The scheme is in lib/keys.ts.
            const keys = keysRef.current;
            switch (e.code) {
                case "Digit1":
                case "Digit2":
                case "Digit3": {
                    // 1 / 2 / 3: focuses the left / middle / right one.
                    e.preventDefault();
                    const i = keys.order[digitPlace(e.code, keys.order.length)];
                    if (!e.repeat && i !== undefined) keys.focusKey(i);
                    break;
                }
                case "KeyA":
                case "KeyD": {
                    // A / D: the next one left / right, row after row (round and
                    // round, from three up).
                    e.preventDefault();
                    if (!pair) return;
                    const n = keys.order.length;
                    const at = keys.order.indexOf(keys.focus) + (e.code === "KeyD" ? 1 : -1);
                    const i = n > 2 ? keys.order[(at + n) % n] : keys.order[at];
                    if (i !== undefined) keys.focusKey(i);
                    break;
                }
                case "KeyW":
                case "KeyS": {
                    // W / S: the other row, the nearest one (or the one it
                    // came from).
                    e.preventDefault();
                    const to = keys.otherRow(e.code === "KeyW" ? 0 : 1);
                    if (!e.repeat && to !== null) keys.focusKey(to);
                    break;
                }
                case "Tab":
                    // Tab: the last one dropped comes back.
                    e.preventDefault();
                    if (e.repeat || e.shiftKey || comparing || cutRef.current) return;
                    lastInput.current = "keys";
                    bringBackRef.current();
                    break;
                case "Equal":
                case "NumpadAdd":
                    e.preventDefault();
                    if (!e.repeat) keys.stepCount(1);
                    break;
                case "Minus":
                case "NumpadSubtract":
                    e.preventDefault();
                    if (!e.repeat) keys.stepCount(-1);
                    break;
                // Space: the action key (same as ↓).
                case "Space":
                case "ArrowDown":
                    e.preventDefault();
                    if (e.repeat) return;
                    keys.submit();
                    break;
                case "KeyH":
                    // The scale, collections and labels on / off.
                    e.preventDefault();
                    if (!e.repeat) toggleCompareInfo();
                    break;
                case "KeyX":
                    e.preventDefault();
                    if (e.repeat) return;
                    toggleCompareBothAudio();
                    flashStatus(
                        compareBothAudio
                            ? "Audio: focused file only"
                            : "Audio: every file",
                        2000,
                    );
                    break;
                case "KeyR":
                    // Rotate the focused side left.
                    e.preventDefault();
                    if (e.repeat) return;
                    if (pair) rotates.get(pair[keys.focus].id)?.();
                    break;
                case "KeyK": {
                    // Pins the focused file, or lets it go.
                    e.preventDefault();
                    if (e.repeat || !pair) return;
                    const file = pair[keys.focus];
                    if (pinnedRef.current?.id === file.id) unpin();
                    else pin(file);
                    break;
                }
                case "KeyG":
                    // G: the focused side in the file view, as in Sweep and Pass.
                    e.preventDefault();
                    if (e.repeat || !pair) return;
                    openInspect(pair[keys.focus]);
                    break;
            }
        };
        window.addEventListener("keydown", onKey);
        const releaseSpaceAndTab = claimSpaceAndTab();
        return () => {
            window.removeEventListener("keydown", onKey);
            releaseSpaceAndTab();
        };
    }, [
        keysEnabled,
        comparing,
        pair,
        pin,
        unpin,
        openInspect,
        compareBothAudio,
        toggleCompareBothAudio,
        toggleCompareInfo,
        setStatus,
        resetStatus,
    ]);

    // Only blank the screen on the very first load. Swapping in a new pair
    // keeps the cards mounted, so a video that stays on screen (pinned)
    // isn't torn down and reloaded.
    if (loading && !pair) {
        return (
            <div className="flex flex-1 items-center justify-center text-neutral-600 text-sm">
                Loading…
            </div>
        );
    }

    if (!pair) {
        if (folderPrefixes?.length === 0) {
            return (
                <div className="flex flex-1 items-center justify-center text-neutral-600 text-sm">
                    No collections selected in the sidebar.
                </div>
            );
        }
        if (folderPrefixes) {
            return (
                <div className="flex flex-1 items-center justify-center text-neutral-600 text-sm">
                    Not enough files to compare in the collections selected in
                    the sidebar.
                </div>
            );
        }
        return (
            <div className="flex flex-1 items-center justify-center text-neutral-600 text-sm">
                Not enough files to compare. Add more media to your library.
            </div>
        );
    }

    if (colKeys.current.length !== pair.length) {
        // (Columns come and go in the middle.)
        const keys = colKeys.current.slice();
        while (keys.length > pair.length) keys.splice(keys.length >> 1, 1);
        while (keys.length < pair.length) keys.splice(keys.length >> 1 || keys.length, 0, nextCol.current++);
        colKeys.current = keys;
    }
    // A file view is up: the cards' top pieces are lifted above the player
    // flying past, fading out as Compare dims and back in on the way home.
    const liftFade = inspect
        ? { opacity: inspect.shown && !inspect.closing ? 0 : 1, ms: inspect.closing ? INSPECT_OUT_MS : INSPECT_MS }
        : null;

    const layout = lay ?? layoutFor(pair, out, removed);
    const grid = layout.rows.length === 2;
    const dropping = layout.order.length > 2;
    const onMarked = grid && !!pair[focus] && out.includes(pair[focus].id);
    const places = layout.places;
    const ease = (what: string, ms: number): string | undefined =>
        ms > 0 ? what.split(" ").map((w) => `${w} ${ms}ms ${INSPECT_EASE}`).join(", ") : undefined;
    const page = (
        key: number,
        files: DbFile[],
        cols: number[],
        outIds: number[],
        gone: number[],
        state: ScaleState,
        leaving: boolean,
        ms: number,
    ): JSX.Element => {
        const { places: at, rows } = leaving ? layoutFor(files, outIds, gone) : layout;
        const full = rows.filter((row) => row.some((i) => at[i].live));
        const twoRows = full.length > 1;
        // A line before each file (but its row's first): where the next one
        // still there begins.
        const lines = files.map((_, i) => {
            const row = rows.find((x) => x.includes(i)) ?? [];
            const k = row.indexOf(i);
            const next = row.slice(Math.max(0, k)).find((j) => at[j].live);
            const x = k < 0 ? at[i].left : next !== undefined ? at[next].left : 100;
            const y = next !== undefined ? at[next] : at[i];
            const before = k > 0 ? row[k - 1] : null;
            return { x, top: y.top, height: y.height, on: k > 0 && x > 0 && x < 100, before, row, k };
        });
        const onScreen = (f: DbFile): boolean => !oldPage || leaving || !oldPage.files.some((x) => x.id === f.id);
        const sideOf = (i: number): "a" | "m" | "b" => {
            const row = (rows.find((x) => x.includes(i)) ?? []).filter((j) => at[j].live);
            return i === row[0] ? "a" : i === row[row.length - 1] ? "b" : "m";
        };
        return (
            <div
                key={`page-${key}`}
                // The old set stays on top until the new one is all there.
                className={`absolute inset-0 bg-black ${leaving ? "z-[1]" : "z-0"}`}
            >
                {files.map((f, i) => {
                    const isOut = outIds.includes(f.id);
                    const on = !leaving && !isOut && !oldPage;
                    const marked = isOut && at[i].live;
                    const seen = !isOut || marked || (!leaving && going.includes(f.id) && (moving > 0 || turning > 0));
                    return (
                        <div
                            key={`col-${cols[i]}`}
                            className={`absolute flex ${!leaving && turning > 0 ? "" : "bg-black"}`}
                            style={{
                                left: `${at[i].left}%`,
                                width: `${at[i].width}%`,
                                top: `${at[i].top}%`,
                                height: `${at[i].height}%`,
                                visibility: seen ? undefined : "hidden",
                                // Marked: dimmed and paler; fading as the grid goes.
                                opacity: marked ? 0.35 : isOut && ((!leaving && turning > 0) || !seen) ? 0 : 1,
                                filter: marked ? "saturate(0.5)" : undefined,
                                zIndex: (isOut && !marked) || (!leaving && under.includes(f.id)) ? 0 : 1,
                                transition:
                                    ms > 0
                                        ? ease("left width top height", ms)
                                        : compareTransition > 0 && !leaving
                                          ? ease("opacity filter", MARK_MS)
                                          : undefined,
                            }}
                        >
                            <CompareCard
                                file={f}
                                side={sideOf(i)}
                                rootPath={rootPath!}
                                // Dropped: it stops until it's brought back.
                                disabled={!active || isOut}
                                focused={on && i === focus}
                                audible={on && (compareBothAudio || i === focus) && audibleDuringInspect(f.id)}
                                shown={onScreen(f)}
                                arriveMs={inspect ? INSPECT_OUT_MS : 0}
                                clip={leaving || turning === 0}
                                liftFade={liftFade}
                                info={compareInfo}
                                enter={leaving ? null : enterOf(f)}
                                rotates={rotates}
                                onReady={leaving ? undefined : () => onCardReady(f.id)}
                                onFocus={() => {
                                    lensAlong.current = false;
                                    setFocusAt(i);
                                }}
                                onPick={leaving ? undefined : () => actRef.current(f)}
                                pinned={pinned?.id === f.id}
                                onUnpin={unpin}
                            />
                            {marked && !leaving && (
                                // (Its player is off: this takes the click.)
                                <div className="absolute inset-0 z-10" onClick={() => actRef.current(f)} />
                            )}
                        </div>
                    );
                })}
                {lines.map((l, i) => (
                    <div
                        key={`line-${cols[i]}`}
                        className="pointer-events-none absolute z-10 w-px bg-neutral-800"
                        style={{
                            left: `${l.x}%`,
                            top: `${l.top}%`,
                            height: `${l.height}%`,
                            opacity: l.on ? 1 : 0,
                            transition: ease("left top height opacity", ms),
                        }}
                    />
                ))}
                {files.length > ONE_ROW && (
                    <div
                        className="pointer-events-none absolute inset-x-0 top-1/2 z-10 h-px bg-neutral-800"
                        style={{ opacity: twoRows ? 1 : 0, transition: ease("opacity", ms) }}
                    />
                )}
                {/* The scale, on each line (the same one; above the player
                    flying past while a file view is up). */}
                {compareInfo && showLibraryRank && (
                    <Liftable over={cardsRef} fade={leaving ? null : liftFade}>
                        {lines.map((l, i) => (
                            <RankScale
                                key={`scale-${cols[i]}`}
                                state={state}
                                left={l.before !== null && at[l.before].live ? files[l.before].id : null}
                                right={at[i].live ? files[i].id : null}
                                line={l.k <= 1 || lines[l.row[l.k - 1]].x !== l.x}
                                style={{
                                    left: `${l.x}%`,
                                    opacity: l.on && rows.length === 1 ? 1 : 0,
                                    transition: ease("left opacity", ms),
                                }}
                            />
                        ))}
                    </Liftable>
                )}
            </div>
        );
    };

    return (
        <div className="relative flex flex-1 flex-col overflow-hidden">
        <div
            className="relative flex flex-1 flex-col overflow-hidden"
            style={{
                // Dims once the file view is up.
                opacity: inspect?.shown && !inspect.closing ? 0.06 : 1,
                transition: `opacity ${inspect?.closing ? INSPECT_OUT_MS : INSPECT_MS}ms ease-out`,
            }}
        >
            <div ref={cardsRef} className="relative flex flex-1 min-h-0 overflow-hidden bg-black">
                {[
                    ...(oldPage
                        ? [page(oldPage.key, oldPage.files, oldPage.cols, oldPage.out, oldPage.removed, oldPage.scale, true, 0)]
                        : []),
                    page(pageKey.current, pair, colKeys.current, out, removed, scale, false, moving),
                ]}
                {/* The lens: the focused file. Red: Space drops (marks) it;
                    grey: takes the mark off; white: picks it. */}
                <Liftable over={cardsRef} fade={liftFade}>
                    <div
                        ref={lensRef}
                        className={`pointer-events-none absolute z-20 border-2 ${onMarked ? "border-neutral-500" : dropping ? "border-rose-500" : "border-white/90"}`}
                        style={{
                            visibility: oldPage ? "hidden" : undefined,
                            left: `${places[focus]?.left ?? 0}%`,
                            width: `${places[focus]?.width ?? 0}%`,
                            top: `${places[focus]?.top ?? 0}%`,
                            height: `${places[focus]?.height ?? 100}%`,
                            transition: ease(
                                "left width top height border-color",
                                // Glides with the keys; with the mouse it's there at
                                // once (the pointer already is).
                                compareTransition === 0 || oldPage || performance.now() - lensCut.current < 250
                                    ? 0
                                    : lastInput.current === "keys"
                                      ? Math.max(moving, turning, LENS_MS)
                                      : lensAlong.current
                                        ? Math.max(moving, turning)
                                        : 0,
                            ),
                        }}
                    />
                </Liftable>
            </div>
            {/* The strip: what Compare shows, and the keys (as in Pass). */}
            <div className="flex h-[30px] shrink-0 items-center gap-3 border-t border-neutral-800 bg-neutral-950 px-3 text-[11px] text-neutral-500">
                <button
                    aria-pressed={compareUnsettled}
                    title="An unsettled file every time, against settled ones (from another collection, if it can)"
                    // Never takes the focus (Space picks).
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={toggleCompareUnsettled}
                    className={`shrink-0 cursor-pointer rounded px-2 py-0.5 transition-colors ${
                        compareUnsettled
                            ? "bg-neutral-200 font-medium text-neutral-900 hover:bg-white"
                            : "text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
                    }`}
                >
                    Unsettled files
                </button>
                <div className="flex shrink-0 items-center" title="How many files at once (− / +)">
                    <button
                        disabled={compareCount === SIZES[0]}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => stepCount(-1)}
                        className="rounded px-1.5 py-0.5 text-neutral-400 enabled:cursor-pointer enabled:hover:bg-neutral-800 enabled:hover:text-neutral-100 disabled:text-neutral-700"
                    >
                        −
                    </button>
                    <span className="px-0.5 tabular-nums">{compareCount} files</span>
                    <button
                        disabled={compareCount === SIZES[SIZES.length - 1]}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => stepCount(1)}
                        className="rounded px-1.5 py-0.5 text-neutral-400 enabled:cursor-pointer enabled:hover:bg-neutral-800 enabled:hover:text-neutral-100 disabled:text-neutral-700"
                    >
                        +
                    </button>
                </div>
                <span className="ml-auto truncate">
                    {layout.rows.length > 1 ? "W A S D" : "A / D"} move · Space {onMarked ? "unmark" : grid ? "mark to drop" : dropping ? "drop" : "pick"}
                    {dropped.length > 0 && " · Tab bring back"} · K pin · G file view · R rotate · X audio · H hide info · F full screen
                </span>
            </div>
        </div>
            {inspect && (
                // Over Compare (dimmed underneath).
                <div className="absolute inset-0 z-20 flex flex-col">
                    <SingleFileView
                        onClose={closeInspect}
                        file={inspect.file}
                        active={active}
                        setView={setView}
                        inspect={{
                            closing: inspect.closing,
                            onClosed: onInspectClosed,
                            onShown: onInspectShown,
                        }}
                    />
                </div>
            )}
        </div>
    );
}

function CompareCard({
    file,
    side,
    rootPath,
    disabled,
    focused,
    audible,
    shown,
    arriveMs,
    rotates,
    clip,
    onReady,
    onFocus,
    onPick,
    pinned,
    onUnpin,
    liftFade,
    enter,
    info,
}: {
    /** While a file view is up: the top pieces sit above the flying player
     *  (the lift box), at this opacity. */
    liftFade: { opacity: number; ms: number } | null;
    /** How its file comes in, if it's new (see enterRef). */
    enter: { from: "top" | "bottom"; ms: number } | null;
    /** Its labels show (H). */
    info: boolean;
    file: DbFile;
    /** Its outer corner: left, right, or none. */
    side: "a" | "m" | "b";
    rootPath: string;
    disabled: boolean;
    focused: boolean;
    audible: boolean;
    /** Its player may come here (not yet: the set on its way out has it). */
    shown: boolean;
    /** Its player, coming from another place, flies here over this long. */
    arriveMs: number;
    /** Filled with this file's rotate-left (R on the focused one). */
    rotates: Map<number, () => void>;
    /** Cut off at its edges (not while its picture comes from elsewhere). */
    clip: boolean;
    onReady?: () => void;
    onFocus: () => void;
    onPick?: () => void;
    pinned: boolean;
    onUnpin: () => void;
}): JSX.Element {
    const { rotateLeft } = useRotation(file);
    if (onPick) rotates.set(file.id, rotateLeft);

    // Only real mouse movement takes focus. The browser can fire mousemove
    // when the content under a resting cursor changes (a new pair loading),
    // which must not override the keyboard's focus.
    const lastPointRef = useRef<{ x: number; y: number } | null>(null);
    const handleMouseMove = useCallback(
        (e: React.MouseEvent<HTMLDivElement>) => {
            const last = lastPointRef.current;
            lastPointRef.current = { x: e.screenX, y: e.screenY };
            if (!last || (last.x === e.screenX && last.y === e.screenY)) return;
            if (!focused) onFocus();
        },
        [focused, onFocus],
    );

    // The top pieces: after the spot, so they sit above the player; while a
    // file view is up, in the lift box instead (above the player flying
    // past, see liftFade).
    const mediaRef = useRef<HTMLDivElement>(null);
    const cardTop = (
        <CardTop
            side={side}
            collection={file.path.includes("/") ? file.path.split("/")[0] : ""}
            info={info}
            pinned={pinned}
            onUnpin={onUnpin}
        />
    );

    // The media is a spot: the media layer puts this file's player in it
    // (and, on a new file, keeps the old one on top until the new one has a
    // frame, so the cut never passes through black).
    return (
        <div
            data-side={side}
            className={`relative flex min-w-0 flex-1 flex-col ${clip ? "overflow-hidden" : ""}`}
        >
            <div ref={mediaRef} className="relative min-h-0 flex-1">
                {shown && <MediaSpot
                    file={file}
                    className="absolute inset-0"
                    // (Not on an ordinary pick, where a file may change sides.)
                    arriveMs={arriveMs}
                    // All of a new set appear at once.
                    group="compare"
                    enter={enter}
                    player={{
                        disabled,
                        muted: !audible || disabled,
                        onClick: disabled ? undefined : onPick,
                        onMouseMove: handleMouseMove,
                        clickToPauseEnabled: false,
                        keyboardEnabled: false,
                        // The focused side answers Q / E, 4, P and shows its
                        // bar (the player's own keys).
                        focused: focused && !disabled,
                        rotation: file.rotation,
                        onReady,
                    }}
                />}
                <Liftable over={mediaRef} fade={liftFade}>
                    {cardTop}
                </Liftable>
            </div>
        </div>
    );
}

/**
 * The top of a Compare card (H): its collection, and a pin if it's pinned.
 * No info bar: the name and the rest are in the file view (G).
 */
function CardTop({
    side,
    collection,
    info,
    pinned,
    onUnpin,
}: {
    side: "a" | "m" | "b";
    /** The file's collection ("" = Unsorted). */
    collection: string;
    info: boolean;
    pinned: boolean;
    onUnpin: () => void;
}): JSX.Element | null {
    if (!info && !pinned) return null;
    return (
        <div className="pointer-events-none absolute inset-0">
            <div
                // Outer corner on each side (the left one mirrored).
                className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center gap-1 px-2 pt-2 ${side === "a" ? "flex-row-reverse" : ""} ${side === "m" ? "justify-center" : "justify-end"}`}
            >
                {pinned && (
                    <button
                        className="pointer-events-auto rounded-full bg-black/60 p-1 text-white"
                        title="Unpin (K)"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                            e.stopPropagation();
                            onUnpin();
                        }}
                    >
                        <PinIcon className="h-3.5 w-3.5" />
                    </button>
                )}
                {info && <CollectionChip key={collection} path={collection} />}
            </div>
        </div>
    );
}
