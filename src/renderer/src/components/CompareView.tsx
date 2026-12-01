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
import { usePlacement, PLACEMENT_GIVE_UP, PLACEMENT_MATCHES } from "@renderer/contexts/PlacementContext";
import { INSPECT_MS, INSPECT_OUT_MS, pictureRect, shownVideo } from "@renderer/lib/inspect";

async function preloadFile(rootPath: string, file: DbFile): Promise<void> {
    if (file.media_type === "video") return;
    preloadImage(toMediaUrl(rootPath, file.path, file.content_hash));
}

type Side = "a" | "b";

// After a new pair appears, ignore S this long so an extra keypress meant
// for the last round doesn't pick on the new one.
const PICK_LOCKOUT_MS = 175;
/** The transition setting is the whole of it: this share for the loser going
 *  grey while the ticks glide, the rest for the next pair coming in. */
const SHOW_SHARE = 0.7;
const LOSE_BLUR = 4;

// The info bar slides in when the cursor is within this many px of a card's top.

// Matchups remembered for undo (⌘Z): undoing a pick puts it back on screen.
const UNDO_LIMIT = 200;
/** Pairs remembered for replaying after an undo (see replayRef). */
const REPLAY_LIMIT = 5;

// Placement (main/placement.ts): the file being placed stays on its side
// while opponents are picked by binary search over the other side's pool.
interface PlacementState {
    file: DbFile;
    side: Side;
    /** Opponents already faced, so the search doesn't repeat them. */
    recent: number[];
    /** The session it belongs to; a different session starts over. */
    key: string;
    /** Comparison count it had when its placement started… */
    startCount: number;
    /** …and whether it was unsettled then (it ends on settling). */
    unsettled: boolean;
    /** A collection's: matches each file has had in this session. */
    played: Record<number, number>;
}

/** One file's placement: settled, or all its matches had. */
const placementDone = (st: PlacementState): boolean =>
    st.file.comparison_count - st.startCount >= PLACEMENT_MATCHES || (st.unsettled && !!st.file.settled);

interface UndoEntry {
    pair: [DbFile, DbFile];
    /** Who won it (to tell whether a re-pick after undo went the same way). */
    winnerId: number;
    focus: Side;
    king: KingState | null;
    recentChallengers: number[];
    placement: PlacementState | null;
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
    const [pair, setPair] = useState<[DbFile, DbFile] | null>(null);
    const [loading, setLoading] = useState(true);
    const [comparing, setComparing] = useState(false);
    // Always one side focused: it has sound and gets V / Q / E (Tab switches).
    // Starts on the left, then follows whichever side won the last round.
    const [focus, setFocus] = useState<Side>("a");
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
        const f = pairRef.current?.[side === "a" ? 0 : 1];
        return f ? document.querySelector(playerSelector(mediaScope, f.id)) : null;
    };
    const sideVideo = (side: Side): HTMLVideoElement | null => shownVideo(sideRoot(side));
    const openInspect = useCallback((side: Side) => {
        const p = pairRef.current;
        if (!p || inspectRef.current) return;
        setInspect({ file: side === "a" ? p[0] : p[1], side, closing: false, shown: false });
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
        if (resumeOtherSide.current) {
            sideVideo(resumeOtherSide.current)?.play().catch(() => {});
            resumeOtherSide.current = null;
        }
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
    // Nothing moves behind the file view: the other side's video pauses as
    // Compare dims, and picks up again on closing if it was playing.
    const resumeOtherSide = useRef<Side | null>(null);
    const onInspectShown = useCallback(() => {
        const i = inspectRef.current;
        if (!i || i.shown) return;
        const otherVideo = sideVideo(i.side === "a" ? "b" : "a");
        resumeOtherSide.current = otherVideo && !otherVideo.paused ? (i.side === "a" ? "b" : "a") : null;
        otherVideo?.pause();
        // Marked at once: a second call (development's strict mode runs it
        // twice) would find the other side paused and forget it was playing.
        inspectRef.current = { ...i, shown: true };
        setInspect((s) => (s && !s.shown ? { ...s, shown: true } : s));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Landed back (or faded out): the file view goes.
    const onInspectClosed = useCallback(() => {
        if (resumeOtherSide.current) {
            sideVideo(resumeOtherSide.current)?.play().catch(() => {});
            resumeOtherSide.current = null;
        }
        inspectRef.current = null;
        setInspect(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const undoStackRef = useRef<UndoEntry[]>([]);
    // What a delete took away, by the deleted file: the matchup on screen
    // (if the file was in it) as it was, with the focus, the crown and
    // placement, and the undo list before the delete dropped its pairs.
    // Undoing that delete (here or in any view) puts them back.
    type LostToDelete = {
        n: number;
        pair: [DbFile, DbFile] | null;
        focus: Side;
        king: KingState | null;
        recentChallengers: number[];
        placement: PlacementState | null;
        undoStack: UndoEntry[];
    };
    const lostRef = useRef(new Map<number, LostToDelete>());
    const lostCount = useRef(0);
    const pairShownAtRef = useRef(0);
    // Each card's rotate-left, for R on the focused side.
    const rotateA = useRef<(() => void) | null>(null);
    const rotateB = useRef<(() => void) | null>(null);

    const { activeFilter, activeFilterKey: tagKey } = useTags();
    const {
        compareBothAudio,
        toggleCompareBothAudio,
        compareUnsettled,
        toggleCompareUnsettled,
        compareTransition,
        compareInfo,
        toggleCompareInfo,
        showLibraryRank,
    } = useSettings();
    const transitionMs = useRef(compareTransition);
    transitionMs.current = compareTransition;
    // Read by loadPair, so flipping it only changes the next pair.
    const unsettledRef = useRef(compareUnsettled);
    unsettledRef.current = compareUnsettled;
    const { setStatus, resetStatus } = useStatus();
    // Placement runs only as a session: a collection's new files, or one
    // file, against the whole library (see the placement branch in loadPair).
    const { session, endSession, bump } = usePlacement();
    const placementRef = useRef<PlacementState | null>(null);
    // Mirrors placementRef for rendering (badge, banner).
    const [placing, setPlacing] = useState<PlacementState | null>(null);
    const [placementLeft, setPlacementLeft] = useState<number | null>(null);
    // Status messages from Compare: a new one cancels the previous one's
    // timer, so an older message's reset can't wipe a newer message.
    const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const flashStatus = (message: string, ms: number) => {
        if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
        setStatus(message);
        statusTimerRef.current = setTimeout(resetStatus, ms);
    };
    const setPlacement = (st: PlacementState | null) => {
        placementRef.current = st;
        setPlacing(st);
    };
    const { rootPath, folderPrefixes } = useFolders();
    // Both sides draw from the sidebar's ticked collections (the shared
    // selection). Kept per side because a king's challengers, refits and
    // placement still think in sides.
    const laneKey = JSON.stringify({ a: folderPrefixes, b: folderPrefixes });

    // Next pair, fetched + preloaded in the background. Tagged with the filter
    // state it was fetched under so it's discarded if filters change.
    const prefetchedRef = useRef<{
        key: string;
        pair: [DbFile, DbFile];
    } | null>(null);

    // ── Replaying after an undo ─────────────────────────────────────────────
    // Undoing a pick brings its pair back; the pair that was on screen goes
    // to the front of this list (the last REPLAY_LIMIT, sides kept). Picking
    // again, or redoing, shows those pairs again in order instead of new
    // ones. In King of the Hill and placement the next pair depends on who
    // won, so a different result drops the list (the king or the file being
    // placed no longer matches). So does a different selection or filter.
    type ReplayEntry = {
        pair: [DbFile, DbFile];
        kingId: number | null;
        placingId: number | null;
        scope: string;
    };
    const replayRef = useRef<ReplayEntry[]>([]);
    /** Who won each undone pick, by pair. */
    const undoneWinnersRef = useRef<Map<string, number>>(new Map());
    const scopeRef = useRef("");
    scopeRef.current = `${laneKey}|${tagKey}`;
    const pairKey = (p: [DbFile, DbFile]) => [p[0].id, p[1].id].sort((x, y) => x - y).join("-");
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

    const loadPair = useCallback(
        async (
            k: KingState | null = kingRef.current,
            // Filters changed with this pair on screen: keep whichever sides
            // still fit and replace only the rest.
            refit?: [DbFile, DbFile],
        ) => {
            const lanes: Record<Side, string[] | null> = JSON.parse(laneKey);
            const filterKey = JSON.stringify([
                laneKey,
                tagKey,
                rootPath,
                k?.file.id ?? null,
                unsettledRef.current,
            ]);

            // Folders per side; tags apply to both.
            const laneFilter = (side: Side): PoolFilter => ({
                folderPrefixes: lanes[side],
                filter: activeFilter,
            });

            const fetchNext = async (onScreen: [DbFile, DbFile] | null): Promise<[DbFile, DbFile] | null> => {
                const options = {
                    unsettled: unsettledRef.current,
                    avoid: onScreen?.map((f) => f.id) ?? [],
                };
                if (!k) return window.api.getPair(lanes.a, activeFilter, options);
                // Challengers come from the lane opposite the king.
                const pool = laneFilter(k.side === "a" ? "b" : "a");
                const challenger = await window.api.getChallenger(
                    k.file.id,
                    pool.folderPrefixes,
                    pool.filter,
                    recentChallengersRef.current,
                    options,
                );
                if (!challenger) return null;
                return k.side === "a"
                    ? [k.file, challenger]
                    : [challenger, k.file];
            };

            // ── Placement session (Browse's "Place N unsettled", or one file's
            // Place button). The file being placed stays on the left, against
            // the whole library. (A king, crowned by hand, takes priority.)
            if (!k && session) {
                const key =
                    session.kind === "folder"
                        ? `folder:${session.folder}`
                        : `file:${session.file.id}`;
                let st = placementRef.current?.key === key ? placementRef.current : null;
                let done = false;
                let left = 0;

                if (session.kind === "file") {
                    // From wherever it stands now.
                    if (!st) {
                        st = {
                            file: session.file,
                            side: "a",
                            recent: [],
                            key,
                            startCount: session.file.comparison_count,
                            unsettled: !session.file.settled,
                            played: {},
                        };
                    }
                    done = placementDone(st);
                } else {
                    // The collection's files take turns.
                    const played = st?.played ?? {};
                    const givenUp = Object.keys(played)
                        .map(Number)
                        .filter((id) => played[id] >= PLACEMENT_GIVE_UP);
                    const file = await window.api.getPlacementCandidate(session.folder, givenUp);
                    st = file && {
                        file,
                        side: "a",
                        recent: st?.recent ?? [],
                        key,
                        startCount: file.comparison_count,
                        unsettled: true,
                        played,
                    };
                    left = await window.api.countPlacementCandidates(session.folder);
                    setPlacementLeft(left);
                }

                const opponent =
                    st && !done ? await window.api.getPlacementOpponent(st.file.id, st.recent) : null;
                if (st && opponent) {
                    setPlacement(st);
                    prefetchedRef.current = null;
                    setPair([st.file, opponent]);
                    setLoading(false);
                    return;
                }

                // Finished (or nothing to do): back where it was started.
                setPlacement(null);
                endSession();
                setView(session.returnTo);
                if (session.kind === "folder") {
                    const n = Math.max(0, session.total - left);
                    flashStatus(
                        n > 0
                            ? `Settled ${n} file${n === 1 ? "" : "s"} in ${session.folder}`
                            : `Nothing left to place in ${session.folder}`,
                        3000,
                    );
                } else if (!done) {
                    flashStatus("Nothing else in the library to compare it with", 3000);
                }
                // A finished file's "Placed … at #n" was shown by its last pick.
                return;
            }

            const prefetched = prefetchedRef.current;
            prefetchedRef.current = null;

            let result: [DbFile, DbFile] | null;
            if (refit) {
                result = await window.api.refitPair(
                    [refit[0].id, refit[1].id],
                    laneFilter("a"),
                    laneFilter("b"),
                    k?.side ?? null,
                    recentChallengersRef.current,
                    unsettledRef.current,
                );
            } else if (prefetched && prefetched.key === filterKey) {
                result = prefetched.pair;
                // Use the king's latest score, not the one from prefetch time.
                if (k) {
                    result =
                        k.side === "a"
                            ? [k.file, result[1]]
                            : [result[0], k.file];
                }
            } else {
                setLoading(true);
                result = await fetchNext(pairRef.current);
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
                    ...recentChallengersRef.current.filter(
                        (id) => id !== challenger.id,
                    ),
                ].slice(0, 10);
            }

            setPair(result);
            setLoading(false);

            fetchNext(result).then((next) => {
                if (!next) return;
                // Don't queue up the exact pair we're showing right now.
                const showing = result ? [result[0].id, result[1].id] : [];
                if (
                    showing.includes(next[0].id) &&
                    showing.includes(next[1].id)
                ) {
                    return;
                }
                prefetchedRef.current = { key: filterKey, pair: next };
                preloadFile(rootPath!, next[0]);
                preloadFile(rootPath!, next[1]);
            });
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [laneKey, rootPath, tagKey, activeFilter, endKing, session],
    );

    // Starting a session from Browse: placement takes over (a king would
    // otherwise hold the screen).
    useEffect(() => {
        if (!session) return;
        endKing();
        kingRef.current = null;
        setPlacement(null);
        // Started from a file opened here: show the matches, not the file.
        inspectRef.current = null;
        setInspect(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [session]);

    // Filters changed (or first load). With a pair already up from the same
    // library, refit it so only sides that no longer fit get swapped.
    // A file edited in place (e.g. rotated in the single file view) shows
    // its new version here too: same record, new content hash.
    const replaceFile = useCallback(
        (file: DbFile) => {
            const swap = (f: DbFile): DbFile => (f.id === file.id ? file : f);
            setPair((p) => (p ? [swap(p[0]), swap(p[1])] : p));
            if (kingRef.current?.file.id === file.id) {
                const k = { ...kingRef.current, file };
                kingRef.current = k;
                setKing(k);
            }
            setInspectedFile(swap);
            const st = placementRef.current;
            if (st?.file.id === file.id) setPlacement({ ...st, file });
            undoStackRef.current = undoStackRef.current.map((e) => ({
                ...e,
                pair: [swap(e.pair[0]), swap(e.pair[1])],
                king:
                    e.king?.file.id === file.id ? { ...e.king, file } : e.king,
            }));
            const pre = prefetchedRef.current;
            if (pre) pre.pair = [swap(pre.pair[0]), swap(pre.pair[1])];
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
    useEffect(() => lostRef.current.clear(), [rootPath]);
    pairRef.current = pair;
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
                undoStackRef.current.flatMap((e) => e.pair).find(gone) ??
                (placementRef.current && gone(placementRef.current.file) ? placementRef.current.file : undefined);
            if (goneFile) {
                lostRef.current.set(goneFile.id, {
                    n: ++lostCount.current,
                    pair: onScreen,
                    focus: focusRef.current,
                    king: kingRef.current,
                    recentChallengers: recentChallengersRef.current,
                    placement: placementRef.current,
                    undoStack: undoStackRef.current,
                });
            }
            const pre = prefetchedRef.current;
            if (pre && pre.pair.some(gone)) prefetchedRef.current = null;
            // Undoing would bring the deleted file back on screen.
            undoStackRef.current = undoStackRef.current.filter(
                (e) => !e.pair.some(gone),
            );
            // Its file deleted: the file view fades out (nothing to go back to).
            if (inspectRef.current && gone(inspectRef.current.file)) closeInspect();
            if (placementRef.current && gone(placementRef.current.file)) {
                setPlacement(null);
            }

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
                const movePair = (p: [DbFile, DbFile]): [DbFile, DbFile] => [
                    move(p[0]),
                    move(p[1]),
                ];
                setPair((p) => (p ? movePair(p) : p));
                setInspectedFile(move);
                const pre = prefetchedRef.current;
                if (pre) pre.pair = movePair(pre.pair);
                undoStackRef.current = undoStackRef.current.map((e) => ({
                    ...e,
                    pair: movePair(e.pair),
                    king: e.king ? { ...e.king, file: move(e.king.file) } : e.king,
                }));
                const st = placementRef.current;
                if (st && st.file.path === oldRelativePath) {
                    setPlacement({ ...st, file: move(st.file) });
                }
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
        if (pair?.some((f) => f.id === king.file.id)) return;
        loadPair(king);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [king?.file.id]);

    useEffect(() => {
        pairShownAtRef.current = performance.now();
    }, [pair]);

    /** After `picked` was decided (a re-pick or a redo): shows the next
     *  remembered pair, if it still fits. False: load a new pair as usual. */
    const playReplay = async (picked: [DbFile, DbFile], winnerId: number): Promise<boolean> => {
        if (replayRef.current.length === 0) return false;
        const expected = undoneWinnersRef.current.get(pairKey(picked));
        undoneWinnersRef.current.delete(pairKey(picked));
        // Only a pair that was undone leads into the remembered ones; in
        // King of the Hill and placement, only if it went the same way.
        const dependsOnResult = kingRef.current != null || placementRef.current != null;
        if (expected === undefined || (dependsOnResult && expected !== winnerId)) {
            dropReplay();
            return false;
        }
        while (replayRef.current.length > 0) {
            const e = replayRef.current.shift()!;
            if (
                e.scope !== scopeRef.current ||
                e.kingId !== (kingRef.current?.file.id ?? null) ||
                e.placingId !== (placementRef.current?.file.id ?? null)
            ) {
                dropReplay();
                return false;
            }
            // Fresh copies (scores changed); skip a pair with a file gone.
            const rows = await window.api.getFilesByIds(e.pair.map((f) => f.id));
            const byId = new Map(rows.map((f) => [f.id, f]));
            const a = byId.get(e.pair[0].id);
            const b = byId.get(e.pair[1].id);
            if (!a || !b || a.status !== "active" || b.status !== "active") continue;
            const k = kingRef.current;
            if (k) {
                const challenger = k.side === "a" ? b : a;
                recentChallengersRef.current = [
                    challenger.id,
                    ...recentChallengersRef.current.filter((id) => id !== challenger.id),
                ].slice(0, 10);
            }
            setPair([a, b]);
            setLoading(false);
            if (replayRef.current.length === 0) undoneWinnersRef.current.clear();
            return true;
        }
        dropReplay();
        return false;
    };

    // ── Showing a pick ──────────────────────────────────────────────────────
    // The loser goes grey and blurred (a video stops) while the ticks glide; the
    // winner stays as it is, until the next pair pushes both out. Any key cuts it short (see below).
    const undoneRef = useRef(false);
    const scale = useRankScale(pair, compareInfo && showLibraryRank, compareTransition * SHOW_SHARE, compareTransition * (1 - SHOW_SHARE), undoneRef);
    const [losing, setLosing] = useState<Side | null>(null);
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
        while (faded.current.length > 4) faded.current.shift();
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
    const showPick = (loserSide: Side): Promise<void> => {
        const ms = transitionMs.current * SHOW_SHARE;
        const el = sideRoot(loserSide) as HTMLElement | null;
        const loser = pairRef.current?.[loserSide === "a" ? 0 : 1];
        if (ms <= 0 || !activeRef.current || !loser) return Promise.resolve();
        focusNext.current = null;
        setLosing(loserSide);
        let endStop: (() => void) | null = null;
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
                    { filter: "grayscale(0) brightness(1) blur(0px)", clipPath },
                    { filter: `grayscale(0.9) brightness(0.6) blur(${LOSE_BLUR}px)`, clipPath },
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
                for (const s of faded.current) if (s.fileId === loser.id) s.anim.finish();
                resolve();
            };
            const timer = setTimeout(done, ms);
            cutRef.current = done;
        });
    };
    useEffect(() => {
        if (!active) cutRef.current?.();
    }, [active]);
    // Meanwhile: any key goes straight to the next pair. 1 / 3 also focus a
    // side there; the keys that would act on the pair going away only skip.
    useEffect(() => {
        if (!losing) return;
        const onKey = (e: KeyboardEvent) => {
            if (!cutRef.current || isTyping()) return;
            if (["Meta", "Control", "Alt", "Shift"].includes(e.key) || e.repeat) return;
            cutRef.current();
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.code === "Digit1" || e.code === "Digit3") focusNext.current = e.code === "Digit1" ? "a" : "b";
            else if (!["Space", "Digit2", "ArrowDown", "KeyG", "KeyK", "KeyR"].includes(e.code)) return;
            e.preventDefault();
            e.stopImmediatePropagation();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [losing]);
    /** The pick under way (an undo waits for it). */
    const pickDone = useRef<Promise<unknown>>(Promise.resolve());

    const doPick = useCallback(
        async (winnerSide: Side) => {
            if (comparing || !pair) return;
            const winner = winnerSide === "a" ? pair[0] : pair[1];
            const loser = winnerSide === "a" ? pair[1] : pair[0];
            setComparing(true);
            scale.picking = transitionMs.current > 0;
            const loserSide: Side = winnerSide === "a" ? "b" : "a";
            const kingBefore = kingRef.current;
            const recentBefore = recentChallengersRef.current;
            const placementBefore = placementRef.current;
            const pushUndo = () => {
                undoStackRef.current = [
                    ...undoStackRef.current,
                    {
                        pair,
                        winnerId: winner.id,
                        focus,
                        king: kingBefore,
                        recentChallengers: recentBefore,
                        placement: placementBefore,
                    },
                ].slice(-UNDO_LIMIT);
            };

            // A placement match: a pick like any other.
            const st = placementRef.current;
            if (st && !kingBefore && pair.some((f) => f.id === st.file.id)) {
                const opponent = pair.find((f) => f.id !== st.file.id)!;
                const res = await window.api.recordPlacement(
                    st.file.id,
                    opponent.id,
                    winner.id === st.file.id,
                );
                if (res) {
                    pushUndo();
                    const placed = res.winner.id === st.file.id ? res.winner : res.loser;
                    setPlacement({
                        ...st,
                        file: placed,
                        played: { ...st.played, [placed.id]: (st.played[placed.id] ?? 0) + 1 },
                        recent: [opponent.id, ...st.recent].slice(0, 30),
                    });
                    const ended = session?.kind === "folder" ? !!placed.settled : placementDone({ ...st, file: placed });
                    if (ended) {
                        const rank =
                            res.winner.id === placed.id
                                ? res.winnerRank.after
                                : res.loserRank.after;
                        flashStatus(`Placed ${placed.filename} at #${rank}`, 2500);
                    }
                    bump();
                }
                if (res) {
                    await showPick(loserSide);
                    enterNext();
                }
                if (!(await playReplay(pair, winner.id))) await loadPair(null);
                setFocus(focusNext.current ?? winnerSide);
                focusNext.current = null;
                setLosing(null);
                setComparing(false);
                return;
            }

            const res = await window.api.recordComparison(winner.id, loser.id);
            if (res) pushUndo();

            let nextKing = kingRef.current;
            if (res && nextKing) {
                if (winner.id === nextKing.file.id) {
                    nextKing = {
                        ...nextKing,
                        file: res.winner,
                        streak: nextKing.streak + 1,
                    };
                } else if (loser.id === nextKing.file.id) {
                    // The old king shouldn't come straight back as challenger.
                    recentChallengersRef.current = [
                        nextKing.file.id,
                        ...recentChallengersRef.current,
                    ].slice(0, 10);
                    nextKing = {
                        file: res.winner,
                        streak: 1,
                        side: winnerSide,
                    };
                }
                kingRef.current = nextKing;
                setKing(nextKing);
            }

            if (res) {
                await showPick(loserSide);
                enterNext();
            }
            if (!(res && (await playReplay(pair, winner.id)))) await loadPair(nextKing);
            setFocus(focusNext.current ?? winnerSide);
            focusNext.current = null;
            setLosing(null);
            setComparing(false);
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [comparing, pair, focus, loadPair, setKing, bump, session],
    );
    const handlePick = useCallback(
        (winnerSide: Side) => {
            // A click on a picture meanwhile skips, like a key.
            if (cutRef.current) return cutRef.current();
            if (!comparing) pickDone.current = doPick(winnerSide).catch((err) => console.error("Pick failed:", err));
        },
        [comparing, doPick],
    );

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
                const a = byId.get(withPair.pair[0].id);
                const b = byId.get(withPair.pair[1].id);
                if (!a || !b || a.status !== "active" || b.status !== "active") return;
                const restored: [DbFile, DbFile] = [a, b];
                prefetchedRef.current = null;
                // The pair that replaced it goes to the front of the replay,
                // as after undoing a pick.
                const now = pairRef.current;
                if (now && pairKey(now) !== pairKey(restored)) {
                    replayRef.current = [
                        {
                            pair: now,
                            kingId: kingRef.current?.file.id ?? null,
                            placingId: placementRef.current?.file.id ?? null,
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
                const p = withPair.placement;
                const placedFile = p ? restored.find((f) => f.id === p.file.id) : undefined;
                setPlacement(p && placedFile ? { ...p, file: placedFile } : p);
                if (p) bump();
                setFocus(withPair.focus);
                setPair(restored);
                return;
            }
            const ids =
                meta?.kind === "compare"
                    ? [meta.winnerId, meta.loserId]
                    : meta?.kind === "placement"
                      ? [meta.placingId, meta.opponentId]
                      : null;
            const samePair = (p: [DbFile, DbFile] | null | undefined) =>
                !!p && !!ids && p.some((f) => f.id === ids[0]) && p.some((f) => f.id === ids[1]);

            if (ids && !applied.error && applied.direction === "undo") {
                const stack = undoStackRef.current;
                let i = stack.length - 1;
                while (i >= 0 && !samePair(stack[i].pair)) i--;
                const entry = i >= 0 ? stack[i] : null;
                if (entry) undoStackRef.current = stack.slice(0, i);
                const order = entry ? entry.pair.map((f) => f.id) : ids;
                const rows = await window.api.getFilesByIds(order);
                const byId = new Map(rows.map((f) => [f.id, f]));
                const a = byId.get(order[0]);
                const b = byId.get(order[1]);
                if (!a || !b) return;
                const restored: [DbFile, DbFile] = [a, b];
                prefetchedRef.current = null;
                // The pair on screen goes to the front of the replay, as it
                // was shown (the king / placement as they are now).
                const onScreen = pairRef.current;
                if (onScreen && pairKey(onScreen) !== pairKey(restored)) {
                    replayRef.current = [
                        {
                            pair: onScreen,
                            kingId: kingRef.current?.file.id ?? null,
                            placingId: placementRef.current?.file.id ?? null,
                            scope: scopeRef.current,
                        },
                        ...replayRef.current,
                    ].slice(0, REPLAY_LIMIT);
                }
                const undoneWinner =
                    entry?.winnerId ?? (meta?.kind === "compare" ? meta.winnerId : undefined);
                if (undoneWinner !== undefined) undoneWinnersRef.current.set(pairKey(restored), undoneWinner);
                if (entry) {
                    let k = entry.king;
                    if (k) {
                        const kingFile = restored.find((f) => f.id === k!.file.id);
                        if (kingFile) k = { ...k, file: kingFile };
                    }
                    recentChallengersRef.current = entry.recentChallengers;
                    kingRef.current = k;
                    setKing(k);
                    const p = entry.placement;
                    const placedFile = p ? restored.find((f) => f.id === p.file.id) : undefined;
                    setPlacement(p && placedFile ? { ...p, file: placedFile } : p);
                    if (p) bump();
                    setFocus(entry.focus);
                }
                undoneRef.current = true;
                setPair(restored);
                return;
            }

            const current = pairRef.current;
            if (ids && !applied.error && applied.direction === "redo" && samePair(current)) {
                // A redone pick (not placement: its progress isn't redone here)
                // moves on like picking it again: the king as after that
                // pick, then the remembered next pair if there is one.
                if (meta?.kind === "compare" && current) {
                    const rows = await window.api.getFilesByIds([meta.winnerId]);
                    const winnerFile = rows[0];
                    const kingBefore = kingRef.current;
                    undoStackRef.current = [
                        ...undoStackRef.current,
                        {
                            pair: current,
                            winnerId: meta.winnerId,
                            focus: (current[0].id === meta.winnerId ? "a" : "b") as Side,
                            king: kingBefore,
                            recentChallengers: recentChallengersRef.current,
                            placement: placementRef.current,
                        },
                    ].slice(-UNDO_LIMIT);
                    if (kingBefore && winnerFile) {
                        let next = kingBefore;
                        if (meta.winnerId === kingBefore.file.id) {
                            next = { ...kingBefore, file: winnerFile, streak: kingBefore.streak + 1 };
                        } else if (meta.loserId === kingBefore.file.id) {
                            recentChallengersRef.current = [
                                kingBefore.file.id,
                                ...recentChallengersRef.current,
                            ].slice(0, 10);
                            next = {
                                file: winnerFile,
                                streak: 1,
                                side: (current[0].id === meta.winnerId ? "a" : "b") as Side,
                            };
                        }
                        kingRef.current = next;
                        setKing(next);
                    }
                    if (await playReplayRef.current(current, meta.winnerId)) return;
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
                p && p[0].id === current[0].id && p[1].id === current[1].id
                    ? [byId.get(p[0].id) ?? p[0], byId.get(p[1].id) ?? p[1]]
                    : p,
            );
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [setKing, bump]);

    // 2 / ↓: the focused side wins.
    const submit = useCallback(() => {
        if (comparing || !pair) return;
        if (performance.now() - pairShownAtRef.current < PICK_LOCKOUT_MS)
            return;
        handlePick(focus);
    }, [comparing, pair, focus, handlePick]);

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
                case "Digit3":
                    // 1 / 3: the left / right side.
                    e.preventDefault();
                    if (e.repeat) return;
                    setFocus(e.code === "Digit1" ? "a" : "b");
                    break;
                // Space: the action key, picking (same as 2 / ↓).
                case "Space":
                case "Digit2":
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
                            ? "Audio: focused side only"
                            : "Audio: both sides",
                        2000,
                    );
                    break;
                case "KeyR":
                    // Rotate the focused side left.
                    e.preventDefault();
                    if (e.repeat) return;
                    (focus === "a" ? rotateA : rotateB).current?.();
                    break;
                case "KeyK": {
                    // Crown the focused side, or uncrown it if it's king.
                    e.preventDefault();
                    if (e.repeat || !pair) return;
                    const file = focus === "a" ? pair[0] : pair[1];
                    if (king?.file.id === file.id) endKing();
                    else crown(file, focus);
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

    const [a, b] = pair;

    // A file view is up: the cards' top pieces are lifted above the player
    // flying past, fading out as Compare dims and back in on the way home.
    const liftFade = inspect
        ? { opacity: inspect.shown && !inspect.closing ? 0 : 1, ms: inspect.closing ? INSPECT_OUT_MS : INSPECT_MS }
        : null;

    // "Placing 3/10" on the file being placed (hidden while a king holds).
    const placingLabel = (f: DbFile): string | undefined =>
        placing && !king && placing.file.id === f.id
            ? session?.kind === "folder"
                ? "Placing"
                : `Placing ${Math.min(placing.file.comparison_count - placing.startCount + 1, PLACEMENT_MATCHES)}/${PLACEMENT_MATCHES}`
            : undefined;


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
            {session && (
                <div className="pointer-events-none absolute inset-x-0 bottom-10 z-50 flex justify-center">
                    <div className="pointer-events-auto flex items-center gap-3 rounded-full bg-black/70 px-3 py-1 text-xs text-white/80 shadow">
                        {session.kind === "folder" ? (
                            <span>
                                Placing files in{" "}
                                <span className="text-white">{session.folder}</span>
                                {placementLeft != null && ` · ${placementLeft} left`}
                            </span>
                        ) : (
                            <span>
                                Placing{" "}
                                <span className="text-white">{session.file.filename}</span>
                            </span>
                        )}
                        <button
                            onClick={() => {
                                const back = session.returnTo;
                                endSession();
                                setPlacement(null);
                                setView(back);
                            }}
                            className="rounded-full bg-white/10 px-2 py-0.5 text-white/80 hover:bg-white/20 hover:text-white transition-colors"
                        >
                            Stop
                        </button>
                    </div>
                </div>
            )}
            <div ref={cardsRef} className="relative flex flex-1 min-h-0 overflow-hidden bg-black">
                    <CompareCard
                        file={a}
                        side="a"
                        rootPath={rootPath!}
                        disabled={!active}
                        focused={focus === "a"}
                        audible={(compareBothAudio || focus === "a") && audibleDuringInspect("a")}
                        hudLifted={!!inspect}
                        liftFade={liftFade}
                        info={compareInfo}
                        going={losing === "a"}
                        enter={enterOf(a)}
                        rotateRef={rotateA}
                        onFocus={() => setFocus("a")}
                        onPick={() => handlePick("a")}
                        isKing={king?.file.id === a.id}
                        placingLabel={placingLabel(a)}
                        streak={king?.streak ?? 0}
                        onUncrown={endKing}
                    />
                    <div className="w-px shrink-0 bg-neutral-800" />
                    <CompareCard
                        file={b}
                        side="b"
                        rootPath={rootPath!}
                        disabled={!active}
                        focused={focus === "b"}
                        audible={(compareBothAudio || focus === "b") && audibleDuringInspect("b")}
                        hudLifted={!!inspect}
                        liftFade={liftFade}
                        info={compareInfo}
                        going={losing === "b"}
                        enter={enterOf(b)}
                        rotateRef={rotateB}
                        onFocus={() => setFocus("b")}
                        onPick={() => handlePick("b")}
                        isKing={king?.file.id === b.id}
                        placingLabel={placingLabel(b)}
                        streak={king?.streak ?? 0}
                        onUncrown={endKing}
                    />
                    {/* The scale, on the line between them (above the player
                        flying past while a file view is up). */}
                    {compareInfo && showLibraryRank && (
                        <Liftable over={cardsRef} fade={liftFade}>
                            <RankScale state={scale} />
                        </Liftable>
                    )}
            </div>
            {/* The strip: what Compare shows, and the keys (as in Pass). */}
            <div className="flex h-[30px] shrink-0 items-center gap-3 border-t border-neutral-800 bg-neutral-950 px-3 text-[11px] text-neutral-500">
                <button
                    aria-pressed={compareUnsettled}
                    title="An unsettled file in every pair, against a settled one (from another collection, if it can)"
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
                <span className="ml-auto truncate">
                    1 / 3 side · Space pick · K keep on screen · G file view · R rotate · X audio · H hide info · F full screen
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
    placingLabel,
    streak,
    onUncrown,
    hudLifted,
    liftFade,
    enter,
    info,
    going,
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
    /** It lost and is going grey: its labels dim with it. */
    going: boolean;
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
    /** Shown while this file is going through placement matches. */
    placingLabel?: string;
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
            going={going}
            placingLabel={placingLabel}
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
 * placing label, and the king's crown with its streak. No info bar: the
 * name and the rest are in the file view (G); K crowns, R turns.
 */
function CardTop({
    side,
    focused,
    collection,
    info,
    going,
    placingLabel,
    isKing,
    streak,
    onUncrown,
}: {
    focused: boolean;
    side: Side;
    /** The file's collection ("" = Unsorted). */
    collection: string;
    info: boolean;
    going: boolean;
    placingLabel?: string;
    isKing: boolean;
    streak: number;
    onUncrown?: () => void;
}): JSX.Element {
    return (
        <div className="pointer-events-none absolute inset-0">
            {/* Focus marker: a thin line across the top of the focused side. */}
            <div
                className={`pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5 bg-white/80 transition-opacity duration-100 ${focused && !going ? "opacity-100" : "opacity-0"}`}
            />
            {info && (
            <div
                // Outer corner on each side (the left one mirrored).
                className={`pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-end gap-1 px-2 pt-2 ${side === "a" ? "flex-row-reverse" : ""}`}
                style={{ opacity: going ? 0.4 : 1, transition: going ? "opacity 120ms ease-out" : "none" }}
            >
                {placingLabel && (
                    <span
                        className="pointer-events-auto mr-1 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white/80 drop-shadow"
                        title="Up against the rest of the library until its score settles"
                    >
                        {placingLabel}
                    </span>
                )}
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
