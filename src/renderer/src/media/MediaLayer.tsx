// The media layer: one player per file in each view (Browse, Compare,
// Sweep, Pass… see MediaScope), owned here (app level) instead of by the
// views, and moved between places in that view instead of copied. A view in
// the background keeps its own player, and never takes the one on screen.
//
// A view renders a <MediaSpot file=…/>: a box saying "this file goes here".
// The file's player sits inside that box, like any part of the view: it moves,
// is cut off and stacks with the view by itself. Several spots may claim the
// same file (a Compare card, then the file view opening on it): the newest
// claim gets the player; when it lets go, the player goes back to the one
// before. A spot without the player is just an empty box.
//
// Each player is rendered (a React portal) into a box of its own, and that
// box is what moves: from one spot into another in one go, which keeps a
// video playing (it's never out of the page, so it never pauses or reloads).
// Only while flying between spots, or fading out after its spot went, does
// the box float above the app (the float container).
//
// The view's own pieces on the media (Compare's focus line, rank, the file
// view's Back) are just the view's, laid after the spot so they sit above it.
// When a spot changes file, the old player stays on top until the new one
// has something to show, so a swap never passes through black.
// A file deleted (in the app or outside it): its player fades out where it
// is (GONE_MS), not going back to any other claim; spots still naming it
// show nothing for it until they move on.

import {
    createContext,
    memo,
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type MutableRefObject,
    type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { DbFile } from "@renderer/shared/types/types";
import { MediaPlayer, type MediaControls } from "@renderer/components/MediaPlayer";
import { useFolders } from "@renderer/contexts/FolderContext";
import { steadied } from "./steady";
import { INSPECT_EASE, INSPECT_OUT_MS, LANDING_PAD_MS, flightCss, flyTo, pictureRect } from "@renderer/lib/inspect";

/** How a spot wants the player to behave while it has it. */
export interface SpotPlayer {
    muted?: boolean;
    disabled?: boolean;
    clickToPauseEnabled?: boolean;
    keyboardEnabled?: boolean;
    controlsRef?: MutableRefObject<MediaControls | null>;
    onClick?: () => void;
    onMouseMove?: (e: React.MouseEvent<HTMLDivElement>) => void;
    onMouseLeave?: () => void;
    onMouseEnter?: () => void;
    onContextMenu?: (e: React.MouseEvent) => void;
    onReady?: () => void;
    rotation?: number;
    /** The crop drawn; undefined: the file's own, null: none (Edit mode). */
    crop?: string | null;
    seeThrough?: boolean;
    barFitsPicture?: boolean;
    /** Extra classes on the player's box (e.g. the tag pointer hiding the cursor). */
    className?: string;
    /** The focused media of its view: answers the playback keys and shows
     *  its bar (see MediaPlayer). */
    focused?: boolean;
    /** The media's own shape (width / height, unturned), once loaded. */
    onAspect?: (aspect: number) => void;
    /** The file's thumbnail, shown as the player's own loading picture
     *  (a video's poster; sharp for a picture) until it has its own. */
    posterUrl?: string;
    /** Never takes the mouse (a hover zoom: the mouse is on its tile). */
    inert?: boolean;
    /** A video starts here (seconds). */
    startAt?: number;
    /** A mark on the playhead strip at this time. */
    marker?: number;
    /** A Live Photo: its clip plays once each time this changes to
     *  something truthy (see MediaPlayer). */
    livePlay?: string | number | null;
    /** A Live Photo's LIVE tag (on by default; off with the view's
     *  overlays hidden). */
    liveTag?: boolean;
    /** Zoomed in until the picture fills the box (see MediaPlayer). */
    fill?: boolean;
    /** A large picture's smaller copy (see MediaPlayer). */
    small?: boolean;
}

/** A plain picture of a file on screen (a Browse tile's thumbnail): the box
 *  it fills, cropped (cover), and the picture's shape as drawn. */
export interface TileShape {
    rect: DOMRect;
    aspect: number;
}

interface SpotState {
    file: DbFile;
    /** The view it's in (see MediaScope): a file's player is shared only
     *  by the spots of one view. */
    scope: string;
    el: HTMLElement | null;
    player: SpotPlayer;
    /** When the player comes here from another spot (a newer claim, or the
     *  newer one letting go), it flies here over this long; 0: it just
     *  appears (the default). */
    arriveMs?: number;
    /** Spots that change file together (Compare's two sides): their old
     *  players all go at once, when every new one is ready. */
    group?: string;
    /** When the spot changes file: the new one slides in from this edge once
     *  it's ready (and its group is), pushing the old one out. */
    enter?: { from: "top" | "bottom"; ms: number } | null;
    /** A new player for this spot (none existed) starts from this plain
     *  picture of the file and grows here (over arriveMs), its crop opening
     *  up. */
    arriveFrom?: () => TileShape | null;
    /** Let go with no other claim on the file: the player shrinks onto
     *  this picture, its crop closing in, and goes (a video crossfades);
     *  null: it fades out; undefined: it just goes, as without. */
    leaveTo?: () => TileShape | null | undefined;
}

interface Spot extends SpotState {
    id: number;
    /** Claim order: the highest claim on a file has its player. */
    order: number;
}

interface LayerApi {
    claim: (id: number, state: SpotState) => void;
    update: (id: number, state: SpotState) => void;
    release: (id: number) => void;
}

const LayerContext = createContext<LayerApi | null>(null);

/** The view the spots below are in. Each view has its own player for a file
 *  (Compare in the background keeps its own, paused, and never takes the
 *  one Browse is showing); flights stay inside a view. */
const ScopeContext = createContext("app");

export function MediaScope({ name, children }: { name: string; children: ReactNode }): JSX.Element {
    return <ScopeContext.Provider value={name}>{children}</ScopeContext.Provider>;
}

/** The view the calling component is in (see MediaScope). */
export function useMediaScope(): string {
    return useContext(ScopeContext);
}

/** A CSS selector for the player of file `fileId` in view `scope`. */
export function playerSelector(scope: string, fileId: number): string {
    return `[data-layer-player="${fileId}"][data-layer-scope="${scope}"]`;
}

/** A player: one per file per view. */
type PlayerKey = string;
const keyOf = (s: { scope: string; file: { id: number } }): PlayerKey => `${s.scope}:${s.file.id}`;
/** The box above flying players (see useLiftAbove). */
const LiftContext = createContext<HTMLElement | null>(null);

/**
 * Where a view can put pieces that must stay above a player flying past
 * (Compare's card top during a flight to the file view and back): a box
 * above the float container, below dialogs. Null until it's mounted.
 */
export function useLiftAbove(): HTMLElement | null {
    return useContext(LiftContext);
}

let nextSpotId = 1;
let nextOrder = 1;

/** How long a deleted file's player takes to fade out where it is. */
export const GONE_MS = 200;

/** A spot's old player, kept on top after it changed file until the new one
 *  (and, in a group, every new one) is ready. */
interface Leaving {
    spotId: number;
    spot: Spot;
    /** The spot's new player is ready. */
    ready: boolean;
    /** The new file's way in (see SpotState.enter), … */
    enter: SpotState["enter"];
    /** … under way. */
    entering?: boolean;
}

export function MediaLayerProvider({ children }: { children: ReactNode }): JSX.Element {
    const spots = useRef(new Map<number, Spot>());
    const leaving = useRef(new Map<number, Leaving>());
    // Files whose player is up and has shown something (it may be moving to
    // another spot: no need to wait for it again).
    const readyFiles = useRef(new Set<PlayerKey>());
    // Deleted files' players: fading out (with the spot they were shown at) …
    const fading = useRef(new Map<PlayerKey, Spot>());
    // Players let go onto a plain picture (leaveTo), on their way there.
    const departing = useRef(new Map<PlayerKey, { spot: Spot; to: TileShape | null }>());
    // … and, until no spot names them any more, never shown again.
    const deleted = useRef(new Set<number>());
    const [, setTick] = useState(0);
    const changed = useCallback(() => setTick((t) => t + 1), []);
    // Each file's player box (see the top), and where boxes float.
    const boxes = useRef(new Map<PlayerKey, HTMLDivElement>());
    const floatRef = useRef<HTMLDivElement>(null);
    const [liftEl, setLiftEl] = useState<HTMLDivElement | null>(null);
    // A player's box is kept while its player is up. (Development's strict
    // mode unmounts and remounts every component once as a test: the box
    // has to come back with it.)
    const keepBox = (key: PlayerKey, b: HTMLDivElement | null): void => {
        if (b) boxes.current.set(key, b);
        else boxes.current.delete(key);
    };
    const boxFor = (key: PlayerKey): HTMLDivElement => {
        let b = boxes.current.get(key);
        if (!b) {
            b = document.createElement("div");
            boxes.current.set(key, b);
        }
        return b;
    };
    // A spot going away: the boxes inside it float where they are first, so
    // they never leave the page with it (a video taken out of the page
    // pauses). Called before React takes the spot's element out.
    const liftFrom = useCallback((el: HTMLElement | null | undefined) => {
        const float = floatRef.current;
        if (!el || !float) return;
        for (const b of boxes.current.values()) if (el.contains(b)) floatAt(b, float);
    }, []);
    // A deleted file stops being one once nothing names it (an undo can
    // bring the same file back later).
    const forget = useCallback(() => {
        for (const id of deleted.current) {
            if ([...fading.current.values()].some((s) => s.file.id === id)) continue;
            const named = [...spots.current.values(), ...[...leaving.current.values()].map((l) => l.spot)].some(
                (x) => x.file.id === id,
            );
            if (!named) deleted.current.delete(id);
        }
    }, []);
    // A spot's new player is ready (or its wait is over): its old one goes,
    // with the rest of its group once they're all ready too.
    const newReady = useCallback(
        (spotId: number, force = false) => {
            const l = leaving.current.get(spotId);
            if (!l) return;
            if (l.entering && !force) return;
            l.ready = true;
            const group = l.spot.group;
            const together = group
                ? [...leaving.current.values()].filter((x) => x.spot.group === group)
                : [l];
            if (force || together.every((x) => x.ready)) {
                const ms = force ? 0 : Math.max(0, ...together.map((x) => x.enter?.ms ?? 0));
                if (ms > 0) {
                    // Sliding in: the old ones stay till it's done.
                    for (const x of together) x.entering = true;
                    setTimeout(() => {
                        for (const x of together) {
                            if (leaving.current.get(x.spotId) === x) leaving.current.delete(x.spotId);
                        }
                        changed();
                    }, ms);
                } else for (const x of together) leaving.current.delete(x.spotId);
                changed();
            }
        },
        [changed],
    );
    const api = useMemo<LayerApi>(
        () => ({
            claim: (id, state) => {
                departing.current.delete(keyOf(state));
                spots.current.set(id, { ...state, id, order: nextOrder++ });
                changed();
            },
            update: (id, state) => {
                const s = spots.current.get(id);
                if (!s) return;
                if (s.file.id !== state.file.id && deleted.current.has(s.file.id)) {
                    // Moving on from a deleted file: it's fading by itself,
                    // nothing to cover with.
                    spots.current.set(id, { ...state, id, order: nextOrder++ });
                    forget();
                } else if (s.file.id !== state.file.id) {
                    // Another file here: a new, newest claim; the old player
                    // covers until the new one is ready. A file that already
                    // has a player showing (it was on another spot) needs no
                    // waiting for.
                    const alreadyShowing = readyFiles.current.has(keyOf(state));
                    leaving.current.set(id, { spotId: id, spot: s, ready: alreadyShowing, enter: state.enter });
                    spots.current.set(id, { ...state, id, order: nextOrder++ });
                    if (alreadyShowing) newReady(id);
                } else {
                    spots.current.set(id, { ...s, ...state });
                }
                changed();
            },
            release: (id) => {
                const s = spots.current.get(id);
                liftFrom(s?.el);
                liftFrom(leaving.current.get(id)?.spot.el);
                const had = spots.current.delete(id);
                // Nothing else in its view wants the file: onto its plain
                // picture. (A claim that's hidden doesn't count: nobody would
                // see it there.)
                const seen = (x: Spot) => !!x.el && x.el.getClientRects().length > 0;
                if (
                    s?.leaveTo &&
                    !deleted.current.has(s.file.id) &&
                    ![...spots.current.values()].some((x) => keyOf(x) === keyOf(s) && seen(x))
                ) {
                    const to = s.leaveTo();
                    if (to !== undefined) departing.current.set(keyOf(s), { spot: s, to });
                }
                const covering = leaving.current.delete(id);
                forget();
                if (had || covering) changed();
            },
        }),
        [changed, newReady, forget, liftFrom],
    );

    // A file deleted: its player stays where it's shown now and fades out.
    useEffect(
        () =>
            window.api.onMediaRemoved(({ relativePath }) => {
                // (Each view's player of it, where that view shows it.)
                const at = new Map<PlayerKey, Spot>();
                for (const s of spots.current.values()) {
                    if (s.file.path !== relativePath) continue;
                    const o = at.get(keyOf(s));
                    if (!o || s.order > o.order) at.set(keyOf(s), s);
                }
                for (const [spotId, l] of leaving.current) {
                    if (l.spot.file.path !== relativePath) continue;
                    if (!at.has(keyOf(l.spot))) at.set(keyOf(l.spot), l.spot);
                    // Covering for a spot's new file: no longer.
                    leaving.current.delete(spotId);
                }
                if (at.size === 0) return;
                for (const [key, spot] of at) {
                    deleted.current.add(spot.file.id);
                    fading.current.set(key, spot);
                }
                // Groups that were waiting on a deleted file's cover only.
                const groups = new Set([...leaving.current.values()].map((l) => l.spot.group).filter(Boolean));
                for (const g of groups) {
                    const together = [...leaving.current.values()].filter((l) => l.spot.group === g);
                    if (together.every((l) => l.ready)) for (const l of together) leaving.current.delete(l.spotId);
                }
                changed();
            }),
        [changed],
    );
    // A deleted file back (an undo): no longer one, so every spot still
    // naming it (the file view sliding it back in, a view in the background)
    // shows it again. Waiting for no spot to name it first, as before, meant
    // it never came back: one nearly always still does.
    useEffect(
        () =>
            window.api.onMediaAdded(({ relativePath, hash }) => {
                const named = [...spots.current.values(), ...[...leaving.current.values()].map((l) => l.spot)];
                let back = false;
                for (const s of named) {
                    if (!deleted.current.has(s.file.id)) continue;
                    if (s.file.path !== relativePath && s.file.content_hash !== hash) continue;
                    deleted.current.delete(s.file.id);
                    for (const [key, f] of fading.current) if (f.file.id === s.file.id) fading.current.delete(key);
                    back = true;
                }
                if (back) changed();
            }),
        [changed],
    );
    const departed = useCallback(
        (key: PlayerKey) => {
            if (departing.current.delete(key)) changed();
        },
        [changed],
    );
    const faded = useCallback(
        (key: PlayerKey) => {
            fading.current.delete(key);
            forget();
            changed();
        },
        [changed, forget],
    );

    const slideOf = (spotId: number, old: boolean): Slide | null => {
        const l = leaving.current.get(spotId);
        if (!l?.enter || (old && !l.entering)) return null;
        return { ...l.enter, old, going: !!l.entering };
    };

    // Each player (a file in a view) goes to its newest claim in that view.
    // A spot's old file (it changed file) keeps its player, the same one, on
    // top until the new one is ready: same key, so nothing is torn down.
    const shown = new Map<PlayerKey, { spot: Spot; leavingFrom: number | null }>();
    for (const s of spots.current.values()) {
        if (deleted.current.has(s.file.id)) continue;
        const o = shown.get(keyOf(s));
        if (!o || s.order > o.spot.order) shown.set(keyOf(s), { spot: s, leavingFrom: null });
    }
    for (const l of leaving.current.values()) {
        if (deleted.current.has(l.spot.file.id)) continue;
        if (!shown.has(keyOf(l.spot))) shown.set(keyOf(l.spot), { spot: l.spot, leavingFrom: l.spotId });
    }

    return (
        <LayerContext.Provider value={api}>
        <LiftContext.Provider value={liftEl}>
            {children}
            {/* Players flying, or fading after their spot went: above the
                views, below dialogs. */}
            <div ref={floatRef} data-media-float className="pointer-events-none fixed inset-0" style={{ zIndex: FLOAT_Z }} />
            <div ref={setLiftEl} data-media-lift className="pointer-events-none fixed inset-0" style={{ zIndex: FLOAT_Z + 1 }} />
            <div data-media-layer className="pointer-events-none">
                {/* Keyed by player (file + view): a player stays the same one whatever it does
                    (moves, covers, fades). Each renders into its own box. */}
                {[
                    // On its way onto a tile: that first (a hidden claim in
                    // its view gets it once it has landed).
                    ...[...shown.entries()].filter(([key]) => !departing.current.has(key)).map(([key, { spot, leavingFrom }]) => ({
                        key,
                        el: (
                            <LayerPlayer
                                key={key}
                                box={boxFor(key)}
                                float={floatRef}
                                keep={(b) => keepBox(key, b)}
                                spot={spot}
                                leaving={leavingFrom !== null}
                                slide={slideOf(leavingFrom ?? spot.id, leavingFrom !== null)}
                                readyFiles={readyFiles.current}
                                onShown={() => newReady(spot.id)}
                                onLeft={() => leavingFrom !== null && newReady(leavingFrom, true)}
                            />
                        ),
                    })),
                    ...[...departing.current.entries()]
                        .map(([key, { spot, to }]) => ({
                            key,
                            el: (
                                <LayerPlayer
                                    key={key}
                                    box={boxFor(key)}
                                    float={floatRef}
                                    keep={(b) => keepBox(key, b)}
                                    spot={spot}
                                    leaving={false}
                                    departTo={{ to }}
                                    readyFiles={readyFiles.current}
                                    onShown={() => {}}
                                    onLeft={() => departed(key)}
                                />
                            ),
                        })),
                    ...[...fading.current.entries()].map(([key, spot]) => ({
                        key,
                        el: (
                            <LayerPlayer
                                key={key}
                                box={boxFor(key)}
                                float={floatRef}
                                keep={(b) => keepBox(key, b)}
                                spot={spot}
                                leaving={false}
                                gone
                                readyFiles={readyFiles.current}
                                onShown={() => {}}
                                onLeft={() => faded(key)}
                            />
                        ),
                    })),
                ].map((x) => x.el)}
            </div>
        </LiftContext.Provider>
        </LayerContext.Provider>
    );
}

/** Players flying or fading above the app: above the views, below dialogs
 *  (z-40 and up). */
const FLOAT_Z = 36; // and the lift box above it: 37

function Player({ spot, onReady }: { spot: Spot; onReady?: () => void }): JSX.Element | null {
    const { rootPath } = useFolders();
    if (!rootPath) return null;
    const p = spot.player;
    return (
        <MediaPlayer
            file={spot.file}
            rootPath={rootPath}
            className="h-full w-full"
            muted={p.muted}
            disabled={p.disabled}
            clickToPauseEnabled={p.clickToPauseEnabled}
            keyboardEnabled={p.keyboardEnabled}
            controlsRef={p.controlsRef}
            onClick={p.onClick}
            onMouseMove={p.onMouseMove}
            onMouseLeave={p.onMouseLeave}
            onMouseEnter={p.onMouseEnter}
            onContextMenu={p.onContextMenu}
            onReady={onReady}
            rotation={p.rotation}
            crop={p.crop}
            seeThrough={p.seeThrough}
            barFitsPicture={p.barFitsPicture}
            focused={!!p.focused}
            onAspect={p.onAspect}
            posterUrl={p.posterUrl}
            startAt={p.startAt}
            marker={p.marker}
            livePlay={p.livePlay}
            liveTag={p.liveTag}
            fill={p.fill}
            small={p.small}
            // Every layer player's sound goes through the app's mixer.
            mixed
        />
    );
}

/** How many mounted players use each box (see LayerPlayer's keep). */
const boxOwners = new WeakMap<HTMLDivElement, number>();

/** A video's crossfade into its tile's thumbnail, after landing on it. */
const DEPART_FADE_MS = 100;

/** The rect a picture of `aspect` covers when drawn cover-fit in `box`. */
function coverRect(box: DOMRect, aspect: number): DOMRect {
    const w = Math.max(box.width, box.height * aspect);
    const h = w / aspect;
    return new DOMRect(box.left + (box.width - w) / 2, box.top + (box.height - h) / 2, w, h);
}
/** The rect a picture of `aspect` takes drawn contain-fit in `box`. */
function containRect(box: DOMRect, aspect: number): DOMRect {
    const w = Math.min(box.width, box.height * aspect);
    const h = w / aspect;
    return new DOMRect(box.left + (box.width - w) / 2, box.top + (box.height - h) / 2, w, h);
}
/** A clip (in the picture element's own box, `area` at rest) that shows
 *  only `visible` on screen while the element is moved by `f`. */
function insetFor(area: DOMRect, f: { k: number; tx: number; ty: number }, visible: DOMRect): string {
    const [top, right, bottom, left] = insetValues(area, f, visible);
    return `inset(${top}px ${right}px ${bottom}px ${left}px)`;
}
/** The same as numbers: top, right, bottom, left. */
function insetValues(area: DOMRect, f: { k: number; tx: number; ty: number }, visible: DOMRect): number[] {
    const x = (sx: number) => (sx - area.left - f.tx) / f.k;
    const y = (sy: number) => (sy - area.top - f.ty) / f.k;
    return [
        Math.max(0, y(visible.top)),
        Math.max(0, area.width - x(visible.right)),
        Math.max(0, area.height - y(visible.bottom)),
        Math.max(0, x(visible.left)),
    ];
}

/** Float `box` above the app exactly where it is now on screen. */
function floatAt(box: HTMLDivElement, float: HTMLElement): void {
    const r = box.getBoundingClientRect();
    if (box.parentElement !== float) float.appendChild(box);
    Object.assign(box.style, {
        position: "fixed",
        inset: "auto",
        left: `${r.left}px`,
        top: `${r.top}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
    } satisfies CSSProperties);
    // Its style as it is now counts as the start of any change that follows
    // (a moved element otherwise starts over: a fade would just jump).
    void getComputedStyle(box).opacity;
}

/** While a player flies to `el`, its floating box follows `el` frame by
 *  frame (the spot can move meanwhile: a file view slot starting to slide).
 *  The flight itself is relative to the box, so it goes along. Returns a stop. */
function followWhileFlying(box: HTMLDivElement, el: HTMLElement): () => void {
    let raf = 0;
    const tick = () => {
        const r = el.getBoundingClientRect();
        Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
        raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
}

/** A new file sliding in (or, `old`, the one it pushes out). */
interface Slide {
    from: "top" | "bottom";
    ms: number;
    old: boolean;
    /** Under way; until then the new one waits outside. */
    going: boolean;
}
const SLIDE_EASE = "cubic-bezier(0.22, 0.8, 0.3, 1)";

/** Put `box` inside `el`, filling it. */
function seat(box: HTMLDivElement, el: HTMLElement): void {
    if (box.parentElement !== el) el.appendChild(box);
    // Cleared first: `inset` sets left / top too.
    Object.assign(box.style, { width: "", height: "", left: "", top: "" });
    Object.assign(box.style, { position: "absolute", inset: "0px" } satisfies CSSProperties);
}

/**
 * A file's player, inside its spot. `leaving`: its spot has moved on to
 * another file; it stays on top, not interactive, until the new one is ready
 * (or a moment has passed), then goes.
 */
function LayerPlayerBody({
    box,
    float,
    keep,
    spot,
    leaving,
    slide = null,
    gone = false,
    departTo,
    readyFiles,
    onShown,
    onLeft,
}: {
    /** Its own box (see the top), rendered into and moved around. */
    box: HTMLDivElement;
    float: MutableRefObject<HTMLDivElement | null>;
    /** Its box is in use (null: dropped, the player is gone). */
    keep: (box: HTMLDivElement | null) => void;
    spot: Spot;
    leaving: boolean;
    /** Part of a new file's slide in (SpotState.enter). */
    slide?: Slide | null;
    /** Its file was deleted: it stays where it is and fades out (sound
     *  too), then onLeft. */
    gone?: boolean;
    /** Let go onto a plain picture (see SpotState.leaveTo): it shrinks onto
     *  it and goes (null: nowhere to go, it fades), then onLeft. */
    departTo?: { to: TileShape | null };
    /** Kept up to date: this player is in it while it has shown something. */
    readyFiles: Set<PlayerKey>;
    onShown: () => void;
    onLeft: () => void;
}): JSX.Element {
    // Into its spot (flying there if it comes from another one). Deleted: it
    // stays where it is.
    const departing = !!departTo;
    useFlight(spot, box, float, gone || departing);
    // Onto its plain picture: the picture shrinks onto it (the tile's crop
    // closing in), then a video crossfades into the tile's own thumbnail
    // (a picture is the same image: it just goes).
    const onLeftNow = useRef(onLeft);
    onLeftNow.current = onLeft;
    useLayoutEffect(() => {
        if (!departTo) return;
        const to = departTo.to;
        const pic = box.querySelector<HTMLElement>("[data-picture]");
        const root = pic?.parentElement as HTMLElement | null;
        const fromPic = pictureRect(box);
        const timers: ReturnType<typeof setTimeout>[] = [];
        const fade = (ms: number, then: number) => {
            box.style.transition = `opacity ${ms}ms ease-out`;
            box.style.opacity = "0";
            timers.push(setTimeout(() => onLeftNow.current(), then));
        };
        if (!to || !pic || !fromPic) {
            fade(GONE_MS, GONE_MS + 30);
        } else {
            const b = box.getBoundingClientRect();
            const f = flyTo(b, fromPic, coverRect(to.rect, to.aspect));
            if (root) root.style.overflow = "visible";
            const ease = `${INSPECT_OUT_MS}ms ${INSPECT_EASE}`;
            Object.assign(pic.style, { transformOrigin: "0 0", transition: "none", transform: "none", clipPath: "inset(0px)" });
            void pic.offsetWidth;
            Object.assign(pic.style, {
                transition: `transform ${ease}, clip-path ${ease}`,
                transform: flightCss(f),
                clipPath: insetFor(b, f, to.rect),
            });
            const isVideo = spot.file.media_type === "video";
            timers.push(
                setTimeout(() => {
                    if (isVideo) fade(DEPART_FADE_MS, DEPART_FADE_MS + 20);
                    else onLeftNow.current();
                }, INSPECT_OUT_MS + 20),
            );
        }
        return () => {
            timers.forEach(clearTimeout);
            // Landed (or claimed again on the way): back to a plain player.
            // Another spot may still hold the file (a view in the
            // background): it gets the player as it was, not faded out or
            // shrunk onto the tile.
            box.style.transition = "";
            box.style.opacity = "";
            if (pic) Object.assign(pic.style, { transition: "", transform: "", transformOrigin: "", clipPath: "" });
            if (root) root.style.overflow = "";
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [departTo != null, box]);
    // Sliding in / pushed out. (Only `transform`: a pick's loser is greyed
    // and blurred by `filter`, which goes along with it.)
    const from = slide?.from;
    const going = slide?.going;
    useLayoutEffect(() => {
        if (!slide) return;
        const away = (top: boolean) => `translateY(${top ? "-101%" : "101%"})`;
        const inTop = slide.from === "top";
        if (slide.old) {
            const a = box.animate([{ transform: "none" }, { transform: away(!inTop) }], {
                duration: slide.ms,
                easing: SLIDE_EASE,
                fill: "forwards",
            });
            return () => a.cancel();
        }
        if (!slide.going) {
            box.style.transform = away(inTop);
            return () => {
                box.style.transform = "";
            };
        }
        const a = box.animate([{ transform: away(inTop) }, { transform: "none" }], {
            duration: slide.ms,
            easing: SLIDE_EASE,
        });
        return () => a.cancel();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [box, from, going, slide?.old]);
    const keepRef = useRef(keep);
    keepRef.current = keep;
    // Out of the page only after a real unmount: development's strict mode
    // unmounts and mounts again at once, and taking the box out meanwhile
    // would reset what's moving in it (a player growing from a tile).
    useLayoutEffect(() => {
        boxOwners.set(box, (boxOwners.get(box) ?? 0) + 1);
        keepRef.current(box);
        return () => {
            boxOwners.set(box, (boxOwners.get(box) ?? 1) - 1);
            queueMicrotask(() => {
                if ((boxOwners.get(box) ?? 0) > 0) return;
                box.remove();
                keepRef.current(null);
            });
        };
    }, [box]);
    const onReadyRef = useRef(spot.player.onReady);
    onReadyRef.current = spot.player.onReady;
    const onShownRef = useRef(onShown);
    onShownRef.current = onShown;
    const fileId = spot.file.id;
    const playerKey = keyOf(spot);
    const wasReady = useRef(false);
    const ready = useCallback(() => {
        wasReady.current = true;
        readyFiles.add(playerKey);
        onShownRef.current();
        onReadyRef.current?.();
    }, [readyFiles, playerKey]);
    useEffect(() => {
        // (Ready before this ran, a picture already in memory, it's dropped
        // by development's mount, unmount, mount: put back.)
        if (wasReady.current) readyFiles.add(playerKey);
        return () => void readyFiles.delete(playerKey);
    }, [readyFiles, playerKey]);
    // The media's shape, as the player reported it on loading (it reports
    // it only then).
    const aspectRef = useRef<number | null>(null);
    const onAspectRef = useRef(spot.player.onAspect);
    onAspectRef.current = spot.player.onAspect;
    const reportAspect = useCallback((a: number) => {
        aspectRef.current = a;
        onAspectRef.current?.(a);
    }, []);
    // Moved into a new spot already showing something (it was up in another
    // view): it won't load again, so the new spot hears now that it's ready
    // (a hover zoom stays see-through until then) and the media's shape (a
    // hover zoom takes its shape from it).
    useEffect(() => {
        if (leaving || gone || departing) return;
        if (aspectRef.current !== null) onAspectRef.current?.(aspectRef.current);
        if (readyFiles.has(playerKey)) onReadyRef.current?.();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [spot.id]);
    const onLeftRef = useRef(onLeft);
    onLeftRef.current = onLeft;
    useEffect(() => {
        if (!leaving) return;
        const t = setTimeout(() => onLeftRef.current(), 1500);
        return () => clearTimeout(t);
    }, [leaving]);
    // Deleted: the sound fades with the picture, then it stops.
    useEffect(() => {
        if (!gone) return;
        const videos = [...box.querySelectorAll("video")];
        const from = videos.map((v) => v.volume);
        const t0 = performance.now();
        let raf = 0;
        const step = () => {
            const k = Math.max(0, 1 - (performance.now() - t0) / GONE_MS);
            videos.forEach((v, i) => (v.volume = from[i] * k));
            if (k > 0) raf = requestAnimationFrame(step);
            else videos.forEach((v) => v.pause());
        };
        raf = requestAnimationFrame(step);
        const t = setTimeout(() => onLeftRef.current(), GONE_MS + 30);
        return () => {
            cancelAnimationFrame(raf);
            clearTimeout(t);
        };
    }, [gone, box]);
    const player =
        leaving || gone
            ? { ...spot.player, onClick: undefined, controlsRef: undefined, keyboardEnabled: false, onReady: undefined, onAspect: reportAspect }
            : { ...spot.player, onAspect: reportAspect };
    // The box's own look, set on it directly (it isn't rendered by React).
    // Covering, fading or leaving, or a spot that never takes it: the mouse
    // goes past it.
    const inert = leaving || gone || departing || !!spot.player.inert;
    const wasGone = useRef(false);
    useLayoutEffect(() => {
        box.className = `${inert ? "pointer-events-none" : "pointer-events-auto"} ${player.className ?? ""}`;
        if (gone) box.dataset.layerGone = String(fileId);
        else delete box.dataset.layerGone;
        if (leaving) box.dataset.layerLeaving = String(fileId);
        else delete box.dataset.layerLeaving;
        if (departing) box.dataset.layerDeparting = String(fileId);
        else delete box.dataset.layerDeparting;
        if (leaving || gone || departing) delete box.dataset.layerPlayer;
        else box.dataset.layerPlayer = String(fileId);
        box.dataset.layerScope = spot.scope;
        // On top of the spot's new player while covering or fading.
        // Otherwise no level of its own: it stacks in page order, so the
        // view's pieces laid after its spot (Pass's no-ring) stay on top.
        box.style.zIndex = leaving || gone ? "1" : "";
        if (gone) {
            box.style.transition = `opacity ${GONE_MS}ms ease-out`;
            box.style.opacity = "0";
            wasGone.current = true;
        } else if (wasGone.current) {
            // Back mid-fade (an undo straight after the delete): whole again.
            wasGone.current = false;
            box.style.transition = "";
            box.style.opacity = "";
        }
    });
    return createPortal(<Player spot={{ ...spot, player }} onReady={leaving || gone ? undefined : ready} />, box);
}

/**
 * Redrawn only when its own spot or part changes. The layer redraws its list
 * on every change anywhere; without this every player in the app went with
 * it. Its callbacks are read through refs, and stay the same in meaning for
 * the same spot and part (they name the spot or the player's key).
 */
const LayerPlayer = memo(LayerPlayerBody, (a, b) => {
    const sa = a.slide ?? null;
    const sb = b.slide ?? null;
    return (
        a.spot === b.spot &&
        a.box === b.box &&
        a.float === b.float &&
        a.leaving === b.leaving &&
        (a.gone ?? false) === (b.gone ?? false) &&
        (a.departTo == null) === (b.departTo == null) &&
        a.departTo?.to === b.departTo?.to &&
        a.readyFiles === b.readyFiles &&
        (sa === sb ||
            (sa != null && sb != null && sa.from === sb.from && sa.ms === sb.ms && sa.old === sb.old && sa.going === sb.going))
    );
});

/**
 * Keeps the player's box in its spot. Coming from another spot (a newer claim
 * on its file, or the newer one letting go), it flies there if the spot asks
 * for it (arriveMs): the box floats above the app over the new spot. Inside
 * it, the picture is moved by a transform from where it was on screen,
 * easing to nothing (one smooth curve); the controls strip is moved by layout
 * from where it was to its place, on the same curve, so it's laid out right
 * (not scaled) all the way. Then it's put inside the spot. Nothing is
 * copied: it's the same element, still playing.
 */
function useFlight(spot: Spot, b: HTMLDivElement, float: MutableRefObject<HTMLDivElement | null>, gone: boolean): void {
    const lastSpot = useRef<number | null>(null);
    const stop = useRef<() => void>(() => {});
    // The spot it's flying to, until it lands.
    const flyingTo = useRef<number | null>(null);
    // Every render: it may have been lifted out of its spot in the meantime
    // (a spot letting go and claiming again, as development's strict mode
    // does), so it's put back wherever it isn't where it belongs.
    useLayoutEffect(() => {
        if (gone) {
            // Stays where it is (floating, if its spot is going).
            stop.current();
            return;
        }
        const prev = lastSpot.current;
        lastSpot.current = spot.id;
        const el = spot.el;
        const fl = float.current;
        if (!el || !fl) return;
        const ms = spot.arriveMs ?? 0;
        // A new player for a spot that starts it from a plain picture of the
        // file (a Browse tile): it grows from there, the tile's crop opening.
        // (Coming from a spot nobody can see, e.g. Compare's card while Browse
        // shows, counts as new: there's nothing on screen to fly from.)
        const fromHidden = prev !== null && prev !== spot.id && b.getClientRects().length === 0;
        const from = (prev === null || fromHidden) && ms > 0 ? (spot.arriveFrom?.() ?? null) : null;
        if (from) {
            stop.current();
            fl.appendChild(b);
            const r = el.getBoundingClientRect();
            Object.assign(b.style, {
                position: "fixed",
                inset: "auto",
                left: `${r.left}px`,
                top: `${r.top}px`,
                width: `${r.width}px`,
                height: `${r.height}px`,
            } satisfies CSSProperties);
            const pictureEl = b.querySelector<HTMLElement>("[data-picture]");
            const root = pictureEl?.parentElement as HTMLElement | null;
            const cleanups: (() => void)[] = [];
            if (pictureEl) {
                if (root) {
                    const overflow = root.style.overflow;
                    root.style.overflow = "visible";
                    cleanups.push(() => (root.style.overflow = overflow));
                }
                const area = new DOMRect(r.left, r.top, r.width, r.height);
                const f = flyTo(area, containRect(area, from.aspect), coverRect(from.rect, from.aspect));
                const clip0 = insetValues(area, f, from.rect);
                // Drawn frame by frame (not a CSS transition: a new player's
                // video could drop one and appear at full size at once).
                const t0 = performance.now();
                let raf = 0;
                const frame = () => {
                    const k = Math.min(1, (performance.now() - t0) / ms);
                    const e = 1 - (1 - k) ** 3;
                    const at = { k: f.k + (1 - f.k) * e, tx: f.tx * (1 - e), ty: f.ty * (1 - e) };
                    const c = clip0.map((v) => v * (1 - e));
                    Object.assign(pictureEl.style, {
                        transformOrigin: "0 0",
                        transition: "none",
                        transform: flightCss(at),
                        clipPath: `inset(${c[0]}px ${c[1]}px ${c[2]}px ${c[3]}px)`,
                    });
                    if (k < 1) raf = requestAnimationFrame(frame);
                };
                frame();
                cleanups.push(() => {
                    cancelAnimationFrame(raf);
                    Object.assign(pictureEl.style, { transition: "", transform: "", transformOrigin: "", clipPath: "" });
                });
            }
            cleanups.push(followWhileFlying(b, el));
            flyingTo.current = spot.id;
            const t = setTimeout(() => {
                stop.current();
                if (el.isConnected) seat(b, el);
            }, ms + LANDING_PAD_MS);
            stop.current = () => {
                clearTimeout(t);
                cleanups.forEach((c) => c());
                flyingTo.current = null;
                stop.current = () => {};
            };
            return;
        }
        const flies = prev !== null && prev !== spot.id && b.isConnected && ms > 0;
        if (!flies) {
            // Mid-flight to this same spot: let it land.
            if (flyingTo.current === spot.id) return;
            stop.current();
            if (b.parentElement !== el || b.style.position !== "absolute") seat(b, el);
            return;
        }
        const pictureEl = b.querySelector<HTMLElement>("[data-picture]");
        const root = pictureEl?.parentElement as HTMLElement | null;
        const hud = b.querySelector<HTMLElement>("[data-hud]");
        // Where it is now (over the old spot, or partway along a flight).
        const fromPic = pictureRect(b);
        const fromBar = hud?.getBoundingClientRect() ?? null;
        stop.current();
        // Float over the new spot.
        floatAt(b, fl);
        const r = el.getBoundingClientRect();
        Object.assign(b.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
        const ease = `${ms}ms ${INSPECT_EASE}`;
        const cleanups: (() => void)[] = [];
        if (root) {
            const overflow = root.style.overflow;
            root.style.overflow = "visible"; // the picture starts outside the new box
            cleanups.push(() => (root.style.overflow = overflow));
        }
        const toPic = pictureRect(b);
        if (pictureEl && fromPic && toPic) {
            const f = flyTo(b.getBoundingClientRect(), toPic, fromPic);
            Object.assign(pictureEl.style, { transformOrigin: "0 0", transition: "none", transform: flightCss(f) });
            void pictureEl.offsetWidth;
            Object.assign(pictureEl.style, { transition: `transform ${ease}`, transform: "none" });
            cleanups.push(() => Object.assign(pictureEl.style, { transition: "", transform: "", transformOrigin: "" }));
        }
        const frame = hud?.parentElement;
        if (hud && frame && fromBar) {
            const fr = frame.getBoundingClientRect();
            Object.assign(hud.style, {
                transition: "none",
                left: `${fromBar.left - fr.left}px`,
                top: `${fromBar.top - fr.top}px`,
                width: `${fromBar.width}px`,
                height: `${fromBar.height}px`,
                right: "auto",
                bottom: "auto",
            });
            void hud.offsetWidth;
            Object.assign(hud.style, {
                transition: `left ${ease}, top ${ease}, width ${ease}, height ${ease}`,
                left: "0px",
                top: "0px",
                width: `${fr.width}px`,
                height: `${fr.height}px`,
            });
            cleanups.push(() => {
                for (const p of ["transition", "left", "top", "width", "height", "right", "bottom"] as const) hud.style[p] = "";
            });
        }
        cleanups.push(followWhileFlying(b, el));
        flyingTo.current = spot.id;
        // Landed: inside the spot.
        const t = setTimeout(() => {
            stop.current();
            if (el.isConnected) seat(b, el);
        }, ms + LANDING_PAD_MS);
        stop.current = () => {
            clearTimeout(t);
            cleanups.forEach((c) => c());
            flyingTo.current = null;
            stop.current = () => {};
        };
    });
    // (No stop on unmount: strict mode's test unmount would cut a flight
    // short; a real unmount takes the box out of the page anyway.)
}

/**
 * A place for a file's media. Renders an empty box (size it like any div);
 * the layer puts the file's player over it while this is the newest claim on
 * the file. `player`: how the player should behave while it's here.
 */
export function MediaSpot({
    file,
    player = {},
    arriveMs,
    group,
    enter,
    arriveFrom,
    leaveTo,
    className,
    style,
}: {
    file: DbFile;
    player?: SpotPlayer;
    /** Fly here over this long when the player comes from another spot. */
    arriveMs?: number;
    /** Spots that change file together (see SpotState.group). */
    group?: string;
    /** A new file's way in (see SpotState.enter). */
    enter?: SpotState["enter"];
    /** A new player starts from this plain picture (see SpotState). */
    arriveFrom?: () => TileShape | null;
    /** Let go: onto this plain picture (see SpotState). */
    leaveTo?: () => TileShape | null | undefined;
    className?: string;
    style?: CSSProperties;
}): JSX.Element {
    const api = useContext(LayerContext);
    if (!api) throw new Error("MediaSpot outside MediaLayerProvider");
    const scope = useContext(ScopeContext);
    const ref = useRef<HTMLDivElement>(null);
    const id = useRef(0);
    if (id.current === 0) id.current = nextSpotId++;
    // The layer hears of a change only when there is one: a view passes
    // new functions every render, so those go through stand-ins that call
    // the latest, and the same objects are passed while nothing else moved.
    // (Every render used to redraw every player in the app: Sweep, with a
    // tile crossing the pointer several times a second, crawled.)
    const steadyPlayer = useSteadyPlayer(player);
    const arriveRef = useRef(arriveFrom);
    arriveRef.current = arriveFrom;
    const leaveRef = useRef(leaveTo);
    leaveRef.current = leaveTo;
    const arriveStandIn = useCallback(() => arriveRef.current?.() ?? null, []);
    const leaveStandIn = useCallback(() => leaveRef.current?.(), []);
    const lastEnter = useRef(enter);
    if (enter?.from !== lastEnter.current?.from || enter?.ms !== lastEnter.current?.ms || (enter == null) !== (lastEnter.current == null)) {
        lastEnter.current = enter;
    }
    const state = (): SpotState => ({
        file,
        scope,
        el: ref.current,
        player: steadyPlayer,
        arriveMs,
        group,
        enter: lastEnter.current,
        arriveFrom: arriveFrom ? arriveStandIn : undefined,
        leaveTo: leaveTo ? leaveStandIn : undefined,
    });
    const sent = useRef<SpotState | null>(null);
    // Claimed when it appears, let go when it goes.
    useLayoutEffect(() => {
        sent.current = state();
        api.claim(id.current, sent.current);
        return () => api.release(id.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [api]);
    // Anything else that changed (another file here included), after any
    // render.
    useLayoutEffect(() => {
        const next = state();
        if (sent.current && sameState(sent.current, next)) return;
        sent.current = next;
        api.update(id.current, next);
    });
    return <div ref={ref} data-media-spot={file.id} className={className} style={style} />;
}

/** Two states of one spot hold the same (see MediaSpot). */
function sameState(a: SpotState, b: SpotState): boolean {
    return (
        a.file === b.file &&
        a.scope === b.scope &&
        a.el === b.el &&
        a.player === b.player &&
        a.arriveMs === b.arriveMs &&
        a.group === b.group &&
        a.enter === b.enter &&
        a.arriveFrom === b.arriveFrom &&
        a.leaveTo === b.leaveTo
    );
}

/**
 * `player`, as the same object until something in it other than a
 * function's identity changes: each function is a stand-in that calls the
 * latest one (one that comes or goes is a change).
 */
function useSteadyPlayer(player: SpotPlayer): SpotPlayer {
    const latest = useRef(player);
    latest.current = player;
    const standIns = useRef(new Map<string, (...args: unknown[]) => unknown>());
    const last = useRef<SpotPlayer | null>(null);
    last.current = steadied(last.current, player, (k) => {
        let standIn = standIns.current.get(k);
        if (!standIn) {
            standIn = (...args: unknown[]) => {
                const fn = (latest.current as Record<string, unknown>)[k];
                return typeof fn === "function" ? fn(...args) : undefined;
            };
            standIns.current.set(k, standIn);
        }
        return standIn;
    });
    return last.current;
}
