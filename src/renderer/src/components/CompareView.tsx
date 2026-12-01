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
import { CrownIcon } from "./icons/CrownIcon";
import { useRotation } from "@renderer/hooks/useRotation";
import { RankScale, useRankScale } from "./RankScale";
import { CollectionChip } from "./ScopeSummary";
import {
    useKingOfHill,
    type KingState,
} from "@renderer/contexts/KingOfHillContext";
import { tapeStop } from "@renderer/lib/tapeStop";
import { useLaneFullscreen } from "./lane";
import SingleFileView from "./SingleFileView";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useStatus } from "@renderer/contexts/StatusContext";
import { INSPECT_MS, INSPECT_OUT_MS, pictureRect, shownVideo } from "@renderer/lib/inspect";

async function preloadFile(rootPath: string, file: DbFile): Promise<void> {
    if (file.media_type === "video") return;
    preloadImage(toMediaUrl(rootPath, file.path, file.content_hash));
}

/** Left, middle (only with three) and right. */
type Side = "a" | "m" | "b";
const sidesOf = (n: number): Side[] => (n === 3 ? ["a", "m", "b"] : ["a", "b"]);
const sideIn = (files: DbFile[], id: number): Side =>
    sidesOf(files.length)[files.findIndex((f) => f.id === id)] ?? "a";
const fileAt = (files: DbFile[] | null, side: Side): DbFile | undefined =>
    files?.[sidesOf(files.length).indexOf(side)];
/** The side 1 / 2 / 3 stand for. */
const DIGIT_SIDES: Record<string, Side> = { Digit1: "a", Digit2: "m", Digit3: "b" };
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
/** Three: the 1st rises this much of the height, the 2nd half of it. */
const RISE = 6;
const RISE_MS = 260;

// The info bar slides in when the cursor is within this many px of a card's top.

// Matchups remembered for undo (⌘Z): undoing a pick puts it back on screen.
const UNDO_LIMIT = 200;
/** Pairs remembered for replaying after an undo (see replayRef). */
const REPLAY_LIMIT = 5;

interface UndoEntry {
    pair: DbFile[];
    /** Who won it (to tell whether a re-pick after undo went the same way). */
    winnerId: number;
    focus: Side;
    king: KingState | null;
    recentChallengers: number[];
    held: DbFile | null;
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
    // Always one side focused: it has sound and gets V / Q / E (Tab switches).
    // Starts on the left; only 1 / 2 / 3 and the mouse move it.
    const [focusSide, setFocus] = useState<Side>("a");
    const focus: Side = focusSide === "m" && pair?.length !== 3 ? "a" : focusSide;
    // A side open in the file view, as an inspection: its very player flies
    // from that side to the file view and back on closing (Compare stays
    // underneath, dimmed).
    const [inspect, setInspect] = useState<{
        file: DbFile;
        side: Side;
        closing: boolean;
        /** The file view is up: Compare dims from now. */
        shown: boolean;
    } | null>(null);
    const inspectRef = useRef(inspect);
    inspectRef.current = inspect;
    // Sound: none from Compare while a file view is up. Once it's going back,
    // the other side may be heard again at once (focus can move there during
    // the flight); the opened side's player is the file view's till it lands.
    const audibleDuringInspect = (side: Side): boolean =>
        !inspect || (inspect.closing && inspect.side !== side);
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
    // A side's player: drawn by the media layer (over the card's spot), one
    // per file.
    const mediaScope = useMediaScope();
    const sideRoot = (side: Side): Element | null => {
        const f = fileAt(pairRef.current, side);
        return f ? document.querySelector(playerSelector(mediaScope, f.id)) : null;
    };
    const sideVideo = (side: Side): HTMLVideoElement | null => shownVideo(sideRoot(side));
    const openInspect = useCallback((side: Side) => {
        const file = fileAt(pairRef.current, side);
        if (!file || inspectRef.current) return;
        setInspect({ file, side, closing: false, shown: false });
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
    const resumeOtherSides = useRef<Side[]>([]);
    const resumeOthers = (): void => {
        for (const side of resumeOtherSides.current) sideVideo(side)?.play().catch(() => {});
        resumeOtherSides.current = [];
    };
    const onInspectShown = useCallback(() => {
        const i = inspectRef.current;
        if (!i || i.shown) return;
        const others = sidesOf(pairRef.current?.length ?? 2).filter((side) => side !== i.side);
        resumeOtherSides.current = others.filter((side) => sideVideo(side)?.paused === false);
        others.forEach((side) => sideVideo(side)?.pause());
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
    // (if the file was in it) as it was, with the focus, the crown and
    // the undo list before the delete dropped its pairs.
    // Undoing that delete (here or in any view) puts them back.
    type LostToDelete = {
        n: number;
        pair: DbFile[] | null;
        focus: Side;
        king: KingState | null;
        recentChallengers: number[];
        held: DbFile | null;
        undoStack: UndoEntry[];
    };
    const lostRef = useRef(new Map<number, LostToDelete>());
    const lostCount = useRef(0);
    const pairShownAtRef = useRef(0);
    // Each card's rotate-left, for R on the focused side.
    const rotates = useRef<Record<Side, { current: (() => void) | null }>>({
        a: { current: null },
        m: { current: null },
        b: { current: null },
    }).current;
    // Of three: the one picked as 1st (nothing is saved until the 2nd is).
    const [first, setFirstState] = useState<number | null>(null);
    const firstRef = useRef<number | null>(null);
    const setFirst = (id: number | null): void => {
        firstRef.current = id;
        setFirstState(id);
    };
    /** … and, while the set's result shows, the 2nd. */
    const [second, setSecond] = useState<number | null>(null);
    // A file taken off the screen before it was picked (3 → 2, or a king
    // crowned): it comes back with 2 → 3, or with the next pick.
    const heldRef = useRef<DbFile | null>(null);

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
    // ones. In King of the Hill the next pair depends on who won, so a
    // different result drops the list (the king no longer matches). So does
    // a different selection, filter or number of files.
    type ReplayEntry = {
        pair: DbFile[];
        kingId: number | null;
        scope: string;
    };
    const replayRef = useRef<ReplayEntry[]>([]);
    /** Who won each undone pick, by pair. */
    const undoneWinnersRef = useRef<Map<string, number>>(new Map());
    const scopeRef = useRef("");
    scopeRef.current = `${laneKey}|${tagKey}|${compareCount}`;
    const pairKey = (p: DbFile[]) => p.map((f) => f.id).sort((x, y) => x - y).join("-");
    const dropReplay = () => {
        replayRef.current = [];
        undoneWinnersRef.current.clear();
    };

    // ── King of the Hill ────────────────────────────────────────────────────
    const { king, crown, setKing, endKing } = useKingOfHill();
    // loadPair reads the king from here so it doesn't need to be recreated
    // (and re-triggered) every time the king's streak/score changes.
    const kingRef = useRef<KingState | null>(king);
    kingRef.current = king;
    // Challengers the king has faced recently, so it doesn't see repeats.
    const recentChallengersRef = useRef<number[]>([]);

    const pool: PoolFilter = { folderPrefixes, filter: activeFilter };
    const poolRef = useRef(pool);
    poolRef.current = pool;
    /** What the next files are fetched under. */
    const fetchKey = (k: KingState | null): string =>
        JSON.stringify([
            laneKey,
            tagKey,
            rootPath,
            k?.file.id ?? null,
            unsettledRef.current,
            k ? 2 : countRef.current,
            k ? null : (heldRef.current?.id ?? null),
        ]);
    const fetchNext = async (k: KingState | null, onScreen: DbFile[] | null): Promise<DbFile[] | null> => {
        const options = {
            unsettled: unsettledRef.current,
            avoid: onScreen?.map((f) => f.id) ?? [],
        };
        if (!k) return window.api.getSet(pool, countRef.current, options, heldRef.current?.id ?? null);
        const challenger = await window.api.getChallenger(
            k.file.id,
            pool.folderPrefixes,
            pool.filter,
            recentChallengersRef.current,
            options,
        );
        if (!challenger) return null;
        return k.side === "a" ? [k.file, challenger] : [challenger, k.file];
    };
    /** Fetches what comes after `onScreen`, in the background. */
    const prefetch = (k: KingState | null, onScreen: DbFile[] | null): void => {
        const key = fetchKey(k);
        prefetchedRef.current = null;
        fetchNext(k, onScreen)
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
            k: KingState | null = kingRef.current,
            // Filters changed with these on screen: keep whichever still fit
            // and replace only the rest.
            refit?: DbFile[],
        ) => {
            const prefetched = prefetchedRef.current;
            prefetchedRef.current = null;

            let result: DbFile[] | null;
            if (refit) {
                result = await window.api.refitSet(
                    refit.map((f) => f.id),
                    pool,
                    k ? [k.file.id] : [],
                    k ? recentChallengersRef.current : [],
                    unsettledRef.current,
                );
            } else {
                if (prefetched && prefetched.key === fetchKey(k)) {
                    result = prefetched.pair;
                    // Use the king's latest score, not the one from prefetch time.
                    if (k) result = k.side === "a" ? [k.file, result[1]] : [result[0], k.file];
                } else {
                    setLoading(true);
                    result = await fetchNext(k, pairRef.current);
                }
                // In it now, or it isn't among the files any more.
                if (!k) heldRef.current = null;
            }

            // King vanished (deleted/missing) or no challengers left: drop
            // back to normal mode rather than showing an empty screen.
            if (k && !result) {
                endKing();
                kingRef.current = null;
                return loadPair(null);
            }

            if (k && result) {
                const challenger = k.side === "a" ? result[1] : result[0];
                recentChallengersRef.current = [
                    challenger.id,
                    ...recentChallengersRef.current.filter((id) => id !== challenger.id),
                ].slice(0, 10);
            }

            setPair(result);
            setLoading(false);
            prefetch(k, result);
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [laneKey, rootPath, tagKey, activeFilter, endKing],
    );

    // Filters changed (or first load). With a pair already up from the same
    // library, refit it so only sides that no longer fit get swapped.
    // A file edited in place (e.g. rotated in the single file view) shows
    // its new version here too: same record, new content hash.
    const replaceFile = useCallback(
        (file: DbFile) => {
            const swap = (f: DbFile): DbFile => (f.id === file.id ? file : f);
            setPair((p) => p?.map(swap) ?? p);
            if (heldRef.current) heldRef.current = swap(heldRef.current);
            if (kingRef.current?.file.id === file.id) {
                const k = { ...kingRef.current, file };
                kingRef.current = k;
                setKing(k);
            }
            setInspectedFile(swap);
            undoStackRef.current = undoStackRef.current.map((e) => ({
                ...e,
                pair: e.pair.map(swap),
                held: e.held && swap(e.held),
                king:
                    e.king?.file.id === file.id ? { ...e.king, file } : e.king,
            }));
            const pre = prefetchedRef.current;
            if (pre) pre.pair = pre.pair.map(swap);
        },
        [setKing],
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
        heldRef.current = null;
    }, [rootPath]);
    pairRef.current = pair;
    // Other files on screen: no 1st yet, and nothing held that's back.
    const idsKey = pair?.map((f) => f.id).join(",") ?? "";
    useLayoutEffect(() => {
        firstRef.current = null;
        setFirstState(null);
        setSecond(null);
        const p = pairRef.current;
        if (p?.some((f) => f.id === heldRef.current?.id)) heldRef.current = null;
    }, [idsKey]);
    const loadedRootRef = useRef(rootPath);
    useEffect(() => {
        const current = pairRef.current;
        const sameLibrary = loadedRootRef.current === rootPath;
        loadedRootRef.current = rootPath;
        if (current && sameLibrary) loadPair(undefined, current);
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
                    king: kingRef.current,
                    recentChallengers: recentChallengersRef.current,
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
            if (heldRef.current && gone(heldRef.current)) heldRef.current = null;
            // Its file deleted: the file view fades out (nothing to go back to).
            if (inspectRef.current && gone(inspectRef.current.file)) closeInspect();

            const current = pairRef.current;
            if (!current?.some(gone)) return;
            let k = kingRef.current;
            if (k && gone(k.file)) {
                endKing();
                k = null;
                kingRef.current = null;
            }
            // Refit keeps the side that's still there and replaces the other.
            loadPairRef.current(k, current);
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
                if (heldRef.current) heldRef.current = move(heldRef.current);
                setInspectedFile(move);
                const pre = prefetchedRef.current;
                if (pre) pre.pair = pre.pair.map(move);
                undoStackRef.current = undoStackRef.current.map((e) => ({
                    ...e,
                    pair: e.pair.map(move),
                    held: e.held && move(e.held),
                    king: e.king ? { ...e.king, file: move(e.king.file) } : e.king,
                }));
                const k = kingRef.current;
                if (k && k.file.path === oldRelativePath) {
                    const next = { ...k, file: move(k.file) };
                    kingRef.current = next;
                    setKing(next);
                }
            },
        );

        return () => {
            offRemoved();
            offRenamed();
        };
    }, [endKing, setKing]);

    // A king crowned from elsewhere (Browse, single file view) isn't on screen yet,
    // so pull up a matchup for it. Crowning a card that's already showing,
    // or a challenger taking the hill, keeps the current pair.
    useEffect(() => {
        if (!king) return;
        if (pair?.some((f) => f.id === king.file.id)) {
            if (pair.length === 3) toKingPair(pair, king);
            return;
        }
        loadPair(king);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [king?.file.id]);

    useEffect(() => {
        pairShownAtRef.current = performance.now();
    }, [pair]);

    // ── Two or three ────────────────────────────────────────────────────────
    // The middle file coming or going: 3 → 2, it slides down (where files
    // come from) and the two lines close into one; 2 → 3, the other way.
    const [midAnim, setMidAnim] = useState<{
        kind: "in" | "out";
        file: DbFile;
        open: boolean;
        up: boolean;
        ms: number;
    } | null>(null);
    const midTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
    const stopMid = (): void => {
        midTimers.current.forEach(clearTimeout);
        midTimers.current = [];
    };
    useEffect(() => stopMid, []);
    const animateMid = (kind: "in" | "out", file: DbFile): void => {
        stopMid();
        const ms = activeRef.current ? transitionMs.current * (1 - SHOW_SHARE) : 0;
        if (ms <= 0) return setMidAnim(null);
        const step = (after: number, open: boolean, up: boolean): void => {
            midTimers.current.push(setTimeout(() => setMidAnim({ kind, file, open, up, ms }), after));
        };
        // (Its first look is drawn before it starts to move.)
        const start = 32;
        setMidAnim({ kind, file, open: kind === "out", up: kind === "out", ms });
        step(start, true, false);
        step(start + ms, kind === "in", kind === "in");
        midTimers.current.push(setTimeout(() => setMidAnim(null), start + ms * 2));
    };
    /** Three with a king among them: down to a pair with it. */
    const toKingPair = (p: DbFile[], k: KingState): void => {
        const i = p.findIndex((f) => f.id === k.file.id);
        const side = i === 0 ? "a" : "b";
        const next = i === 1 ? [p[0], p[1]] : [p[0], p[2]];
        heldRef.current = i === 1 ? p[2] : p[1];
        stopMid();
        if (i === 1) setMidAnim(null);
        else animateMid("out", p[1]);
        const crowned = { ...k, side } as KingState;
        kingRef.current = crowned;
        setKing(crowned);
        setFocus(side);
        setPair(next);
        prefetch(crowned, next);
    };
    const changeCount = async (n: 2 | 3): Promise<void> => {
        if (kingRef.current) return;
        countRef.current = n;
        setCompareCount(n);
        const p = pairRef.current;
        // (During a pick: from the next ones on.)
        if (comparing || !p) return;
        if (n === 2 && p.length === 3) {
            heldRef.current = p[1];
            const next = [p[0], p[2]];
            animateMid("out", p[1]);
            setPair(next);
            prefetch(null, next);
        } else if (n === 3 && p.length === 2) {
            setComparing(true);
            try {
                const next = await window.api.refitSet(
                    [p[0].id, heldRef.current?.id ?? null, p[1].id],
                    poolRef.current,
                    p.map((f) => f.id),
                    [],
                    unsettledRef.current,
                );
                if (next?.length !== 3 || !sameFiles(pairRef.current, p)) return;
                heldRef.current = null;
                animateMid("in", next[1]);
                setPair(next);
                prefetchRef.current(null, next);
            } finally {
                setComparing(false);
            }
        }
    };
    const changeCountRef = useRef(changeCount);
    changeCountRef.current = changeCount;

    /** After `picked` was decided (a re-pick or a redo): shows the next
     *  remembered pair, if it still fits. False: load a new pair as usual. */
    const playReplay = async (picked: DbFile[], winnerId: number): Promise<boolean> => {
        if (replayRef.current.length === 0) return false;
        const expected = undoneWinnersRef.current.get(pairKey(picked));
        undoneWinnersRef.current.delete(pairKey(picked));
        // Only a pair that was undone leads into the remembered ones; in
        // King of the Hill, only if it went the same way.
        const dependsOnResult = kingRef.current != null;
        if (expected === undefined || (dependsOnResult && expected !== winnerId)) {
            dropReplay();
            return false;
        }
        while (replayRef.current.length > 0) {
            const e = replayRef.current.shift()!;
            if (
                e.scope !== scopeRef.current ||
                e.kingId !== (kingRef.current?.file.id ?? null)
            ) {
                dropReplay();
                return false;
            }
            // Fresh copies (scores changed); skip a pair with a file gone.
            const rows = await window.api.getFilesByIds(e.pair.map((f) => f.id));
            const byId = new Map(rows.map((f) => [f.id, f]));
            const files = e.pair.map((f) => byId.get(f.id));
            if (!allActive(files)) continue;
            const k = kingRef.current;
            if (k) {
                const challenger = k.side === "a" ? files[1] : files[0];
                recentChallengersRef.current = [
                    challenger.id,
                    ...recentChallengersRef.current.filter((id) => id !== challenger.id),
                ].slice(0, 10);
            }
            setPair(files);
            setLoading(false);
            if (replayRef.current.length === 0) undoneWinnersRef.current.clear();
            return true;
        }
        dropReplay();
        return false;
    };

    // ── Showing a pick ──────────────────────────────────────────────────────
    // In a pair, the loser blurs (a video stops) while the ticks glide; the
    // winner stays as it is, until the next pair pushes both out. Any key cuts it short (see below).
    const undoneRef = useRef(false);
    const scale = useRankScale(pair, compareInfo && showLibraryRank, compareTransition * SHOW_SHARE, compareTransition * (1 - SHOW_SHARE), undoneRef, first);
    const [losing, setLosing] = useState(false);
    const cutRef = useRef<(() => void) | null>(null);
    /** 1 / 3 pressed meanwhile: the focus for the next pair. */
    const focusNext = useRef<Side | null>(null);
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
    // Three: the files rise as they're placed. On their players, by
    // `translate` (the push out is a `transform`: it goes on from there).
    useLayoutEffect(() => {
        for (const f of pair ?? []) {
            const el = sideRoot(sideIn(pair!, f.id)) as HTMLElement | null;
            if (!el) continue;
            const rise =
                compareTransition === 0 || pair!.length !== 3 || inspect?.file.id === f.id
                    ? 0
                    : f.id === first
                      ? RISE
                      : f.id === second
                        ? RISE / 2
                        : 0;
            const to = rise ? `0 -${rise}%` : "";
            if (el.style.translate === to || (!to && !el.style.translate)) continue;
            el.style.transition = compareTransition > 0 ? `translate ${RISE_MS}ms cubic-bezier(0.22, 0.8, 0.3, 1)` : "";
            el.style.translate = to || "0 0";
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pair, first, second, compareTransition, inspect?.file.id]);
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
    const showPick = (loserSides: Side[]): Promise<void> => {
        const ms = transitionMs.current * SHOW_SHARE;
        if (ms <= 0 || !activeRef.current) return Promise.resolve();
        focusNext.current = null;
        setLosing(true);
        const endStops: (() => void)[] = [];
        const ids: number[] = [];
        for (const side of loserSides) {
            const el = sideRoot(side) as HTMLElement | null;
            const loser = fileAt(pairRef.current, side);
            if (!el || !loser) continue;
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
            ids.push(loser.id);
            faded.current.push({ fileId: loser.id, anim, stopped });
        }
        return new Promise((resolve) => {
            const done = (): void => {
                clearTimeout(timer);
                cutRef.current = null;
                endStops.forEach((end) => end());
                scale.settle();
                for (const x of faded.current) if (ids.includes(x.fileId)) x.anim.finish();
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
            if (DIGIT_SIDES[e.code]) focusNext.current = DIGIT_SIDES[e.code];
            else if (!["Space", "ArrowDown", "KeyG", "KeyK", "KeyR"].includes(e.code)) return;
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [losing]);
    /** The pick under way (an undo waits for it). */
    const pickDone = useRef<Promise<unknown>>(Promise.resolve());

    const doPick = useCallback(
        // Best first.
        async (order: DbFile[]) => {
            if (comparing || !pair) return;
            const [winner, loser] = order;
            setComparing(true);
            scale.picking = transitionMs.current > 0;
            const winnerSide = sideIn(pair, winner.id);
            const kingBefore = kingRef.current;
            const undo: UndoEntry = {
                pair,
                winnerId: winner.id,
                focus,
                king: kingBefore,
                recentChallengers: recentChallengersRef.current,
                held: heldRef.current,
            };
            try {
                scale.saving = true;
                const res = await window.api.recordPick(order.map((f) => f.id));
                if (res) undoStackRef.current = [...undoStackRef.current, undo].slice(-UNDO_LIMIT);

                let nextKing = kingRef.current;
                if (res && nextKing) {
                    if (winner.id === nextKing.file.id) {
                        nextKing = { ...nextKing, file: res[0], streak: nextKing.streak + 1 };
                    } else if (loser.id === nextKing.file.id) {
                        // The old king shouldn't come straight back as challenger.
                        recentChallengersRef.current = [
                            nextKing.file.id,
                            ...recentChallengersRef.current,
                        ].slice(0, 10);
                        nextKing = { file: res[0], streak: 1, side: winnerSide === "b" ? "b" : "a" };
                    }
                    kingRef.current = nextKing;
                    setKing(nextKing);
                }

                if (res) {
                    // Three are put in order: nobody loses.
                    if (order.length === 3) setSecond(order[1].id);
                    await showPick(order.length === 3 ? [] : [sideIn(pair, loser.id)]);
                    enterNext();
                }
                if (!(res && (await playReplay(pair, winner.id)))) await loadPair(nextKing);
                // The focus stays where it was.
                if (focusNext.current) setFocus(focusNext.current);
            } finally {
                scale.saving = false;
                setFirst(null);
                setSecond(null);
                focusNext.current = null;
                setLosing(false);
                setComparing(false);
            }
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [comparing, pair, focus, loadPair, setKing],
    );
    const handlePick = useCallback(
        (side: Side) => {
            // A click on a picture meanwhile skips, like a key.
            if (cutRef.current) return cutRef.current();
            const file = fileAt(pair, side);
            if (comparing || !pair || !file) return;
            const go = (order: DbFile[]): void => {
                pickDone.current = doPick(order).catch((err) => console.error("Pick failed:", err));
            };
            if (pair.length === 2) return go([file, ...pair.filter((f) => f.id !== file.id)]);
            // Three: the 1st, then the 2nd (the one left is 3rd). The 1st
            // again takes it back.
            const best = pair.find((f) => f.id === firstRef.current);
            if (!best) {
                setFirst(file.id);
            } else if (best.id === file.id) {
                setFirst(null);
            } else {
                go([best, file, ...pair.filter((f) => f.id !== best.id && f.id !== file.id)]);
            }
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [comparing, pair, doPick],
    );
    // ⌘Z with only the 1st picked takes it back (nothing is saved yet).
    const pickedFirst = active && !inspecting && first !== null && !comparing;
    useEffect(() => {
        if (!pickedFirst) return;
        return setUndoOverride((action) => {
            if (isEditable(document.activeElement)) return "pass";
            if (action === "redo") return "empty";
            setFirst(null);
            return "done";
        });
    }, [pickedFirst]);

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
                            kingId: kingRef.current?.file.id ?? null,
                            scope: scopeRef.current,
                        },
                        ...replayRef.current,
                    ].slice(0, REPLAY_LIMIT);
                }
                // The crown back as it was (streak too), with its fresh record.
                let k = withPair.king;
                if (k) {
                    const kingFile = byId.get(k.file.id) ?? restored.find((f) => f.id === k!.file.id);
                    k = kingFile ? { ...k, file: kingFile } : k;
                }
                recentChallengersRef.current = withPair.recentChallengers;
                kingRef.current = k;
                setKing(k);
                heldRef.current = withPair.held;
                setFocus(withPair.focus);
                setPair(restored);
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
                // was shown (the king as it is now).
                const onScreen = pairRef.current;
                if (onScreen && pairKey(onScreen) !== pairKey(restored)) {
                    replayRef.current = [
                        {
                            pair: onScreen,
                            kingId: kingRef.current?.file.id ?? null,
                            scope: scopeRef.current,
                        },
                        ...replayRef.current,
                    ].slice(0, REPLAY_LIMIT);
                }
                undoneWinnersRef.current.set(pairKey(restored), entry?.winnerId ?? ids[0]);
                if (entry) {
                    let k = entry.king;
                    if (k) {
                        const kingFile = restored.find((f) => f.id === k!.file.id);
                        if (kingFile) k = { ...k, file: kingFile };
                    }
                    recentChallengersRef.current = entry.recentChallengers;
                    kingRef.current = k;
                    setKing(k);
                    heldRef.current = entry.held;
                    setFocus(entry.focus);
                }
                undoneRef.current = true;
                setPair(restored);
                return;
            }

            const current = pairRef.current;
            if (ids && !applied.error && applied.direction === "redo" && samePair(current)) {
                // A redone pick moves on like picking it again: the king as after that
                // pick, then the remembered next pair if there is one.
                if (meta?.kind === "compare" && current) {
                    const rows = await window.api.getFilesByIds([meta.order[0]]);
                    const winnerFile = rows[0];
                    const kingBefore = kingRef.current;
                    undoStackRef.current = [
                        ...undoStackRef.current,
                        {
                            pair: current,
                            winnerId: meta.order[0],
                            focus: sideIn(current, meta.order[0]),
                            king: kingBefore,
                            recentChallengers: recentChallengersRef.current,
                            held: heldRef.current,
                        },
                    ].slice(-UNDO_LIMIT);
                    if (kingBefore && winnerFile) {
                        let next = kingBefore;
                        if (meta.order[0] === kingBefore.file.id) {
                            next = { ...kingBefore, file: winnerFile, streak: kingBefore.streak + 1 };
                        } else if (meta.order[1] === kingBefore.file.id) {
                            recentChallengersRef.current = [
                                kingBefore.file.id,
                                ...recentChallengersRef.current,
                            ].slice(0, 10);
                            next = {
                                file: winnerFile,
                                streak: 1,
                                side: current[0].id === meta.order[0] ? "a" : "b",
                            };
                        }
                        kingRef.current = next;
                        setKing(next);
                    }
                    if (await playReplayRef.current(current, meta.order[0])) return;
                } else {
                    dropReplay();
                }
                loadPairForHistoryRef.current(kingRef.current);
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
    }, [setKing]);

    // Space / ↓: picks the focused one.
    const pickKey = useCallback(
        (side: Side) => {
            if (comparing || !pair) return;
            if (performance.now() - pairShownAtRef.current < PICK_LOCKOUT_MS) return;
            handlePick(side);
        },
        [comparing, pair, handlePick],
    );
    const submit = useCallback(() => pickKey(focus), [pickKey, focus]);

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
            switch (e.code) {
                case "Digit1":
                case "Digit2":
                case "Digit3": {
                    // 1 / 2 / 3: focuses left / middle / right; again, picks it.
                    e.preventDefault();
                    const side = DIGIT_SIDES[e.code];
                    if (e.repeat || !fileAt(pair, side)) return;
                    if (focus === side) pickKey(side);
                    else setFocus(side);
                    break;
                }
                case "Equal":
                case "NumpadAdd":
                    e.preventDefault();
                    if (!e.repeat) void changeCountRef.current(3);
                    break;
                case "Minus":
                case "NumpadSubtract":
                    e.preventDefault();
                    if (!e.repeat) void changeCountRef.current(2);
                    break;
                // Space: the action key, picking (same as ↓).
                case "Space":
                case "ArrowDown":
                    e.preventDefault();
                    if (e.repeat) return;
                    submit();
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
                    rotates[focus].current?.();
                    break;
                case "KeyK": {
                    // Crown the focused side, or uncrown it if it's king.
                    e.preventDefault();
                    if (e.repeat || !pair) return;
                    const file = fileAt(pair, focus);
                    if (!file || comparing) return;
                    if (king?.file.id === file.id) endKing();
                    else crown(file, focus === "b" ? "b" : "a");
                    break;
                }
                case "KeyG":
                    // G: the focused side in the file view, as in Sweep and Pass.
                    e.preventDefault();
                    if (e.repeat || !pair) return;
                    openInspect(focus);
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
        focus,
        submit,
        pickKey,
        comparing,
        pair,
        king,
        crown,
        endKing,
        compareBothAudio,
        toggleCompareBothAudio,
        toggleCompareInfo,
        setStatus,
        resetStatus,
    ]);

    // Only blank the screen on the very first load. Swapping in a new pair
    // keeps the cards mounted, so a video that stays on screen (the king)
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

    const three = pair.length === 3;
    // The middle's way in or out, while it lasts.
    const anim = midAnim && (midAnim.kind === "in") === three ? midAnim : null;
    const midFile = three ? pair[1] : (anim?.file ?? null);
    const midUp = anim ? anim.up : three;
    /** Each outer file's share of the width. */
    const share = `${(anim ? anim.open : three) ? 100 / 3 : 50}%`;
    const slide = (what: string): string | undefined => (anim ? `${what} ${anim.ms}ms ease-out` : undefined);
    const a = pair[0];
    const b = pair[pair.length - 1];
    const card = (file: DbFile, side: Side): JSX.Element => (
        <CompareCard
            file={file}
            side={side}
            rootPath={rootPath!}
            disabled={!active}
            focused={focus === side && pair.some((f) => f.id === file.id)}
            audible={
                (compareBothAudio || focus === side) &&
                audibleDuringInspect(side) &&
                pair.some((f) => f.id === file.id)
            }
            hudLifted={!!inspect}
            liftFade={liftFade}
            info={compareInfo}
            enter={enterOf(file)}
            rotateRef={rotates[side]}
            onFocus={() => setFocus(side)}
            onPick={() => handlePick(side)}
            isKing={king?.file.id === file.id}
            streak={king?.streak ?? 0}
            onUncrown={endKing}
        />
    );

    // A file view is up: the cards' top pieces are lifted above the player
    // flying past, fading out as Compare dims and back in on the way home.
    const liftFade = inspect
        ? { opacity: inspect.shown && !inspect.closing ? 0 : 1, ms: inspect.closing ? INSPECT_OUT_MS : INSPECT_MS }
        : null;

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
                <div className="absolute inset-y-0 left-0 flex" style={{ width: share, transition: slide("width") }}>
                    {card(a, "a")}
                </div>
                {midFile && (
                    <div
                        key="middle"
                        className="absolute inset-y-0 flex"
                        style={{
                            left: `${100 / 3}%`,
                            right: `${100 / 3}%`,
                            transform: midUp ? undefined : "translateY(101%)",
                            transition: slide("transform"),
                        }}
                    >
                        {card(midFile, "m")}
                    </div>
                )}
                <div className="absolute inset-y-0 right-0 flex" style={{ width: share, transition: slide("width") }}>
                    {card(b, "b")}
                </div>
                <div
                    className="pointer-events-none absolute inset-y-0 z-10 w-px bg-neutral-800"
                    style={{ left: share, transition: slide("left") }}
                />
                {midFile && (
                    <div
                        className="pointer-events-none absolute inset-y-0 z-10 w-px bg-neutral-800"
                        style={{ right: share, transition: slide("right") }}
                    />
                )}
                {/* The scale, on the line between them (the same one on both
                    lines of three; above the player flying past while a file
                    view is up). */}
                {compareInfo && showLibraryRank && (
                    <Liftable over={cardsRef} fade={liftFade}>
                        <RankScale
                            state={scale}
                            left={a.id}
                            right={three ? pair[1].id : midFile ? null : b.id}
                            style={{ left: share, transition: slide("left") }}
                        />
                        {midFile && (
                            <RankScale
                                state={scale}
                                left={three ? pair[1].id : null}
                                right={b.id}
                                style={{ left: `calc(100% - ${share})`, transition: slide("left") }}
                            />
                        )}
                    </Liftable>
                )}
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
                <div
                    className={`flex shrink-0 items-center ${king ? "opacity-40" : ""}`}
                    title={king ? "Two files while one is kept on screen" : "How many files at once (− / +)"}
                >
                    {([2, 3] as const).map((n) => (
                        <button
                            key={n}
                            disabled={!!king || (n === 2 ? compareCount === 2 && !three : compareCount === 3)}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => void changeCount(n)}
                            className={`${n === 2 ? "" : "order-3"} rounded px-1.5 py-0.5 text-neutral-400 enabled:cursor-pointer enabled:hover:bg-neutral-800 enabled:hover:text-neutral-100 disabled:text-neutral-700`}
                        >
                            {n === 2 ? "−" : "+"}
                        </button>
                    ))}
                    <span className="order-2 px-0.5 tabular-nums">{king ? 2 : compareCount} files</span>
                </div>
                <span className="ml-auto truncate">
                    {three ? "1 / 2 / 3" : "1 / 3"} focus, again pick · Space pick · K keep on screen · G file view · R rotate · X audio · H hide info · F full screen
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
    rotateRef,
    onFocus,
    onPick,
    isKing,
    streak,
    onUncrown,
    hudLifted,
    liftFade,
    enter,
    info,
}: {
    /** A file view is up over Compare: the player flies home when it
     *  comes back. */
    hudLifted: boolean;
    /** While a file view is up: the top pieces sit above the flying player
     *  (the lift box), at this opacity. */
    liftFade: { opacity: number; ms: number } | null;
    /** How its file comes in, if it's new (see enterRef). */
    enter: { from: "top" | "bottom"; ms: number } | null;
    /** Its labels show (H). */
    info: boolean;
    file: DbFile;
    side: Side;
    rootPath: string;
    disabled: boolean;
    focused: boolean;
    audible: boolean;
    /** Filled with this card's rotate-left (R on the focused side). */
    rotateRef: React.MutableRefObject<(() => void) | null>;
    onFocus: () => void;
    onPick: () => void;
    isKing: boolean;
    streak: number;
    onUncrown: () => void;
}): JSX.Element {
    const { rotateLeft } = useRotation(file);
    rotateRef.current = rotateLeft;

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
            focused={focused && !disabled}
            collection={file.path.includes("/") ? file.path.split("/")[0] : ""}
            info={info}
            isKing={isKing}
            streak={streak}
            onUncrown={onUncrown}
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
                    // Its player back from the file view: it flies home (not
                    // on an ordinary pick, where a file may change sides).
                    arriveMs={hudLifted ? INSPECT_OUT_MS : 0}
                    // Both sides of a new pair appear at once.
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
 * The top of a Compare card: the focus line, and (H) its collection, the
 * and the king's crown with its streak. No info bar: the
 * name and the rest are in the file view (G); K crowns, R turns.
 */
function CardTop({
    side,
    focused,
    collection,
    info,
    isKing,
    streak,
    onUncrown,
}: {
    focused: boolean;
    side: Side;
    /** The file's collection ("" = Unsorted). */
    collection: string;
    info: boolean;
    isKing: boolean;
    streak: number;
    onUncrown?: () => void;
}): JSX.Element {
    return (
        <div className="pointer-events-none absolute inset-0">
            {/* Focus marker: a thin line across the top of the focused side. */}
            <div
                className={`pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5 bg-white/80 transition-opacity duration-100 ${focused ? "opacity-100" : "opacity-0"}`}
            />
            {info && (
            <div
                // Outer corner on each side (the left one mirrored).
                className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center gap-1 px-2 pt-2 ${side === "a" ? "flex-row-reverse" : ""} ${side === "m" ? "justify-center" : "justify-end"}`}
            >
                {/* The king's crown, with its streak (wins in a row). */}
                {isKing && (
                    <button
                        className="pointer-events-auto flex items-center gap-1 rounded-md p-1.5 text-amber-300 drop-shadow transition-colors hover:text-amber-200"
                        title={streak > 0 ? `${streak} in a row. Stop keeping on screen (K)` : "Stop keeping on screen (K)"}
                        onClick={(e) => {
                            e.stopPropagation();
                            onUncrown?.();
                        }}
                    >
                        <CrownIcon className="h-4 w-4" />
                        {streak > 0 && <span className="text-xs font-medium tabular-nums">×{streak}</span>}
                    </button>
                )}
                <CollectionChip key={collection} path={collection} />
            </div>
            )}
        </div>
    );
}
