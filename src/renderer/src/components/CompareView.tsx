import {
    useEffect,
    useLayoutEffect,
    useState,
    useCallback,
    useRef,
} from "react";
import type {
    DbFile,
    DbTag,
    PoolFilter,
    Tiers,
    View,
} from "../shared/types/types";
import { toMediaUrl } from "../lib/media";
import { preloadImage } from "../lib/imageCache";
import { MediaSpot, playerSelector, useMediaScope } from "@renderer/media/MediaLayer";
import { Liftable } from "@renderer/media/Liftable";
import { KEYS, claimSpaceAndTab, isTyping } from "@renderer/lib/keys";
import { useTags } from "@renderer/contexts/TagsContext";
import { useFolders } from "@renderer/contexts/FolderContext";
import { showInFolder } from "@renderer/lib/filesystem";
import { TagPill } from "./TagPill";
import { PinIcon } from "./icons/PinIcon";
import { useRotation } from "@renderer/hooks/useRotation";
import { CollectionChip } from "./ScopeSummary";
import { useLibraryRank } from "@renderer/contexts/RankContext";
import { usePin } from "@renderer/contexts/PinContext";
import { tapeStop } from "@renderer/lib/tapeStop";
import SingleFileView from "./SingleFileView";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useStatus } from "@renderer/contexts/StatusContext";
import { CompareMark, heartFile } from "@renderer/lib/heart";
import { INSPECT_EASE, INSPECT_MS, INSPECT_OUT_MS, pictureRect, shownVideo } from "@renderer/lib/inspect";

async function preloadFile(rootPath: string, file: DbFile): Promise<void> {
    if (file.media_type === "video") return;
    preloadImage(toMediaUrl(rootPath, file.path, file.content_hash));
}

/** How many files − / + step through. */
const SIZES = [2, 3];

const allActive = (files: (DbFile | undefined)[]): files is DbFile[] => files.every((f) => f?.status === "active");
const sameFiles = (a: DbFile[] | null, b: DbFile[] | null): boolean =>
    a?.length === b?.length && !!a && a.every((f, i) => f.id === b?.[i].id);

// After a new pair appears, ignore S this long so an extra keypress meant
// for the last round doesn't pick on the new one.
const PICK_LOCKOUT_MS = 175;
/** The transition setting is the whole of it: this share for the loser
 *  blurring, the rest for the next pair coming in. */
const SHOW_SHARE = 0.7;
const LOSE_BLUR = 4;
/** The lens going from one file to another. */
const LENS_MS = 120;

// Matchups remembered for undo (⌘Z): undoing a pick puts it back on screen.
const UNDO_LIMIT = 200;
/** Pairs remembered for replaying after an undo (see replayRef). */
const REPLAY_LIMIT = 5;
/** How long "Placed · #12" shows when a pick places stamped files. */
const PLACED_MS = 1800;
/** The stamp queue paused (the count in the strip): for this app session,
 *  across visits to Compare. */
let queuePausedSession = false;
/** ` : every card zoomed to fill (no black bars), for this app session. */
let fillSession = false;

interface UndoEntry {
    pair: DbFile[];
    focus: number;
    held: DbFile[];
}

export default function CompareView({
    active,
    setView,
}: {
    active: boolean;
    setView: (view: View) => void;
}): JSX.Element {
    const [pair, setPair] = useState<DbFile[] | null>(null);
    const [loading, setLoading] = useState(true);
    const [comparing, setComparing] = useState(false);
    // Always one file focused (its place in `pair`): it has the sound and
    // gets Space / 1 / 3 / T / K / G. The keys and the mouse move it.
    const [focusAt, setFocusAt] = useState(0);
    const focus = Math.max(0, Math.min(focusAt, (pair?.length ?? 1) - 1));
    // Live Photos: a file's clip plays the first time it has the focus in a
    // set, and again with L (its token changes); otherwise it stays still.
    const [liveTokens, setLiveTokens] = useState<Record<number, string>>({});
    const setIds = pair?.map((f) => f.id).join("-") ?? "";
    useEffect(() => setLiveTokens({}), [setIds]);
    useEffect(() => {
        const f = pair?.[focus];
        if (!f?.live_ext) return;
        setLiveTokens((t) => (t[f.id] ? t : { ...t, [f.id]: `${setIds}:${f.id}` }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [setIds, focus]);
    // A side open in the file view, as an inspection: its very player flies
    // from that side to the file view and back on closing (Compare stays
    // underneath, dimmed). Q / E there step through the other sides, left to
    // right; `file` is the one on screen, and the lens follows it, so the
    // player flies back to that side and Space picks it.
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
    // The file view's Q / E: the sides as they are now, left to right.
    const inspectSiblings = useCallback(() => pairRef.current ?? [], []);
    // Stepped to another side there: the lens goes to it too.
    const onInspectStep = useCallback((file: DbFile) => {
        const i = inspectRef.current;
        if (!i || i.closing || i.file.id === file.id) return;
        const at = (pairRef.current ?? []).findIndex((f) => f.id === file.id);
        if (at < 0) return;
        inspectRef.current = { ...i, file };
        setInspect((s) => (s && !s.closing ? { ...s, file } : s));
        lastInput.current = "keys";
        focusRef.current = at;
        setFocusAt(at);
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
        compareTop,
        toggleCompareTop,
        compareBottom,
        toggleCompareBottom,
        compareTopSize,
        compareBottomSize,
        compareTransition,
        compareInfo,
        compareCount,
        setCompareCount,
        toggleCompareInfo,
    } = useSettings();
    const transitionMs = useRef(compareTransition);
    transitionMs.current = compareTransition;
    // Read by loadPair, so flipping a toggle only changes the next pair.
    const tiers: Tiers = {
        top: compareTop ? compareTopSize : null,
        bottom: compareBottom ? compareBottomSize : null,
    };
    const tiersRef = useRef(tiers);
    tiersRef.current = tiers;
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

    // Hearted files in this pool still waiting to be placed (they come
    // first, see main/hearts.ts): a small heart on their cards, and the
    // count in the strip. Fresh after every set, heart, pick and undo.
    const [queued, setQueued] = useState<Set<number>>(new Set());
    const [queuePaused, setQueuePaused] = useState(queuePausedSession);
    /** Stamped files are being placed now (Top / Bottom wait). */
    const placing = queued.size > 0 && !queuePaused;
    const queuePausedRef = useRef(queuePaused);
    queuePausedRef.current = queuePaused;
    const toggleQueuePaused = () => {
        queuePausedSession = !queuePausedRef.current;
        setQueuePaused(queuePausedSession);
    };
    /** Stamped files the last pick placed, and their places (a new key
     *  replays the flash). */
    const [placed, setPlaced] = useState<{ key: number; ranks: number[] } | null>(null);
    const [fill, setFill] = useState(fillSession);
    const toggleFill = () =>
        setFill((f) => {
            fillSession = !f;
            return !f;
        });
    const placedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => {
        if (placedTimer.current) clearTimeout(placedTimer.current);
    }, []);
    const flashPlaced = (ranks: number[]) => {
        if (ranks.length === 0) return;
        setPlaced({ key: Date.now(), ranks });
        if (placedTimer.current) clearTimeout(placedTimer.current);
        placedTimer.current = setTimeout(() => setPlaced(null), PLACED_MS);
    };
    const queueSeq = useRef(0);
    const refreshQueue = useCallback(() => {
        const n = ++queueSeq.current;
        window.api
            .getHeartQueue(poolRef.current)
            .then((ids) => {
                if (n === queueSeq.current) setQueued(new Set(ids));
            })
            .catch(() => {});
    }, []);
    useEffect(() => {
        const offs = [
            window.api.onHeartsChanged(refreshQueue),
            window.api.onRanksChanged(refreshQueue),
            window.api.onHistoryApplied(() => refreshQueue()),
        ];
        return () => offs.forEach((off) => off());
    }, [refreshQueue]);
    /** What the next files are fetched under. */
    const fetchKey = (): string =>
        JSON.stringify([
            laneKey,
            tagKey,
            rootPath,
            pinnedRef.current?.id ?? null,
            tiersRef.current,
            countRef.current,
            heldRef.current.map((f) => f.id),
            queuePausedRef.current,
        ]);
    const fetchNext = async (onScreen: DbFile[] | null): Promise<DbFile[] | null> => {
        const pinId = pinnedRef.current?.id ?? null;
        const next = await window.api.getSet(
            pool,
            countRef.current,
            { tiers: tiersRef.current, avoid: onScreen?.map((f) => f.id) ?? [], queue: !queuePausedRef.current },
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
                    tiersRef.current,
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
    useEffect(() => {
        refreshQueue();
    }, [pair, laneKey, tagKey, rootPath, refreshQueue]);
    const idsKey = pair?.map((f) => f.id).join(",") ?? "";
    useLayoutEffect(() => {
        const on = pairRef.current ?? [];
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
        if (current && sameLibrary) loadPair(current);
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
            const onScreen = pairRef.current?.some(gone) ? pairRef.current : null;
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
            // Refit keeps the ones still there and replaces the rest.
            loadPairRef.current(current);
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

    // What moved the focus last, and where the mouse was last over Compare.
    const lastInput = useRef<"keys" | "mouse">("keys");
    /** Put away once the keys are used, back as soon as it moves. */
    const [mouseHidden, setMouseHidden] = useState(false);
    const mouseAt = useRef<{ x: number; sx: number; sy: number } | null>(null);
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
                sx: e.screenX,
                sy: e.screenY,
            };
            if (!last || (last.sx === e.screenX && last.sy === e.screenY)) return;
            lastInput.current = "mouse";
            setMouseHidden(false);
            // The lens goes there now, not with the next drawing of the view
            // (late enough to see, with videos playing); the focus and the
            // sound follow.
            const p = pairRef.current;
            const lens = lensRef.current;
            if (!p || !lens || !(e.target instanceof Node) || !cardsRef.current?.contains(e.target)) return;
            const width = 100 / p.length;
            const i = Math.max(0, Math.min(p.length - 1, Math.floor(mouseAt.current.x / width)));
            if (i === focusRef.current) return;
            Object.assign(lens.style, { transition: "none", left: `${i * width}%`, width: `${width}%` });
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
    // ── The next set ────────────────────────────────────────────────────────
    // A new file in a place pushes the old one out (enterRef).
    /** A key per place: one in the middle comes and goes with the third file. */
    const colKeys = useRef<number[]>([]);
    const nextCol = useRef(0);
    const show = (files: DbFile[] | null): void => setPair(files);
    const showRef = useRef(show);
    showRef.current = show;

    const changeCount = async (n: number): Promise<void> => {
        countRef.current = n;
        setCompareCount(n);
        const p = pairRef.current;
        // (During a pick: from the next ones on.)
        if (comparing || !p) return;
        if (n < p.length) {
            // The middle one goes (the last, if that's pinned).
            const at = p[1].id === pinnedRef.current?.id ? 2 : 1;
            const next = p.filter((_, i) => i !== at);
            const was = p[focus].id;
            heldRef.current = [p[at], ...heldRef.current];
            setFocusAt(Math.max(0, next.findIndex((f) => f.id === was)));
            setPair(next);
            prefetch(next);
        } else if (n > p.length) {
            setComparing(true);
            try {
                const pinId = pinnedRef.current?.id;
                const fixed = [...p].sort((a, b) => Number(b.id === pinId) - Number(a.id === pinId)).map((f) => f.id);
                const next = await window.api.refitSet(
                    [p[0].id, heldRef.current[0]?.id ?? null, p[1].id],
                    poolRef.current,
                    fixed,
                    tiersRef.current,
                );
                if (!next || next.length <= p.length || !sameFiles(pairRef.current, p)) return;
                const was = p[focus].id;
                setFocusAt(next.findIndex((f) => f.id === was));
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
    // In a pair, the loser blurs (a video stops); the
    // winner stays as it is, until the next pair pushes both out. Any key cuts it short (see below).
    const [losing, setLosing] = useState(false);
    const cutRef = useRef<(() => void) | null>(null);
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
            ms > 0 && pairRef.current ? { ms, before: pairRef.current.map((f) => f.id) } : null;
    };
    const activeRef = useRef(active);
    activeRef.current = active;
    const showPick = (losers: DbFile[]): Promise<void> => {
        const ms = transitionMs.current * SHOW_SHARE;
        if (ms <= 0 || !activeRef.current) return Promise.resolve();
        setLosing(true);
        const endStops: (() => void)[] = [];
        for (const loser of losers) {
            const el = rootOf(loser.id);
            if (!el) continue;
            // Clipped to the picture: the blur would spill over its edges.
            const box = el.getBoundingClientRect();
            const pic = pictureRect(el) ?? box;
            const px = (n: number): string => `${Math.max(0, n)}px`;
            const clipPath = `inset(${px(pic.top - box.top)} ${px(box.right - pic.right)} ${px(box.bottom - pic.bottom)} ${px(pic.left - box.left)})`;
            const video = shownVideo(el);
            const stopped = video && !video.paused ? video : null;
            if (stopped) endStops.push(tapeStop(stopped, ms));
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
                endStops.forEach((end) => end());
                for (const x of faded.current) if (losers.some((f) => f.id === x.fileId)) x.anim.finish();
                resolve();
            };
            const timer = setTimeout(done, ms);
            cutRef.current = done;
        });
    };
    useEffect(() => {
        if (!active) cutRef.current?.();
    }, [active]);
    // Meanwhile: any key goes straight to the next pair. The keys that would act on the pair going away only skip.
    useEffect(() => {
        if (!losing) return;
        const onKey = (e: KeyboardEvent) => {
            if (!cutRef.current || isTyping()) return;
            if (["Meta", "Control", "Alt", "Shift"].includes(e.key) || e.repeat) return;
            cutRef.current();
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (!["Space", KEYS.lensLeft, KEYS.lensRight, "ArrowDown", "Tab", "KeyG", "KeyK", KEYS.rotate, KEYS.heart, KEYS.live].includes(e.code)) return;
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
            const losers = p.filter((f) => f.id !== winner.id);
            setComparing(true);
            const undo: UndoEntry = {
                pair: p,
                focus: p.findIndex((f) => f.id === winner.id),
                held: heldRef.current,
            };
            try {
                const res = await window.api.recordPick([winner, ...losers].map((f) => f.id));
                if (res) {
                    undoStackRef.current = [...undoStackRef.current, undo].slice(-UNDO_LIMIT);
                    flashPlaced(res.placed.map((x) => x.rank));
                    await showPick(losers);
                    enterNext();
                }
                // (The focus stays where it was.)
                if (!(res && (await playReplay(p)))) await loadPair();
            } finally {
                enterRef.current = null;
                setLosing(false);
                setComparing(false);
            }
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [comparing, loadPair],
    );
    /** Space or a click on a file: it's the best of them. */
    const act = (file: DbFile | undefined): void => {
        // A click on a picture meanwhile skips, like a key.
        if (cutRef.current) return cutRef.current();
        if (!pairRef.current || !file || comparing) return;
        pickDone.current = doPick(file).catch((err) => console.error("Pick failed:", err));
    };
    const actRef = useRef(act);
    actRef.current = act;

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
                if (now && pairKey(now) !== pairKey(restored)) {
                    replayRef.current = [
                        {
                            pair: now,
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
                const onScreen = pairRef.current;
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
                showRef.current(restored);
                return;
            }

            const current = pairRef.current;
            if (ids && !applied.error && applied.direction === "redo" && current && samePair(current)) {
                // A redone pick moves on like picking it again: the
                // remembered next pair if there is one.
                const files = current;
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
    /** To the next file that way; at an edge it stays. */
    const moveLens = (by: 1 | -1): void => {
        const to = focus + by;
        if (pair?.[to]) focusKey(to);
    };
    const keys = { submit, moveLens, focus, stepCount };
    const keysRef = useRef(keys);
    keysRef.current = keys;

    // Off while a file view is up, back on the moment it starts going back
    // (not at its landing): Compare responds straight away.
    const keysEnabled = active && !inspecting;

    // No tag pointer in Compare (it's for scoring; tagging is Sweep's, Pass's
    // and the file view's). Its keys here: Space picks, Tab does nothing.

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
            if ([KEYS.lensLeft, KEYS.lensRight, "Space", "ArrowDown"].includes(e.code)) setMouseHidden(true);
            if (e.code === KEYS.lensLeft || e.code === KEYS.lensRight) {
                e.preventDefault();
                keys.moveLens(e.code === KEYS.lensLeft ? -1 : 1);
                return;
            }
            switch (e.code) {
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
                case "Backquote":
                    // Every card zoomed to fill, or back to the whole picture.
                    e.preventDefault();
                    if (!e.repeat) toggleFill();
                    break;
                case "KeyH":
                    // The collections and labels on / off.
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
                case KEYS.rotate:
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
                case KEYS.heart: {
                    // S: heart the focused file (a stamp on it).
                    e.preventDefault();
                    if (e.repeat || !pair) return;
                    const file = pair[keys.focus];
                    if (file) heartFile(file, cardsRef.current?.children[keys.focus] ?? null);
                    break;
                }
                case KEYS.live: {
                    // L: the focused Live Photo's clip again.
                    e.preventDefault();
                    if (e.repeat || !pair) return;
                    const file = pair[keys.focus];
                    if (file?.live_ext) {
                        setLiveTokens((t) => ({ ...t, [file.id]: `${t[file.id] ?? file.id}+` }));
                    }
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

    const width = 100 / pair.length;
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
            <div ref={cardsRef} className={`relative flex flex-1 min-h-0 overflow-hidden bg-black ${mouseHidden ? "cursor-none [&_*]:!cursor-none" : ""}`}>
                {pair.map((f, i) => (
                    <div
                        key={`col-${colKeys.current[i]}`}
                        className="absolute inset-y-0 flex"
                        style={{ left: `${i * width}%`, width: `${width}%` }}
                    >
                        <CompareCard
                            file={f}
                            side={i === 0 ? "a" : i === pair.length - 1 ? "b" : "m"}
                            rootPath={rootPath!}
                            disabled={!active}
                            focused={i === focus}
                            audible={(compareBothAudio || i === focus) && audibleDuringInspect(f.id)}
                            arriveMs={inspect ? INSPECT_OUT_MS : 0}
                            liftFade={liftFade}
                            info={compareInfo}
                            enter={enterOf(f)}
                            rotates={rotates}
                            onFocus={() => setFocusAt(i)}
                            onPick={() => actRef.current(f)}
                            pinned={pinned?.id === f.id}
                            onUnpin={unpin}
                            hearted={queued.has(f.id)}
                            livePlay={liveTokens[f.id] ?? null}
                            fill={fill}
                        />
                    </div>
                ))}
                {pair.slice(1).map((_, i) => (
                    <div
                        key={`line-${i}`}
                        className="pointer-events-none absolute inset-y-0 z-10 w-px bg-neutral-800"
                        style={{ left: `${(i + 1) * width}%` }}
                    />
                ))}
                {/* Stamped files this pick placed, and where they landed. */}
                {placed && (
                    <div
                        key={placed.key}
                        className="pointer-events-none absolute left-1/2 top-4 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/70 px-3 py-1 text-[12px] text-neutral-100 backdrop-blur-sm"
                        style={{ animation: `sweep-flash ${PLACED_MS}ms ease-out forwards` }}
                    >
                        <CompareMark className="h-3 w-3 text-pink-500" />
                        <span>
                            Placed · <span className="tabular-nums">{placed.ranks.map((r) => `#${r}`).join(" · ")}</span>
                        </span>
                    </div>
                )}
                {/* The lens: the focused file. */}
                <Liftable over={cardsRef} fade={liftFade}>
                    <div
                        ref={lensRef}
                        className="pointer-events-none absolute inset-y-0 z-20 border-2 border-white/90"
                        style={{
                            left: `${focus * width}%`,
                            width: `${width}%`,
                            // Glides with the keys; with the mouse it's there
                            // at once (the pointer already is).
                            transition:
                                compareTransition > 0 && lastInput.current === "keys"
                                    ? `left ${LENS_MS}ms ${INSPECT_EASE}`
                                    : undefined,
                        }}
                    />
                </Liftable>
            </div>
            {/* The strip: what Compare shows, and the keys (as in Pass). */}
            <div className="flex h-[30px] shrink-0 items-center gap-3 border-t border-neutral-800 bg-neutral-950 px-3 text-[11px] text-neutral-500">
                {/* Which ends of the library to settle (main/tiers.ts), and
                    what that does. Stamped files come first, unless their
                    queue is paused: meanwhile the toggles wait. */}
                <div className="flex shrink-0 items-center gap-1">
                    {(
                        [
                            ["Top", compareTop, toggleCompareTop, "Spend extra picks ordering the very top"],
                            ["Bottom", compareBottom, toggleCompareBottom, "Settle the bottom of the library"],
                        ] as const
                    ).map(([label, on, toggle, title]) => (
                        <button
                            key={label}
                            aria-pressed={on}
                            title={
                                on && placing
                                    ? `${title} (sizes in Settings). After the ${queued.size} stamped ${queued.size === 1 ? "file" : "files"}`
                                    : `${title} (sizes in Settings)`
                            }
                            // Never takes the focus (Space picks).
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={toggle}
                            className={`shrink-0 cursor-pointer rounded px-2 py-0.5 transition-colors ${
                                on && placing
                                    ? "bg-neutral-600 font-medium text-neutral-300 hover:bg-neutral-500"
                                    : on
                                      ? "bg-neutral-200 font-medium text-neutral-900 hover:bg-white"
                                      : "text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
                            }`}
                        >
                            {label}
                        </button>
                    ))}
                    <span className="pl-1 text-neutral-400">
                        {placing
                            ? "Placing stamped files"
                            : compareTop && compareBottom
                              ? "Settling the top and bottom"
                              : compareTop
                                ? "Settling the top"
                                : compareBottom
                                  ? "Settling the bottom"
                                  : "Whole library"}
                    </span>
                </div>
                {queued.size > 0 && (
                    <button
                        aria-pressed={!queuePaused}
                        title={
                            queuePaused
                                ? "Stamped files still to be placed, paused for now. Click to place them again"
                                : "Stamped files still to be placed: they come first. Click to pause"
                        }
                        // Never takes the focus (Space picks).
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={toggleQueuePaused}
                        className={`flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-neutral-800 ${
                            queuePaused ? "text-neutral-500 hover:text-neutral-300" : "text-neutral-400 hover:text-neutral-100"
                        }`}
                    >
                        <CompareMark className={`h-3 w-3 ${queuePaused ? "text-neutral-500" : "text-pink-500"}`} />
                        <span className="tabular-nums">
                            {queued.size} to place{queuePaused ? " · paused" : ""}
                        </span>
                    </button>
                )}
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
                    Q / E move · Space pick · S mark
                    · K pin · G file view · R rotate · X audio{pair?.[focus]?.live_ext ? " · L live" : ""} · H hide
                    info · F focus
                </span>
            </div>
        </div>
            {inspect && (
                // Over Compare (dimmed underneath).
                <div className="absolute inset-0 z-20 flex flex-col">
                    <SingleFileView
                        onClose={closeInspect}
                        file={inspect.file}
                        siblings={inspectSiblings}
                        onFileChange={onInspectStep}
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
    arriveMs,
    rotates,
    onFocus,
    onPick,
    pinned,
    onUnpin,
    liftFade,
    enter,
    info,
    hearted,
    livePlay,
    fill,
}: {
    /** Zoomed to fill the card (`). */
    fill: boolean;
    /** Queued and still waiting to be placed: a small mark (H hides it). */
    hearted: boolean;
    /** A Live Photo's clip plays when this changes (see MediaPlayer). */
    livePlay: string | null;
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
    /** Its player, coming from another place, flies here over this long. */
    arriveMs: number;
    /** Filled with this file's rotate-left (R on the focused one). */
    rotates: Map<number, () => void>;
    onFocus: () => void;
    onPick: () => void;
    pinned: boolean;
    onUnpin: () => void;
}): JSX.Element {
    const { rotateLeft } = useRotation(file);
    rotates.set(file.id, rotateLeft);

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
    const rank = useLibraryRank(file.id);
    const cardTop = (
        <CardTop
            side={side}
            collection={file.path.includes("/") ? file.path.split("/")[0] : ""}
            info={info}
            pinned={pinned}
            onUnpin={onUnpin}
            hearted={hearted}
            rank={rank}
        />
    );

    // The media is a spot: the media layer puts this file's player in it
    // (and, on a new file, keeps the old one on top until the new one has a
    // frame, so the cut never passes through black).
    return (
        <div
            data-side={side}
            className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
        >
            <div ref={mediaRef} className="relative min-h-0 flex-1">
                <MediaSpot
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
                        // The focused side answers 1 2 3 4, P and shows its
                        // bar (the player's own keys).
                        focused: focused && !disabled,
                        rotation: file.rotation,
                        livePlay,
                        // The LIVE tag hides with the rest (H).
                        liveTag: info,
                        fill,
                    }}
                />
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
    hearted,
    rank,
}: {
    hearted: boolean;
    /** "#12" in the whole library, or null (never compared, or the
     *  sidebar's library rank off). */
    rank: string | null;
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
                {info && hearted && (
                    <span className="rounded-full bg-black/60 p-1" title="Queued: still to be placed">
                        <CompareMark className="h-3.5 w-3.5 text-pink-500" />
                    </span>
                )}
                {info && rank && (
                    <span className="rounded-full bg-black/60 px-2 py-0.5 text-xs tabular-nums text-neutral-200" title="Rank in the library">
                        {rank}
                    </span>
                )}
                {info && <CollectionChip key={collection} path={collection} />}
            </div>
        </div>
    );
}
