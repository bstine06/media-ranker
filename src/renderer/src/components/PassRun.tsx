import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDataVersion, useHistoryVersion } from "@renderer/hooks/useHistoryVersion";
import type { DbFile, DbTag, DbTagWithCategory, View } from "@renderer/shared/types/types";
import {
    usePass,
    itemAt,
    nextSpot,
    prevSpot,
    snapCoverage,
    roundTagIds,
    END,
    isUnfinished,
    type CoverageSnap,
    type PassItem,
    type PassRun as Run,
} from "@renderer/contexts/PassContext";
import {
    useTagPointer,
    useTagPointerSurface,
    usePointerCursorClass,
    type PointerTarget,
    type FlashKind,
} from "@renderer/contexts/TagPointerContext";
import { useTags } from "@renderer/contexts/TagsContext";
import { useSettings } from "@renderer/contexts/SettingsContext";
import { useFileTags, publishFileTags } from "@renderer/hooks/useFileTags";
import { KEYS, isTyping } from "@renderer/lib/keys";
import { PointerLabel, MediaFlash } from "./TagPointer";
import { laneSlot, layoutRow, useAspects, useBoxSize, useRowGlide } from "./lane";
import { MediaScope, MediaSpot } from "@renderer/media/MediaLayer";
import type { MediaControls } from "./MediaPlayer";
import { Liftable } from "@renderer/media/Liftable";
import { INSPECT_OUT_MS } from "@renderer/lib/inspect";
import { heartFile } from "@renderer/lib/heart";
import { TagPill } from "./TagPill";
import { CollectionChip } from "./ScopeSummary";
import { RichText, TagRef } from "./InlineRefs";
import { CoverageBar } from "./CoverageBar";
import { kindName } from "@renderer/lib/passSuggest";
import ThumbnailImage from "@renderer/shared/components/ThumbnailImage";
import FolderPeek, { loadPeek, type PeekData, type PeekMode } from "./FolderPeek";
import { usePendingChange } from "@renderer/contexts/PendingChangeContext";
import { folderNoChange } from "@renderer/lib/folderNoChange";
import { folderTagChange } from "@renderer/lib/folderTagChange";
import { batchState, folderBatchChange } from "@renderer/lib/batchChange";
import { plural } from "@renderer/lib/pending";
import { crumb } from "@renderer/lib/errorLog";

// A Sweep pass, running: one lane that only moves when you step. The
// current spot (a file, a tag card, or the end card) sits in the middle
// and gets all the room it needs; neighbours fill what's left on either
// side, very slightly dimmed. Below the lane, a thin strip:
// the tag, where you are, key hints, and the whole run's progress.
//
//   Space  toggle the tag on the current file   E  next (untagged: a no)
//   W  skip: next, no answer (clears a no)      Q  back
//   On a start card, V adds the suggested second tag; on the last end card
//   E goes on to the next tag (a suggested run), Space back to the lobby.
//   N  a no for the file's whole collection (⇧N: a pair's upper tag): a
//      look at its files first, N again applies it
//   B  (in that look) the answer goes on each of its files instead: no rule,
//      and files added to the collection later don't get it
//   Y  the same, giving the whole collection the tag (⇧Y: the upper tag)
//   1 / 3  scrub   2  play / pause   hold 4  fast-forward (2–10×, a setting)
//   R  rotate left   G  file view   K  pin in Compare   F  focus
//
// A multicard (lib/passCards): six files least likely to have the tag. E
// says no to every file on it; a click on one, or Shift with Q W E / A S D
// (the grid's own layout), pulls it off: it flies to the spot right after
// the card, to come up next on its own. Space unpacks the whole card.

/** Space on the end card waits this long after it comes up. */
const END_GUARD_MS = 500;
/** Spots drawn on each side of the current one (most are off screen). */
const NEIGHBOURS = 6;
/** The strip under the lane. */
const STRIP_PX = 30;


/** A step glides the whole strip, like Sweep's moving lane: the tiles sit
 *  edge to edge in one row and only the row moves. */

/** A tile's key: the same element across steps (and across a reorder of
 *  the job's tags), so it can glide. */
const itemKey = (run: Run, it: PassItem) =>
    it.kind === "file"
        ? `file-${run.tags[it.t].id}-${it.file.id}`
        : it.kind === "multi"
          ? `multi-${run.tags[it.t].id}-${it.card.id}`
          : `${it.kind}-${run.tags[it.t].id}`;

/** A multi card's shape: a 3 × 2 grid of square cells. */
const MULTI_ASPECT = 1.5;
/** Shift + these pull a multi card's file out, by its place in the grid. */
const PULL_KEYS = ["KeyQ", "KeyW", "KeyE", "KeyA", "KeyS", "KeyD"];
/** A pulled file's flight to its own spot. */
const PULL_MS = 340;

export default function PassRun({
    active: showing,
    rootPath,
    setView,
    peekFileOpen,
    onPeekFile,
    onInspect,
    onCompare,
    liftFade,
}: {
    active: boolean;
    rootPath: string;
    setView: (view: View) => void;
    /** A file is open over the look at a collection (N). */
    peekFileOpen: boolean;
    /** One opened (and how to close it), or it's gone (null). */
    onPeekFile: (close: (() => void) | null) => void;
    onInspect: (file: DbFile) => void;
    onCompare: (file: DbFile) => void;
    /** A file view is up over the run: its pieces on the current tile (the
     *  no-ring, the pointer) sit above the flying player, at this opacity. */
    liftFade: { opacity: number; ms: number } | null;
}): JSX.Element | null {
    const { run, forward, back, togglePartner, replaceFile, folderRuleAdded, exitRun, pullOut, unpack } = usePass();
    const { tagMap, refreshTags } = useTags();
    const { requestChange } = usePendingChange();
    const { setTarget, clearTarget, setPassMode, pickingRef, picking } = useTagPointer();
    // A file open over the look at a collection: the run's keys and pointer
    // are off, as under its own file view.
    const active = showing && !peekFileOpen;
    useTagPointerSurface(active);
    const cursorClass = usePointerCursorClass(active);

    // ── Size ──
    const boxRef = useRef<HTMLDivElement>(null);
    // (Hidden with the view, it keeps its size: nothing jumps on coming back.)
    const box = useBoxSize(boxRef);
    const W = box.width;
    const H = box.height;

    // ── The spots around the current one ──
    const current = useMemo(() => (run ? itemAt(run, run.t, run.pos) : null), [run]);
    const { left, right } = useMemo(() => {
        const left: PassItem[] = [];
        const right: PassItem[] = [];
        if (!run) return { left, right };
        let at: [number, number] | null = [run.t, run.pos];
        for (let i = 0; i < NEIGHBOURS && at; i++) {
            at = prevSpot(run, at[0], at[1]);
            const it = at && itemAt(run, at[0], at[1]);
            if (it) left.push(it);
        }
        at = [run.t, run.pos];
        for (let i = 0; i < NEIGHBOURS && at; i++) {
            at = nextSpot(run, at[0], at[1]);
            const it = at && itemAt(run, at[0], at[1]);
            if (it) right.push(it);
        }
        return { left, right };
    }, [run]);

    // ── Shapes (width / height) ──
    const laneFiles = useMemo(
        () =>
            [current, ...left, ...right]
                .filter((it): it is Extract<PassItem, { kind: "file" }> => it?.kind === "file")
                .map((it) => it.file),
        [current, left, right],
    );
    const { aspectOf: fileAspect, onShape } = useAspects(laneFiles);
    // The media's own shape; the tile takes the turned one.
    const aspectOf = (it: PassItem) => (it.kind === "file" ? fileAspect(it.file) : it.kind === "multi" ? MULTI_ASPECT : 1);

    // ── The tag being passed on, and the pointer ──
    const tagId = run ? (run.tags[run.t]?.tagId ?? null) : null;
    const tag = tagId != null ? (tagMap.get(tagId) ?? null) : null;
    // A pair: the upper tag (V), answered alongside the lower one (Space).
    const upperId = run ? (run.tags[run.t]?.upperId ?? null) : null;
    const upperTag = upperId != null ? (tagMap.get(upperId) ?? null) : null;
    const paired = upperTag != null;
    useEffect(() => {
        if (!active) return;
        setPassMode({ tagId });
        return () => setPassMode(null);
    }, [active, tagId, setPassMode]);

    // Flashes: on the current tile (Space), and the whole lane (2: skip).
    const [tileFlash, setTileFlash] = useState<{
        key: string;
        kind: FlashKind;
        n: number;
        edges: "both" | "top" | "bottom";
    } | null>(null);
    const pairedRef = useRef(paired);
    pairedRef.current = paired;
    const [laneFlash, setLaneFlash] = useState(0);
    const currentFile = current?.kind === "file" ? current.file : null;
    const currentKey = current && run ? itemKey(run, current) : "";
    const pointerRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!active || !currentFile) return;
        const key = currentKey;
        const t: PointerTarget = {
            file: currentFile,
            ownPointer: true,
            // Space: the lower tag (a pair's bottom edge).
            onFlash: (kind) =>
                setTileFlash((f) => ({
                    key,
                    kind,
                    n: (f?.n ?? 0) + 1,
                    edges: pairedRef.current ? "bottom" : "both",
                })),
            anchorY: () => pointerRef.current?.getBoundingClientRect().top ?? null,
        };
        setTarget(t);
        return () => clearTarget(t);
    }, [active, currentFile, currentKey, setTarget, clearTarget]);

    const { tags: fileTags } = useFileTags(currentFile?.id ?? null);
    const onFile = tag ? (fileTags as (DbTag & { inherited?: boolean })[]).find((x) => x.id === tag.id) : undefined;
    const onFileUpper = upperTag ? fileTags.find((x) => x.id === upperTag.id) : undefined;

    // V: toggle the upper tag on the current file, the same way Space does
    // the lower one (a tag it already had flashes amber first; inherited
    // can't change here).
    const upperAdded = useRef(new Set<number>());
    const upperConfirmed = useRef(new Set<number>());
    useEffect(() => {
        upperAdded.current = new Set();
        upperConfirmed.current = new Set();
    }, [upperId]);
    const toggleUpper = useCallback(async (file: DbFile, t: DbTag): Promise<FlashKind | null> => {
        const tagsNow = (await window.api.getTags(file.id)) as (DbTag & { inherited?: boolean })[];
        const has = tagsNow.find((x) => x.id === t.id);
        const state = has ? (has.inherited ? "inherited" : "own") : null;
        if (state === "inherited") return "denied";
        if (state === "own" && !upperAdded.current.has(file.id) && !upperConfirmed.current.has(file.id)) {
            upperConfirmed.current.add(file.id);
            return "already";
        }
        const next =
            state === "own" ? await window.api.removeTag(file.id, t.name) : await window.api.addTag(file.id, t.name);
        publishFileTags(file.id, next);
        if (state === null) {
            // Refused: the file's folder rules the tag out.
            if (!next.some((x) => x.id === t.id)) return "denied";
            upperAdded.current.add(file.id);
            return "on";
        }
        upperAdded.current.delete(file.id);
        upperConfirmed.current.delete(file.id);
        return null;
    }, []);

    // ── "No" markers: files with a firm no for their tag (hard: taken off
    // by hand; pass: stepped past with 3). Shown on the tile so a no is
    // visible as it slides away and when coming back with 1. ──
    const [noes, setNoes] = useState<Record<string, { hard: boolean; pass: boolean }>>({});
    const noKey = (tagId: number, fileId: number) => `${tagId}:${fileId}`;
    const loadNoes = useCallback(async (tagId: number, fileIds: number[]) => {
        if (fileIds.length === 0) return;
        try {
            const rows = await window.api.getFirmNoes(tagId, fileIds);
            const found = new Map(rows.map((r) => [r.fileId, r]));
            setNoes((n) => {
                const next = { ...n };
                for (const id of fileIds) {
                    const r = found.get(id);
                    if (r) next[noKey(tagId, id)] = { hard: r.hard, pass: r.pass };
                    else delete next[noKey(tagId, id)];
                }
                return next;
            });
        } catch {
            // markers are only a display
        }
    }, []);
    // Each tag's list, once built (or rebuilt on coming back to it).
    const loadedLists = useRef(new Set<string>());
    useEffect(() => {
        if (!run) return;
        for (const tr of run.tags) {
            const sig = `${tr.id}:${tr.files.length}`;
            if (loadedLists.current.has(sig)) continue;
            loadedLists.current.add(sig);
            void loadNoes(tr.tagId, tr.files.map((f) => f.id));
            if (tr.upperId != null) void loadNoes(tr.upperId, tr.files.map((f) => f.id));
        }
    }, [run, loadNoes]);
    // An undo/redo can change any list's noes.
    const historyVersion = useHistoryVersion();
    useEffect(() => {
        if (!run || historyVersion === 0) return;
        for (const tr of run.tags) {
            void loadNoes(tr.tagId, tr.files.map((f) => f.id));
            if (tr.upperId != null) void loadNoes(tr.upperId, tr.files.map((f) => f.id));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [historyVersion]);
    // Back from another view: noes may have changed there.
    useEffect(() => {
        if (!showing || !run) return;
        for (const tr of run.tags) {
            void loadNoes(tr.tagId, tr.files.map((f) => f.id));
            if (tr.upperId != null) void loadNoes(tr.upperId, tr.files.map((f) => f.id));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showing]);
    // The current file's tags changed (Space added or took off the tag):
    // its marker follows (taking it off is a hard no; having it, none).
    useEffect(() => {
        if (currentFile && tagId != null) void loadNoes(tagId, [currentFile.id]);
        if (currentFile && upperId != null) void loadNoes(upperId, [currentFile.id]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fileTags]);

    // ── Layout: the current spot in the middle, all the room it needs ──
    // The strip is two lines where there's a pair or one may be offered (all
    // run long, so the lane never changes height between rounds).
    const hasPairs = !!run?.tags.some((x) => x.upperId != null || x.which === "needs-firm");
    const stripPx = STRIP_PX + (hasPairs ? 22 : 0);
    const laneH = Math.max(0, H - stripPx);
    // Every tile's size is fixed wherever it is in the lane (laneSlot).
    const slotOf = (it: PassItem) => laneSlot(aspectOf(it), laneH, W);
    const curSlot = current ? slotOf(current) : { w: 0, h: laneH, top: 0 };
    const curW = curSlot.w;
    const curH = curSlot.h;
    const curLeft = (W - curW) / 2;
    const curTop = curSlot.top;
    // A file in the lane twice (the end of one tag and the start of the
    // next): it has one player, for the spot nearest the current one. The
    // other shows its thumbnail.
    const doubles = new Set<string>();
    if (run) {
        const inLane = new Set<number>();
        const near: PassItem[] = current ? [current] : [];
        for (let i = 0; i < NEIGHBOURS; i++) {
            if (right[i]) near.push(right[i]);
            if (left[i]) near.push(left[i]);
        }
        for (const it of near) {
            if (it.kind !== "file") continue;
            if (inLane.has(it.file.id)) doubles.add(itemKey(run, it));
            inLane.add(it.file.id);
        }
    }
    // One row, edge to edge, the current spot centred.
    const placed = current ? layoutRow(left, current, right, slotOf, W) : [];

    // A step: the row slides from where it was on screen to rest.
    const rowRef = useRef<HTMLDivElement>(null);
    const keyOfCurrent = current && run ? itemKey(run, current) : "";
    useRowGlide(rowRef, keyOfCurrent, new Map(placed.map((p) => [itemKey(run!, p.item), { x: p.x, w: p.w }])), W);

    // ── The pointer label: follows the mouse, kept on the current spot ──
    const mouse = useRef<{ x: number; y: number } | null>(null);
    const rect = useRef({ left: curLeft, top: curTop, right: curLeft + curW, bottom: curTop + curH });
    rect.current = { left: curLeft, top: curTop, right: curLeft + curW, bottom: curTop + curH };
    const [hasMouse, setHasMouse] = useState(false);
    // The mouse itself shows wherever the pointer isn't right at it: off the
    // current file, too near its top for the label, or on a card.
    const [mouseShown, setMouseShown] = useState(true);
    const onFileSpot = useRef(false);
    onFileSpot.current = current?.kind === "file";
    // The error log (lib/errorLog.tsx): a crash here (too many updates in a
    // row) came once from stepping fast. If the mouse's show/hide keeps
    // flipping, what it was decided from goes in the trail.
    const flips = useRef({ last: true, at: 0, n: 0 });
    const noteFlip = useCallback((shown: boolean, why: () => string): void => {
        const f = flips.current;
        if (shown === f.last) return;
        const now = performance.now();
        f.n = now - f.at < 50 ? f.n + 1 : 0;
        f.last = shown;
        f.at = now;
        if (f.n >= 3 && f.n <= 6) crumb(`pass: mouse ${shown ? "shown" : "hidden"} again (flip ${f.n}): ${why()}`);
    }, []);
    // Glides with the lane on a step; follows the mouse at once.
    const placePointer = useCallback((glide = false) => {
        const el = pointerRef.current;
        const at = mouse.current;
        const edge = rect.current;
        const shown =
            !el ||
            !at ||
            !onFileSpot.current ||
            at.x < edge.left ||
            at.x > edge.right ||
            at.y < edge.top + el.offsetHeight ||
            at.y > edge.bottom;
        noteFlip(shown, () =>
            `mouse ${at ? `${Math.round(at.x)},${Math.round(at.y)}` : "none"} · file spot ${onFileSpot.current} · ` +
            `edge ${Math.round(edge.left)}–${Math.round(edge.right)} × ${Math.round(edge.top)}–${Math.round(edge.bottom)} · ` +
            `pointer ${el ? `${el.offsetWidth}×${el.offsetHeight}` : "none"}`,
        );
        setMouseShown(shown);
        if (!el) return;
        el.style.transition = glide
            ? "left 280ms cubic-bezier(0.25, 0.8, 0.3, 1), top 280ms cubic-bezier(0.25, 0.8, 0.3, 1)"
            : "none";
        const r = rect.current;
        const m = mouse.current;
        if (!m) {
            el.style.left = `${Math.min(Math.max(W * 0.4, r.left), r.right)}px`;
            el.style.top = `${r.top}px`;
            el.style.transform = "translate(-50%, 0)";
        } else {
            el.style.left = `${Math.min(Math.max(m.x, r.left), r.right)}px`;
            el.style.top = `${Math.min(Math.max(m.y, r.top + el.offsetHeight), r.bottom)}px`;
            el.style.transform = "translate(-50%, -100%)";
        }
    }, [W, noteFlip]);
    useLayoutEffect(() => placePointer(true));
    useEffect(() => {
        if (current) crumb(`pass: at ${current.kind}${keyOfCurrent ? ` ${keyOfCurrent}` : ""}`);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [keyOfCurrent]);
    // A page listener, not React's: the tiles' players are rendered by the
    // media layer, so React's mouse events from them don't come through here
    // (the page's do: they're inside the lane).
    const onMouseMove = useRef<(e: MouseEvent) => void>(() => {});
    onMouseMove.current = (e: MouseEvent) => {
        const b = boxRef.current?.getBoundingClientRect();
        if (!b) return;
        mouse.current = { x: e.clientX - b.left, y: e.clientY - b.top };
        if (!hasMouse) setHasMouse(true);
        placePointer(false);
    };
    useEffect(() => {
        const box = boxRef.current;
        if (!box) return;
        const move = (e: MouseEvent) => onMouseMove.current(e);
        box.addEventListener("mousemove", move);
        return () => box.removeEventListener("mousemove", move);
    }, [run != null]);

    // ── Videos ──
    // 1 / 3 scrub, hold 4 fast-forward and P play / pause the current video:
    // its player does it (it's the focused one, see PassTile).
    const curMediaRef = useRef<HTMLDivElement>(null);

    // ── N / Y: a no, or the tag, for the file's whole collection ──
    const [peek, setPeek] = useState<PeekData | null>(null);
    const [note, setNote] = useState<{ text: string; n: number } | null>(null);
    const say = useCallback((text: string) => setNote((m) => ({ text, n: (m?.n ?? 0) + 1 })), []);

    useEffect(() => {
        if (!note) return;
        const t = setTimeout(() => setNote(null), 4000);
        return () => clearTimeout(t);
    }, [note]);
    const peekFrom = useRef<number | null>(null);
    const opening = useRef(false);
    const openPeek = useCallback(
        async (file: DbFile, t: DbTag, upper: boolean, mode: PeekMode) => {
            if (opening.current) return;
            opening.current = true;
            const key = state.current.currentKey;
            const refuse = (why: string) => {
                setTileFlash((f) => ({ key, kind: "denied", n: (f?.n ?? 0) + 1, edges: "both" }));
                say(why);
            };
            try {
                const folder = collectionOf(file);
                if (!folder) return refuse("This file isn't in a collection");
                const found = await loadPeek(folder, t, mode);
                if ("error" in found) return refuse(found.error);
                // Stepped on while it loaded: not this file's any more.
                if (state.current.currentKey !== key) return;
                peekFrom.current = file.id;
                setPeek({ folder, tag: t, upper, ...found });
            } catch (err) {
                console.error("Couldn't look at the collection:", err);
            } finally {
                opening.current = false;
            }
        },
        [say],
    );
    // The other key in the look: what that would do instead (or why not).
    const switchPeek = useCallback(
        async (mode: PeekMode) => {
            const p = peekRef.current;
            if (!p || opening.current) return;
            opening.current = true;
            try {
                const found = await loadPeek(p.folder, p.tag, mode);
                if (!peekRef.current) return;
                if ("error" in found) say(found.error);
                else setPeek({ folder: p.folder, tag: p.tag, upper: p.upper, ...found });
            } catch (err) {
                console.error("Couldn't look at the collection:", err);
            } finally {
                opening.current = false;
            }
        },
        [say],
    );
    const applyPeek = useCallback(async () => {
        const p = peek;
        // The file on screen (the one it was opened on may have been deleted
        // from its file view).
        const now = state.current.current;
        const from = now?.kind === "file" ? now.file.id : peekFrom.current;
        if (!p || from == null) return;
        setPeek(null);
        const commit = async () => {
            const res = await (p.mode === "no"
                ? window.api.addFolderNo(p.folder, p.tag.name)
                : window.api.addTagToFolder(p.folder, p.tag.name));
            if (!res.ok) {
                say(res.error);
                return;
            }
            await folderRuleAdded(from);
            await refreshTags();
            publishFileTags(from, await window.api.getTags(from));
            const did = p.mode === "no" ? `Not "${p.tag.name}" in «${p.folder}»` : `"${p.tag.name}" added to «${p.folder}»`;
            say(`${did} · ${plural(p.unanswered.length, "file")} answered`);
            // Markers on what stays in the lane (behind, or a full audit).
            for (const id of new Set([tagId, upperId])) {
                const ids = new Set(runFiles.current);
                if (id != null) void loadNoes(id, [...ids]);
            }
        };
        // Takes something off: the usual confirm (so a double press can't).
        if (p.preview.files > 0 || p.preview.swap) {
            await requestChange(
                p.mode === "no"
                    ? folderNoChange(p.folder, p.tag.name, p.preview, commit)
                    : folderTagChange(p.folder, p.tag.name, p.preview, commit, true),
            );
        } else await commit();
    }, [peek, folderRuleAdded, refreshTags, requestChange, say, tagId, upperId, loadNoes]);
    // B in the look: the answer on each of the files there now.
    const batchPeek = useCallback(async () => {
        const p = peek;
        const now = state.current.current;
        const from = now?.kind === "file" ? now.file.id : peekFrom.current;
        if (!p || from == null) return;
        setPeek(null);
        const commit = async (keep: boolean) => {
            const res = await window.api.batchFolder(p.folder, p.tag.id, p.mode, keep);
            await folderRuleAdded(from, { tagId: p.tag.id, fileIds: res.changedIds });
            await refreshTags();
            publishFileTags(from, await window.api.getTags(from));
            say(
                `${p.mode === "no" ? "Not " : ""}"${p.tag.name}" on ${plural(res.changedIds.length, "file")} in «${p.folder}»`,
            );
            for (const id of new Set([tagId, upperId])) {
                if (id != null) void loadNoes(id, [...runFiles.current]);
            }
        };
        try {
            const preview = await window.api.previewBatchFolder(p.folder, p.tag.id, p.mode);
            const { items, changes } = batchState([preview.result], p.mode);
            if (items.length > 0) {
                await requestChange(folderBatchChange(p.folder, p.tag, p.mode, preview, commit));
            } else if (changes?.kept) await commit(true);
            else if (preview.result.blocked.length > 0) {
                const { tag: ruleTag } = preview.result.blocked[0];
                say(p.mode === "no" ? `«${p.folder}» gives its files "${ruleTag}"` : `«${p.folder}» has a no for "${ruleTag}"`);
            } else say(`Every file in «${p.folder}» already has that answer`);
        } catch (err) {
            console.error("Couldn't answer for the collection's files:", err);
        }
    }, [peek, folderRuleAdded, refreshTags, requestChange, say, tagId, upperId, loadNoes]);
    const runFiles = useRef<number[]>([]);
    runFiles.current = run?.tags[run.t]?.files.map((f) => f.id) ?? [];
    // Gone from the screen, or an undo under it: no longer what it showed.
    useEffect(() => {
        if (!showing) setPeek(null);
    }, [showing]);
    // With a file open over it, it waits: brought up to date on closing.
    const peekFileOpenRef = useRef(peekFileOpen);
    peekFileOpenRef.current = peekFileOpen;
    useEffect(() => {
        if (!peekFileOpenRef.current) setPeek(null);
    }, [currentKey]);
    const peekRef = useRef(peek);
    peekRef.current = peek;
    // As things are now (a file tagged, moved, deleted…). False: there's
    // nothing to ask any more (the folder has it already, or is gone).
    const refreshPeek = useCallback(async (): Promise<boolean> => {
        const p = peekRef.current;
        if (!p) return false;
        try {
            const fresh = await loadPeek(p.folder, p.tag, p.mode);
            if ("error" in fresh) return false;
            setPeek((now) =>
                now && now.mode === p.mode ? { folder: p.folder, tag: p.tag, upper: p.upper, ...fresh } : now,
            );
            for (const id of new Set([tagId, upperId])) {
                if (id != null) void loadNoes(id, runFiles.current);
            }
            return true;
        } catch (err) {
            console.error("Couldn't look at the collection again:", err);
            return false;
        }
    }, [tagId, upperId, loadNoes]);
    useEffect(() => {
        if (!peekRef.current || peekFileOpenRef.current) return;
        void refreshPeek().then((ok) => {
            if (!ok) setPeek(null);
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [historyVersion]);

    // A Live Photo plays its clip each time it becomes the current file,
    // and again with L (as in the file view).
    const [liveAgain, setLiveAgain] = useState(0);

    // ── Multi cards: a file pulled off flies to the spot after the card ──
    const [flying, setFlying] = useState<Set<number>>(new Set());
    const pull = useCallback(
        (fileId: number) => {
            const tr = run?.tags[run.t];
            // Off a card already passed: its no goes (it comes up again).
            if (tr && noes[noKey(tr.tagId, fileId)]?.pass) {
                setNoes((n) => {
                    const k = noKey(tr.tagId, fileId);
                    const next = { ...n };
                    if (n[k]?.hard) next[k] = { hard: true, pass: false };
                    else delete next[k];
                    return next;
                });
                window.api
                    .clearPassNo(fileId, tr.tagId)
                    .then(() => loadNoes(tr.tagId, [fileId]))
                    .catch(() => {});
            }
            setFlying((s) => new Set(s).add(fileId));
            setTimeout(
                () =>
                    setFlying((s) => {
                        const next = new Set(s);
                        next.delete(fileId);
                        return next;
                    }),
                PULL_MS + 200,
            );
            pullOut(fileId);
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [run, noes, loadNoes, pullOut],
    );
    // ── Keys ──
    const pullRef = useRef(pull);
    pullRef.current = pull;
    const state = useRef({ current, tagId, tagged: !!onFile, upperTag, upperTagged: !!onFileUpper, currentKey });
    state.current = { current, tagId, tagged: !!onFile, upperTag, upperTagged: !!onFileUpper, currentKey };
    const isLastEnd = useRef(false);
    isLastEnd.current = !!run && !isUnfinished(run);
    const arrivedAt = useRef(0);
    useEffect(() => {
        arrivedAt.current = performance.now();
    }, [currentKey, showing]);
    // Turned here or elsewhere (or a turn undone): the run shows the fresh record.
    useEffect(() => window.api.onMediaUpdated(({ file }) => file && replaceFile(file)), [replaceFile]);
    useEffect(() => {
        if (!active) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey || isTyping() || pickingRef.current) return;
            if (document.querySelector("[data-modal]")) return;
            const { current, tagId, tagged, upperTag, upperTagged, currentKey } = state.current;
            const file = current?.kind === "file" ? current.file : null;
            // The tags this stretch asks about, and whether the file has each.
            const asks: { id: number; has: boolean }[] = [];
            if (tagId != null) asks.push({ id: tagId, has: tagged });
            if (upperTag) asks.push({ id: upperTag.id, has: upperTagged });
            // A multi card: Shift + its grid's keys pull a file out; E no to
            // all, W skip all, Space unpack.
            if (current?.kind === "multi") {
                const onCard = current.files.filter((f): f is DbFile => !!f).map((f) => f.id);
                if (e.shiftKey) {
                    const k = PULL_KEYS.indexOf(e.code);
                    if (k < 0) return;
                    e.preventDefault();
                    const f = current.files[k];
                    if (!e.repeat && f) pullRef.current(f.id);
                    return;
                }
                if (e.code === KEYS.next && tagId != null) {
                    e.preventDefault();
                    if (e.repeat) return;
                    setNoes((n) => {
                        const next = { ...n };
                        for (const id of onCard) {
                            const k = noKey(tagId, id);
                            next[k] = { hard: n[k]?.hard ?? false, pass: true };
                        }
                        return next;
                    });
                    window.api
                        .setPassNoes(onCard, tagId)
                        .then(() => loadNoes(tagId, onCard))
                        .catch(() => {});
                    void forward();
                    return;
                }
                if (e.code === KEYS.middle && tagId != null) {
                    e.preventDefault();
                    if (e.repeat) return;
                    setNoes((n) => {
                        const next = { ...n };
                        for (const id of onCard) {
                            const k = noKey(tagId, id);
                            if (!n[k]) continue;
                            if (n[k].hard) next[k] = { hard: true, pass: false };
                            else delete next[k];
                        }
                        return next;
                    });
                    window.api
                        .clearPassNoes(onCard, tagId)
                        .then(() => loadNoes(tagId, onCard))
                        .catch(() => {});
                    setLaneFlash((n) => n + 1);
                    void forward();
                    return;
                }
                if (e.code === "Space") {
                    e.preventDefault();
                    if (!e.repeat) unpack();
                    return;
                }
            }
            switch (e.code) {
                case KEYS.next:
                    e.preventDefault();
                    if (e.repeat || !current) return;
                    // Stepping past is a firm no for each tag asked about
                    // that the file doesn't have (main skips tagged ones).
                    if (file) {
                        const id = file.id;
                        for (const a of asks) {
                            if (!a.has) {
                                const k = noKey(a.id, id);
                                setNoes((n) => ({ ...n, [k]: { hard: n[k]?.hard ?? false, pass: true } }));
                            }
                            window.api
                                .setPassNo(id, a.id)
                                .then(() => loadNoes(a.id, [id]))
                                .catch(() => {});
                        }
                    }
                    void forward();
                    break;
                case KEYS.middle:
                    e.preventDefault();
                    if (e.repeat || !current || current.kind === "end") return;
                    // Skip: no noes, for either tag (yeses already pressed
                    // stay). Clears a no given by mistake.
                    if (file && asks.length > 0) {
                        const id = file.id;
                        for (const a of asks) {
                            const k = noKey(a.id, id);
                            setNoes((n) => {
                                if (!n[k]) return n;
                                const next = { ...n };
                                if (n[k].hard) next[k] = { hard: true, pass: false };
                                else delete next[k];
                                return next;
                            });
                            window.api
                                .clearPassNo(id, a.id)
                                .then(() => loadNoes(a.id, [id]))
                                .catch(() => {});
                        }
                        setLaneFlash((n) => n + 1);
                    }
                    void forward();
                    break;
                case KEYS.back:
                    e.preventDefault();
                    if (!e.repeat) back();
                    break;
                case "KeyN":
                case "KeyY": {
                    e.preventDefault();
                    // A pair: N / Y the lower tag, with Shift the upper.
                    const t = e.shiftKey ? upperTag : tag;
                    if (!e.repeat && file && t) void openPeek(file, t, e.shiftKey, e.code === "KeyN" ? "no" : "yes");
                    break;
                }
                case "Space":
                    // The end card: back to the lobby (a Space meant for the
                    // last file doesn't count). Elsewhere it's the pointer's.
                    e.preventDefault();
                    if (e.repeat || current?.kind !== "end" || !isLastEnd.current) return;
                    if (performance.now() - arrivedAt.current > END_GUARD_MS) void exitRun();
                    break;
                case "KeyV":
                    // The start card: the suggested second tag on / off.
                    if (current?.kind === "card") {
                        e.preventDefault();
                        if (!e.repeat) void togglePartner();
                        return;
                    }
                    // A pair: V toggles the upper tag (flashing the top edge).
                    if (!upperTag) return;
                    e.preventDefault();
                    if (e.repeat || !file) return;
                    void toggleUpper(file, upperTag).then((kind) => {
                        if (kind) {
                            setTileFlash((f) => ({ key: currentKey, kind, n: (f?.n ?? 0) + 1, edges: "top" }));
                        }
                    });
                    break;
                case KEYS.rotate:
                    // A turn on the file's rotation setting (one undo entry,
                    // the file untouched); the fresh record comes back
                    // through media:updated, like a turn made elsewhere.
                    e.preventDefault();
                    if (e.repeat || !file) return;
                    window.api.turnFile(file.id).catch((err: unknown) => console.error("Rotate failed:", err));
                    break;
                case "KeyG":
                    e.preventDefault();
                    if (!e.repeat && file) onInspect(file);
                    break;
                case "KeyK":
                    e.preventDefault();
                    if (!e.repeat && file) onCompare(file);
                    break;
                case KEYS.heart:
                    // S: heart the file (a stamp on it), as everywhere.
                    e.preventDefault();
                    if (!e.repeat && file) heartFile(file, boxRef.current);
                    break;
                case KEYS.live:
                    if (!file?.live_ext) return;
                    e.preventDefault();
                    if (!e.repeat) setLiveAgain((n) => n + 1);
                    break;
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active, forward, back, replaceFile, onInspect, onCompare, pickingRef, loadNoes, toggleUpper, tag, openPeek, exitRun, togglePartner, unpack]);

    if (!run) return null;
    const liveHint = current?.kind === "file" && current.file.live_ext ? " · L live" : "";
    const tr = run.tags[run.t];
    const total = tr.files.length;
    const done = run.pos === END ? total : Math.max(0, run.pos);
    const ended = run.pos === END;

    return (
        <div className="flex flex-1 flex-col overflow-hidden bg-neutral-950">
            <div
                ref={boxRef}
                className={`relative flex-1 overflow-hidden ${peek ? "" : mouseShown ? "[&_[data-layer-player]_*]:!cursor-default" : cursorClass}`}
            >
                {/* The lane: one row of tiles edge to edge, moving as one */}
                <div
                    ref={rowRef}
                    className="absolute inset-x-0 top-0"
                    style={{ height: laneH, willChange: "transform" }}
                >
                    {/* A flex row (as in free sweep): tiles touch exactly,
                        no hairline gaps at fractional positions. */}
                    <div
                        className="absolute top-0 flex"
                        style={{ left: placed[0]?.x ?? 0, height: laneH }}
                    >
                    {placed.map(({ item: it, w, h, top, isCurrent }) => {
                        const key = itemKey(run, it);
                        return (
                            <div
                                key={key}
                                className="relative shrink-0 overflow-hidden bg-black"
                                style={{ width: w, height: laneH }}
                            >
                                <div
                                    ref={isCurrent ? curMediaRef : undefined}
                                    className="absolute inset-x-0 overflow-hidden"
                                    style={{
                                        top,
                                        height: h,
                                        // Neighbours: very slightly dimmed (no blur:
                                        // it showed as seams between tiles).
                                        filter: isCurrent ? "none" : "brightness(0.85)",
                                        transition: "filter 200ms ease-out",
                                    }}
                                >
                                    {it.kind === "multi" ? (
                                        <MultiTile
                                            item={it}
                                            run={run}
                                            current={isCurrent}
                                            active={active && !peek}
                                            noes={noes}
                                            onPull={pull}
                                        />
                                    ) : (
                                        <PassTile
                                            item={it}
                                            run={run}
                                            rootPath={rootPath}
                                            current={isCurrent}
                                            active={active && !peek}
                                            still={doubles.has(key)}
                                            onShape={onShape}
                                            returning={!!liftFade}
                                            flyIn={it.kind === "file" && flying.has(it.file.id)}
                                            liveAgain={liveAgain}
                                        />
                                    )}
                                    {it.kind === "file" && collectionOf(it.file) && (
                                        <CollectionPill
                                            path={collectionOf(it.file)!}
                                            over={isCurrent ? curMediaRef : null}
                                            fade={liftFade}
                                        />
                                    )}
                                    {/* A firm no: a steady red ring round the media (easy
                                        to catch as it slides away), and a badge saying so. A
                                        pair: the top half for the upper tag, the bottom half
                                        for the lower one, each badge naming its tag. */}
                                    {it.kind === "file" &&
                                        (isCurrent ? (
                                            // Above the player flying past while a file view is up.
                                            <Liftable over={curMediaRef} fade={liftFade}>
                                                <NoMarks run={run} t={it.t} fileId={it.file.id} noes={noes} />
                                            </Liftable>
                                        ) : (
                                            <NoMarks run={run} t={it.t} fileId={it.file.id} noes={noes} />
                                        ))}
                                </div>
                                {isCurrent && tileFlash && tileFlash.key === key && (
                                    <div
                                        className="pointer-events-none absolute inset-x-0"
                                        style={{ top: curTop, height: curH }}
                                    >
                                        <MediaFlash
                                            flash={{ kind: tileFlash.kind, n: tileFlash.n }}
                                            edges={tileFlash.edges}
                                        />
                                    </div>
                                )}
                            </div>
                        );
                    })}
                    </div>
                </div>

                {/* 2 (skip): the whole lane's edges flash blue. */}
                {laneFlash > 0 && (
                    <div
                        key={laneFlash}
                        className="pointer-events-none absolute inset-x-0 top-0 z-10"
                        style={{ height: laneH }}
                    >
                        <MediaFlash flash={{ kind: "skip", n: laneFlash }} />
                    </div>
                )}

                {/* The pointer, with the tag it applies (not on the end card) */}
                {current && current.kind !== "end" && (
                    // Above the player flying past while a file view is up.
                    <Liftable over={boxRef} fade={liftFade}>
                    <div
                        ref={pointerRef}
                        className={`pointer-events-none absolute z-20 w-max flex-col items-center whitespace-nowrap ${
                            (current.kind === "card" && !picking) || current.kind === "multi" ? "hidden" : "flex"
                        }`}
                    >
                        <PointerLabel
                            onFile={onFile}
                            originTop={!hasMouse}
                            upper={upperTag ? { tag: upperTag, onFile: onFileUpper } : undefined}
                        />
                    </div>
                    </Liftable>
                )}

                {note && (
                    <div
                        key={note.n}
                        className="pointer-events-none absolute inset-x-0 z-[32] flex justify-center px-4 text-xs"
                        style={{ bottom: stripPx + 12 }}
                    >
                        <div className="rounded-full border border-neutral-700 bg-neutral-900/95 px-4 py-1 text-neutral-200 shadow-lg">
                            <RichText text={note.text} />
                        </div>
                    </div>
                )}
                {/* A view of its own to the media layer: its players (hover
                    zoom, file view) are never taken from the lane. */}
                {peek && (
                    <MediaScope name="pass-peek">
                        <FolderPeek
                            data={peek}
                            active={showing}
                            rootPath={rootPath}
                            setView={setView}
                            onCompare={onCompare}
                            onRefresh={refreshPeek}
                            onFileView={onPeekFile}
                            onApply={() => void applyPeek()}
                            onBatch={() => void batchPeek()}
                            onSwitch={(mode) => void switchPeek(mode)}
                            onClose={() => setPeek(null)}
                        />
                    </MediaScope>
                )}

                {/* The strip: tag, place, keys, and the run's progress */}
                <div
                    className="absolute inset-x-0 bottom-0 flex flex-col justify-end border-t border-neutral-800 bg-neutral-950"
                    style={{ height: stripPx }}
                >
                    {/* A pair: the upper tag (V) on its own line, over the lower (Space). */}
                    {hasPairs && (
                        <div className="flex h-[22px] items-center gap-3 px-3 text-[11px] text-neutral-500">
                            {upperTag && !ended && (
                                <span className="flex origin-left scale-90 items-center gap-1.5">
                                    <kbd className="w-10 rounded bg-neutral-800 px-1 text-center text-[10px] text-neutral-400">
                                        V
                                    </kbd>
                                    <TagPill tag={upperTag} applied />
                                </span>
                            )}
                        </div>
                    )}
                    <div className="flex items-center gap-3 px-3 pb-1 text-[11px] text-neutral-500">
                        <button
                            className="shrink-0 cursor-pointer rounded px-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
                            title="Exit this pass (it can be resumed)"
                            // Never takes the focus (Space is the pointer's).
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => void exitRun()}
                        >
                            Exit
                        </button>
                        {tag && !ended ? (
                            <span className="flex origin-left scale-90 items-center gap-1.5">
                                {upperTag && (
                                    <kbd className="w-10 rounded bg-neutral-800 px-1 text-center text-[10px] text-neutral-400">
                                        Space
                                    </kbd>
                                )}
                                <TagPill tag={tag} applied />
                            </span>
                        ) : (
                            <span className="text-neutral-400">Done</span>
                        )}
                        {!ended && (
                            <span className="tabular-nums text-neutral-300">
                                {Math.max(0, run.pos + 1)} / {total}
                            </span>
                        )}
                        <span className="ml-auto truncate">
                            {current?.kind === "multi"
                                ? "Q back · E no to all · W skip all · click or ⇧ Q W E / A S D: pull one out · Space unpack"
                                : paired
                                ? "Q back · Space / V yes · W skip · E no (each missing) · collection: N no, Y yes (lower tag) · ⇧N no, ⇧Y yes (upper tag) · hold 4 fast" + liveHint
                                : "Q back · Space yes · W skip · E no · N no / Y yes for collection · hold 4 fast" + liveHint}
                        </span>
                    </div>
                    <div className="h-[3px] bg-neutral-800">
                        <div
                            className="h-full bg-neutral-400 transition-[width] duration-200"
                            style={{ width: `${total > 0 ? Math.min(1, done / total) * 100 : 100}%` }}
                        />
                    </div>
                </div>
            </div>
        </div>
    );
}

/** The file's collection (its top folder); null in the library's root. */
const collectionOf = (f: DbFile): string | null => {
    const i = f.path.indexOf("/");
    return i > 0 ? f.path.slice(0, i) : null;
};

/** The file's collection, top right on its tile. */
function CollectionPill({
    path,
    over,
    fade,
}: {
    path: string;
    /** The current tile: above the player flying past meanwhile. */
    over: React.RefObject<HTMLDivElement> | null;
    fade: { opacity: number; ms: number } | null;
}): JSX.Element {
    const pill = (
        <div className="pointer-events-none absolute right-2 top-2 z-[2]">
            <CollectionChip path={path} />
        </div>
    );
    return over ? (
        <Liftable over={over} fade={fade}>
            {pill}
        </Liftable>
    ) : (
        pill
    );
}

function PassTile({
    still,
    item,
    run,
    rootPath,
    current,
    active,
    onShape,
    returning,
    controlsRef,
    liveAgain,
    flyIn = false,
}: {
    item: PassItem;
    run: Run;
    rootPath: string;
    current: boolean;
    /** The run is showing (not under the file view, G): paused otherwise. */
    active: boolean;
    onShape: (fileId: number, aspect: number) => void;
    /** A file view is up: its player flies home to its tile on closing. */
    returning: boolean;
    /** Its file's player is at a nearer spot: just its thumbnail here. */
    still: boolean;
    controlsRef?: React.MutableRefObject<MediaControls | null>;
    /** Bumped by L: the current Live Photo's clip again. */
    liveAgain: number;
    /** Just pulled off a multi card: its player flies here from its cell. */
    flyIn?: boolean;
}): JSX.Element {
    if (item.kind === "file" && still) {
        return <ThumbnailImage contentHash={item.file.content_hash} className="h-full w-full" />;
    }
    if (item.kind === "file") {
        const id = item.file.id;
        // A spot: the file's one player (media layer), sliding with the lane
        // and flown to the file view and back on G. Every tile plays while
        // the run shows; only the current one is heard, answers the playback
        // keys and shows its bar.
        return (
            <MediaSpot
                file={item.file}
                className="absolute inset-0"
                arriveMs={returning && current ? INSPECT_OUT_MS : flyIn ? PULL_MS : 0}
                player={{
                    disabled: !active,
                    controlsRef: current ? controlsRef : undefined,
                    muted: !(current && active),
                    focused: current && active,
                    clickToPauseEnabled: false,
                    keyboardEnabled: false,
                    rotation: item.file.rotation,
                    onAspect: (aspect) => onShape(id, aspect),
                    livePlay: item.file.live_ext && current && active ? `${id}:${liveAgain}` : null,
                }}
            />
        );
    }
    // (A multi card has its own tile: MultiTile.)
    if (item.kind === "multi") return <></>;
    return <PassCard item={item} run={run} current={current} />;
}

/** A tag card (or the end card): a stop in the lane, not a file. */
function PassCard({
    item,
    run,
    current,
}: {
    item: Exclude<PassItem, { kind: "file" | "multi" }>;
    run: Run;
    current: boolean;
}): JSX.Element {
    const { tagMap } = useTags();
    const { togglePartner } = usePass();
    const { passGroupNoes: groupNoes } = useSettings();
    if (item.kind === "end") return <EndCard run={run} t={item.t} current={current} />;
    const tr = run.tags[item.t];
    const tag = tagMap.get(tr.tagId);
    const upper = tr.upperId != null ? tagMap.get(tr.upperId) : undefined;
    const left = tr.files.length;
    const partner = tr.partner && !tr.started ? tagMap.get(tr.partner.tagId) : undefined;
    const big = (t: DbTagWithCategory) => (
        <span className="flex items-center gap-2 rounded-full bg-neutral-200 px-5 py-2 text-3xl font-semibold text-neutral-900">
            {t.category && (
                <span
                    className="rounded-full bg-neutral-900 px-2 py-1 text-xl leading-none"
                    style={{ color: t.category.color ?? undefined }}
                >
                    {t.category.icon}
                </span>
            )}
            {t.name}
        </span>
    );
    const key = (k: string) => (
        <kbd className="rounded bg-neutral-800 px-2 py-0.5 text-xs text-neutral-300">{k}</kbd>
    );
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-neutral-900 p-6 text-center">
            {/* A pair: the upper tag (V) over the lower one (Space). */}
            {upper && (
                <span className="flex flex-col items-center gap-1.5">
                    {key("V")}
                    {big(upper)}
                </span>
            )}
            {tag && (
                <span className="flex flex-col items-center gap-1.5">
                    {upper && key("Space")}
                    {big(tag)}
                </span>
            )}
            <span className="text-base text-neutral-300 tabular-nums">
                {left.toLocaleString()} file{left === 1 ? "" : "s"}
            </span>
            {partner && tr.partner && (
                <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => current && void togglePartner()}
                    className="group/pair flex flex-col items-center gap-1.5 text-xs text-neutral-500"
                >
                    {upper ? (
                        <span className="flex items-center gap-2 group-hover/pair:text-neutral-200">
                            {key("V")} Take {partner.name} off
                        </span>
                    ) : (
                        <>
                            <span className="flex items-center gap-2">
                                {key("V")}
                                <span className="flex items-center gap-1.5 rounded-full border border-dashed border-neutral-600 px-3 py-1 text-base text-neutral-500 group-hover/pair:border-solid group-hover/pair:border-neutral-500 group-hover/pair:bg-neutral-800 group-hover/pair:text-neutral-300">
                                    <span>+</span>
                                    {partner.category && (
                                        <span className="text-sm leading-none" style={{ color: partner.category.color }}>
                                            {partner.category.icon}
                                        </span>
                                    )}
                                    {partner.name}
                                </span>
                            </span>
                            <span className="tabular-nums">
                                Suggested pair: {tr.partner.shared.toLocaleString()} of the same files
                            </span>
                        </>
                    )}
                </button>
            )}
            <span className="text-xs text-neutral-500">
                {upper
                    ? "Space / V = has it · E = a no for each it doesn't have · W = skip"
                    : "Space = has it · E = doesn't · W = skip"}
            </span>
            {groupNoes && !upper && tr.which === "needs-firm" && (
                <span className="text-xs text-neutral-500">
                    {tr.cards && tr.cards.length > 0
                        ? `Likely noes: ${plural(tr.cards.length, "multicard")} of six further in`
                        : tr.cardsNote
                          ? `No multicards: ${tr.cardsNote.charAt(0).toLowerCase()}${tr.cardsNote.slice(1)}`
                          : "Likely noes come six to a multicard further in"}
                </span>
            )}
        </div>
    );
}

/** The no marks on a file's media: red bars along the top and bottom edges
 *  (no side bars: they blended into the neighbouring tiles) and a badge. A
 *  pair splits them: the top bar for the upper tag, the bottom for the
 *  lower, each badge naming its tag. */
/**
 * A multi card: six likely noes in a 3 × 2 grid, inset on a faint panel
 * (so a split-screen video never passes for one). The current card's files
 * play (muted); further off, their thumbnails. A pulled-out file leaves its
 * spot empty. Noes show per file (coming back to a passed card).
 */
function MultiTile({
    item,
    run,
    current,
    active,
    noes,
    onPull,
}: {
    item: Extract<PassItem, { kind: "multi" }>;
    run: Run;
    current: boolean;
    active: boolean;
    noes: Record<string, { hard: boolean; pass: boolean }>;
    onPull: (fileId: number) => void;
}): JSX.Element {
    return (
        <div className="absolute inset-0 bg-neutral-800/60 p-2">
            <div className="grid h-full w-full grid-cols-3 grid-rows-2 gap-1.5">
                {item.files.map((f, k) =>
                    f ? (
                        <div
                            key={f.id}
                            className={`relative overflow-hidden rounded-sm bg-black ${current ? "cursor-pointer" : ""}`}
                            title={current ? `Pull this one out (⇧${"QWEASD"[k]})` : undefined}
                        >
                            {current ? (
                                <MediaSpot
                                    file={f}
                                    className="absolute inset-0"
                                    player={{
                                        disabled: !active,
                                        muted: true,
                                        clickToPauseEnabled: false,
                                        keyboardEnabled: false,
                                        rotation: f.rotation,
                                        onClick: () => onPull(f.id),
                                    }}
                                />
                            ) : (
                                <ThumbnailImage contentHash={f.content_hash} className="h-full w-full object-contain" />
                            )}
                            <NoMarks run={run} t={item.t} fileId={f.id} noes={noes} small />
                        </div>
                    ) : (
                        <div key={`empty-${k}`} className="rounded-sm border border-dashed border-neutral-700/70" />
                    ),
                )}
            </div>
        </div>
    );
}

function NoMarks({
    run,
    t,
    fileId,
    noes,
    small = false,
}: {
    run: Run;
    t: number;
    fileId: number;
    noes: Record<string, { hard: boolean; pass: boolean }>;
    /** On a multi card's cell: a smaller badge. */
    small?: boolean;
}): JSX.Element | null {
    const { tagMap } = useTags();
    const tr = run.tags[t];
    if (!tr) return null;
    const lowerNo = !!noes[`${tr.tagId}:${fileId}`];
    const badge = small
        ? "pointer-events-none absolute left-1 rounded-full bg-black/75 px-1.5 text-[10px] font-medium text-red-300"
        : "pointer-events-none absolute left-2 rounded-full bg-black/75 px-2 py-0.5 text-[11px] font-medium text-red-300";
    if (tr.upperId == null) {
        if (!lowerNo) return null;
        return (
            <>
                <div className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-red-500" />
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-red-500" />
                <span className={`${badge} ${small ? "top-1" : "top-2"}`}>⊘ no</span>
            </>
        );
    }
    const upperNo = !!noes[`${tr.upperId}:${fileId}`];
    return (
        <>
            {upperNo && (
                <>
                    <div className="pointer-events-none absolute inset-x-0 top-0 h-[3px] bg-red-500" />
                    <span className={`${badge} top-2`}>⊘ {tagMap.get(tr.upperId)?.name ?? "no"}</span>
                </>
            )}
            {lowerNo && (
                <>
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-red-500" />
                    <span className={`${badge} bottom-2`}>⊘ {tagMap.get(tr.tagId)?.name ?? "no"}</span>
                </>
            )}
        </>
    );
}

/** Whole percent, rounded down (never 100% before it is); a little shows
 *  as "<1%". */
function pct(checked: number, files: number): string {
    if (files === 0) return "0%";
    const p = (checked / files) * 100;
    if (p > 0 && p < 1) return "<1%";
    return `${Math.floor(p)}%`;
}

/** A round's end card: its tags' answers before → after, for the run's
 *  files (big) and the library (small), and what 3 goes on to. */
function EndCard({ run, t, current }: { run: Run; t: number; current: boolean }): JSX.Element {
    const { tagMap } = useTags();
    const { exitRun, forward } = usePass();
    const round = run.tags[t];
    const tagIds = useMemo(
        () => roundTagIds({ tagId: round.tagId, upperId: round.upperId }),
        [round.tagId, round.upperId],
    );
    const [after, setAfter] = useState<Record<number, CoverageSnap> | null>(null);
    const version = useDataVersion();
    // Read once it's reached (as the next tile over, the last answer
    // isn't in yet).
    useEffect(() => {
        if (!current) return;
        let gone = false;
        snapCoverage(run.scope, tagIds)
            .then((a) => !gone && setAfter(a))
            .catch(() => {});
        return () => {
            gone = true;
        };
    }, [current, run.scope, tagIds, version]);
    const last = t === run.tags.length - 1;
    // Stepped back to an earlier end card: the round after it.
    const nextTag = last ? (run.next ? tagMap.get(run.next.id) : undefined) : tagMap.get(run.tags[t + 1].tagId);
    const checked = (a: CoverageSnap["scope"]) => a.yes + a.no;
    const key = (k: string) => (
        <kbd className="rounded bg-neutral-800 px-2 py-0.5 text-xs text-neutral-300">{k}</kbd>
    );
    return (
        <div className="flex h-full w-full flex-col items-center justify-center gap-5 overflow-y-auto bg-neutral-900 p-6 text-center">
            <span className="text-2xl font-semibold text-neutral-100">Done</span>
            <span className="text-sm text-neutral-400 tabular-nums">
                {round.files.length.toLocaleString()} file{round.files.length === 1 ? "" : "s"}
            </span>
            <div className="flex w-full max-w-sm flex-col gap-4">
                {tagIds.map((id) => {
                    const tag = tagMap.get(id);
                    const b = round.before[id];
                    const a = after?.[id];
                    return (
                        <div key={id} className="flex flex-col items-center gap-1.5">
                            <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
                                {tag && <TagPill tag={tag} applied />}
                                {a && (
                                    <>
                                        <span className="text-base text-neutral-100 tabular-nums">
                                            {b && `${pct(checked(b.scope), b.scope.files)} → `}
                                            {pct(checked(a.scope), a.scope.files)}{" "}
                                            <span className="text-xs text-neutral-500">here</span>
                                        </span>
                                        <span className="text-xs text-neutral-500 tabular-nums">
                                            library {b && `${pct(checked(b.library), b.library.files)} → `}
                                            {pct(checked(a.library), a.library.files)}
                                        </span>
                                    </>
                                )}
                            </div>
                            {b && <CoverageBar {...bar(b.scope)} className="w-full opacity-50" />}
                            {a && <CoverageBar {...bar(a.scope)} className="h-2 w-full" />}
                        </div>
                    );
                })}
            </div>
            {nextTag ? (
                <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => current && void forward()}
                    className="flex w-full max-w-sm flex-col items-center gap-2 rounded-md px-3 py-2 text-sm text-neutral-300 hover:bg-neutral-800"
                >
                    <span className="flex flex-wrap items-center justify-center gap-2">
                        {key("E")} continue to <TagRef name={nextTag.name} />
                        {last && run.next && (
                            <span className="tabular-nums text-neutral-500">{run.next.left.toLocaleString()} left</span>
                        )}
                    </span>
                    {last && run.next && (
                        <CoverageBar yes={run.next.yes} no={run.next.no} total={run.next.files} className="w-full" />
                    )}
                </button>
            ) : (
                last &&
                run.kind &&
                run.next === null && (
                    <span className="text-sm text-neutral-500">Nothing left in {kindName(run.kind)}</span>
                )
            )}
            {last && (
                <button
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => current && void exitRun()}
                    className="flex items-center gap-2 rounded bg-neutral-800 px-4 py-2 text-sm text-neutral-200 hover:bg-neutral-700"
                >
                    {key("Space")} Return to lobby
                </button>
            )}
        </div>
    );
}

const bar = (a: CoverageSnap["scope"]) => ({ yes: a.yes, no: a.no, total: a.files });
