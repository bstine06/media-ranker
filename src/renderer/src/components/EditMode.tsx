// Edit mode (the file view): the file's edits as a draft — crop, rotation,
// format — changed on the picture and in the edits menu (in place of the tag
// panel's lower part), kept with Done (Enter) as one undo step, or thrown
// away with Cancel (Esc). While it's on, the picture shows whole (turned as
// the draft says) with the crop box over it; videos keep playing.
//
// The crop is kept in the file frame (lib/edits), so turning keeps the same
// region; the box is drawn and dragged in the shown frame.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DbFile } from "@renderer/shared/types/types";
import {
    FULL,
    PRESETS,
    clampRect,
    cropRaw,
    family,
    fitRatio,
    formatLabel,
    isFull,
    ownExt,
    savedCrop,
    toFile,
    toShown,
    type Preset,
    type Rect,
} from "@renderer/lib/edits";
import { setUndoOverride } from "@renderer/lib/undoOverride";
import { RotateIcon } from "./icons/RotateIcon";

export interface Draft {
    fileId: number;
    rotation: number;
    /** File frame. */
    crop: Rect;
    /** Null: the file's own format. */
    format: string | null;
    preset: Preset["ratio"];
}

export interface EditSession {
    draft: Draft | null;
    start: () => void;
    cancel: () => void;
    done: () => Promise<void>;
    /** A change to the draft; `commit` (default) makes it an undo step of
     *  the draft (a drag commits once, at its end). */
    change: (patch: Partial<Omit<Draft, "fileId">>, commit?: boolean) => void;
    /** The picture's own shape (unturned width / height), once measured. */
    natural: number | null;
    setNatural: (n: number | null) => void;
    saving: boolean;
}

function draftOf(file: DbFile): Draft {
    return {
        fileId: file.id,
        rotation: file.rotation % 4,
        crop: savedCrop(file),
        format: file.format && family(file.format) !== family(ownExt(file)) ? file.format : null,
        preset: null,
    };
}

export function useEditSession(file: DbFile | null): EditSession {
    const [draft, setDraft] = useState<Draft | null>(null);
    const [natural, setNatural] = useState<number | null>(null);
    const [saving, setSaving] = useState(false);
    // The draft's own undo: the drafts before each step, and those undone.
    const past = useRef<Draft[]>([]);
    const future = useRef<Draft[]>([]);
    // The draft as it was when the current drag started.
    const dragFrom = useRef<Draft | null>(null);
    const draftRef = useRef(draft);
    draftRef.current = draft;

    const start = useCallback(() => {
        if (!file) return;
        past.current = [];
        future.current = [];
        setDraft(draftOf(file));
    }, [file]);
    const cancel = useCallback(() => {
        setDraft(null);
        dragFrom.current = null;
    }, []);

    // The file went (deleted) or another came on screen: the draft is off.
    useEffect(() => {
        if (draft && file?.id !== draft.fileId) setDraft(null);
    }, [file?.id, draft]);

    const change = useCallback((patch: Partial<Omit<Draft, "fileId">>, commit = true) => {
        const cur = draftRef.current;
        if (!cur) return;
        if (!commit) {
            if (!dragFrom.current) dragFrom.current = cur;
        } else {
            past.current.push(dragFrom.current ?? cur);
            future.current = [];
            dragFrom.current = null;
        }
        const next = { ...cur, ...patch };
        draftRef.current = next;
        setDraft(next);
    }, []);

    // ⌘Z / ⇧⌘Z step the draft while it's open, not the app's history.
    const open = !!draft;
    useEffect(() => {
        if (!open) return;
        return setUndoOverride((action) => {
            const cur = draftRef.current;
            if (!cur) return "empty";
            const [from, to] = action === "undo" ? [past, future] : [future, past];
            const prev = from.current.pop();
            if (!prev) return "empty";
            to.current.push(cur);
            draftRef.current = prev;
            setDraft(prev);
            return "done";
        });
    }, [open]);

    const done = useCallback(async () => {
        const d = draftRef.current;
        if (!d || !file || saving) return;
        const unchangedCrop =
            Math.abs(d.crop.x - savedCrop(file).x) < 1e-6 &&
            Math.abs(d.crop.y - savedCrop(file).y) < 1e-6 &&
            Math.abs(d.crop.w - savedCrop(file).w) < 1e-6 &&
            Math.abs(d.crop.h - savedCrop(file).h) < 1e-6;
        // The crop's shape needs the picture's; unmeasured, an untouched
        // crop stays as it was.
        const crop = unchangedCrop ? file.crop : natural ? cropRaw(d.crop, natural) : file.crop;
        const format = d.format && family(d.format) !== family(ownExt(file)) ? d.format : null;
        const same = crop === file.crop && d.rotation === file.rotation % 4 && format === (file.format ?? null);
        if (same) {
            setDraft(null);
            return;
        }
        setSaving(true);
        try {
            await window.api.setFileEdits(file.id, { rotation: d.rotation, crop, format });
            setDraft(null);
        } catch (err) {
            console.error("Saving edits failed:", err);
        } finally {
            setSaving(false);
        }
    }, [file, natural, saving]);

    return { draft, start, cancel, done, change, natural, setNatural, saving };
}

// ── The crop box ────────────────────────────────────────────────────────────

/** How far in from the crop's edges they can be taken (px); OUT: and out
 *  past them (where the visible corner squares reach). */
const GRAB = 40;
const OUT = 6;

type Handle = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const MIN_PX = 16;

/**
 * The crop box over the picture: `pic` is the picture's rect (px, inside
 * the overlay's box), shown whole and turned as the draft says.
 */
export function CropOverlay({
    pic,
    session,
}: {
    pic: { left: number; top: number; width: number; height: number };
    session: EditSession;
}): JSX.Element | null {
    const d = session.draft;
    const shiftRef = useRef(false);
    useEffect(() => {
        const k = (e: KeyboardEvent) => (shiftRef.current = e.shiftKey);
        window.addEventListener("keydown", k);
        window.addEventListener("keyup", k);
        return () => {
            window.removeEventListener("keydown", k);
            window.removeEventListener("keyup", k);
        };
    }, []);
    if (!d) return null;
    const shown = toShown(d.rotation, d.crop);
    const box = {
        left: pic.left + shown.x * pic.width,
        top: pic.top + shown.y * pic.height,
        width: shown.w * pic.width,
        height: shown.h * pic.height,
    };

    const onDown = (handle: Handle) => (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startY = e.clientY;
        const s0 = { ...box };
        // Locked shape (px): the preset's, or the box's own with Shift.
        const presetRatio =
            d.preset === "original" ? pic.width / pic.height : typeof d.preset === "number" ? d.preset : null;
        const W = pic.width;
        const H = pic.height;
        const toRect = (b: { left: number; top: number; width: number; height: number }): Rect =>
            clampRect({ x: (b.left - pic.left) / W, y: (b.top - pic.top) / H, w: b.width / W, h: b.height / H });
        let last: Rect | null = null;
        const move = (ev: PointerEvent) => {
            const dx = ev.clientX - startX;
            const dy = ev.clientY - startY;
            const ratio = presetRatio ?? (shiftRef.current || ev.shiftKey ? s0.width / s0.height : null);
            let { left, top, width, height } = s0;
            const minL = pic.left;
            const minT = pic.top;
            const maxR = pic.left + W;
            const maxB = pic.top + H;
            if (handle === "move") {
                left = Math.min(maxR - width, Math.max(minL, s0.left + dx));
                top = Math.min(maxB - height, Math.max(minT, s0.top + dy));
            } else {
                const right0 = s0.left + s0.width;
                const bottom0 = s0.top + s0.height;
                let l = s0.left;
                let t = s0.top;
                let r = right0;
                let b = bottom0;
                if (handle.includes("w")) l = Math.min(r - MIN_PX, Math.max(minL, s0.left + dx));
                if (handle.includes("e")) r = Math.max(l + MIN_PX, Math.min(maxR, right0 + dx));
                if (handle.includes("n")) t = Math.min(b - MIN_PX, Math.max(minT, s0.top + dy));
                if (handle.includes("s")) b = Math.max(t + MIN_PX, Math.min(maxB, bottom0 + dy));
                if (ratio) {
                    const corner = handle.length === 2;
                    let w = r - l;
                    let h = b - t;
                    if (corner) {
                        // The side that moved more leads.
                        if (w / h > ratio) w = h * ratio;
                        else h = w / ratio;
                        // Anchored at the opposite corner, within bounds.
                        const ax = handle.includes("w") ? right0 : s0.left;
                        const ay = handle.includes("n") ? bottom0 : s0.top;
                        const roomX = handle.includes("w") ? ax - minL : maxR - ax;
                        const roomY = handle.includes("n") ? ay - minT : maxB - ay;
                        const k = Math.min(1, roomX / w, roomY / h);
                        w *= k;
                        h *= k;
                        l = handle.includes("w") ? ax - w : ax;
                        r = l + w;
                        t = handle.includes("n") ? ay - h : ay;
                        b = t + h;
                    } else if (handle === "e" || handle === "w") {
                        // Width leads; height follows, centred.
                        h = w / ratio;
                        const cy = s0.top + s0.height / 2;
                        if (h > H) {
                            h = H;
                            w = h * ratio;
                            if (handle === "w") l = r - w;
                            else r = l + w;
                        }
                        t = Math.min(maxB - h, Math.max(minT, cy - h / 2));
                        b = t + h;
                    } else {
                        w = h * ratio;
                        const cx = s0.left + s0.width / 2;
                        if (w > W) {
                            w = W;
                            h = w / ratio;
                            if (handle === "n") t = b - h;
                            else b = t + h;
                        }
                        l = Math.min(maxR - w, Math.max(minL, cx - w / 2));
                        r = l + w;
                    }
                }
                left = l;
                top = t;
                width = r - l;
                height = b - t;
            }
            last = toRect({ left, top, width, height });
            session.change({ crop: toFile(d.rotation, last) }, false);
        };
        const up = () => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", up);
            window.removeEventListener("pointercancel", up);
            if (last) session.change({ crop: toFile(d.rotation, last) }, true);
        };
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", up);
    };

    const handleCls = "pointer-events-none absolute h-3 w-3 rounded-sm border border-neutral-900 bg-white shadow";
    // The grab zones' depth into the box (px), across and down.
    const gx = Math.min(GRAB, box.width / 3);
    const gy = Math.min(GRAB, box.height / 3);
    return (
        <div className="pointer-events-none absolute inset-0 z-10 select-none">
            {/* The dimmed outside: four bands around the box. */}
            <div className="absolute bg-black/60" style={{ left: pic.left, top: pic.top, width: pic.width, height: box.top - pic.top }} />
            <div
                className="absolute bg-black/60"
                style={{ left: pic.left, top: box.top + box.height, width: pic.width, height: pic.top + pic.height - box.top - box.height }}
            />
            <div className="absolute bg-black/60" style={{ left: pic.left, top: box.top, width: box.left - pic.left, height: box.height }} />
            <div
                className="absolute bg-black/60"
                style={{ left: box.left + box.width, top: box.top, width: pic.left + pic.width - box.left - box.width, height: box.height }}
            />
            <div
                className="pointer-events-auto absolute cursor-move border border-white/90 shadow-[0_0_0_1px_rgba(0,0,0,0.5)]"
                style={box}
                onPointerDown={onDown("move")}
            >
                {/* Thirds. */}
                <div className="pointer-events-none absolute inset-0">
                    <div className="absolute inset-y-0 left-1/3 w-px bg-white/30" />
                    <div className="absolute inset-y-0 left-2/3 w-px bg-white/30" />
                    <div className="absolute inset-x-0 top-1/3 h-px bg-white/30" />
                    <div className="absolute inset-x-0 top-2/3 h-px bg-white/30" />
                </div>
                {/* Grab zones: GRAB px in from each edge (a little out too),
                    so an edge at the top of a full screen, under the menu
                    bar's reveal, is still easy to take. A small crop keeps
                    its middle third for moving. */}
                <div className="absolute cursor-ns-resize" style={{ top: -OUT, left: gx, right: gx, height: gy + OUT }} onPointerDown={onDown("n")} />
                <div className="absolute cursor-ns-resize" style={{ bottom: -OUT, left: gx, right: gx, height: gy + OUT }} onPointerDown={onDown("s")} />
                <div className="absolute cursor-ew-resize" style={{ left: -OUT, top: gy, bottom: gy, width: gx + OUT }} onPointerDown={onDown("w")} />
                <div className="absolute cursor-ew-resize" style={{ right: -OUT, top: gy, bottom: gy, width: gx + OUT }} onPointerDown={onDown("e")} />
                {(["nw", "ne", "sw", "se"] as const).map((c) => (
                    <div
                        key={c}
                        className={`absolute ${c === "nw" || c === "se" ? "cursor-nwse-resize" : "cursor-nesw-resize"}`}
                        style={{
                            [c.includes("n") ? "top" : "bottom"]: -OUT,
                            [c.includes("w") ? "left" : "right"]: -OUT,
                            width: gx + OUT,
                            height: gy + OUT,
                        }}
                        onPointerDown={onDown(c)}
                    >
                        <div
                            className={`${handleCls} ${c.includes("n") ? "top-0" : "bottom-0"} ${c.includes("w") ? "left-0" : "right-0"}`}
                        />
                    </div>
                ))}
            </div>
        </div>
    );
}

// ── The edits menu ──────────────────────────────────────────────────────────

type Plan = { ok: true; lossy: boolean; larger: boolean } | { ok: false; reason: string };

/** In place of the tag panel's lower part while editing. */
export function EditsMenu({ file, session }: { file: DbFile; session: EditSession }): JSX.Element | null {
    const d = session.draft;
    const [choices, setChoices] = useState<string[]>([]);
    useEffect(() => {
        let live = true;
        window.api.formatChoices(file.media_type).then((c) => live && setChoices(c));
        return () => {
            live = false;
        };
    }, [file.media_type]);

    // The warnings: how writing the draft would go, asked a moment after
    // it settles.
    const [plan, setPlan] = useState<Plan | null>(null);
    const n = session.natural;
    const planKey = d ? JSON.stringify([d.rotation, d.crop, d.format, n]) : "";
    useEffect(() => {
        if (!d) return;
        let live = true;
        const t = setTimeout(() => {
            const crop = n ? cropRaw(d.crop, n) : isFull(d.crop) ? null : file.crop;
            window.api
                .editPlan(file.id, { rotation: d.rotation, crop, format: d.format })
                .then((p) => live && setPlan(p))
                .catch(() => live && setPlan(null));
        }, 200);
        return () => {
            live = false;
            clearTimeout(t);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [planKey, file.id]);

    const own = ownExt(file);
    const formats = useMemo(() => {
        const list = [own, ...choices.filter((c) => family(c) !== family(own))];
        return list;
    }, [own, choices]);

    if (!d) return null;
    const shownShape = n ? (d.rotation % 2 ? 1 / n : n) : null;

    const pickPreset = (p: Preset) => {
        if (p.ratio === null || !shownShape) {
            session.change({ preset: p.ratio });
            return;
        }
        const ratio = p.ratio === "original" ? shownShape : p.ratio;
        const around = toShown(d.rotation, d.crop);
        const shown = p.ratio === "original" ? FULL : fitRatio(ratio, shownShape, around);
        session.change({ preset: p.ratio, crop: toFile(d.rotation, shown) });
    };
    const turn = (by: number) => session.change({ rotation: (((d.rotation + by) % 4) + 4) % 4 });

    const ownFmt = (ext: string) => family(ext) === family(own);
    const warnings: string[] = [];
    if (plan && !plan.ok) warnings.push(plan.reason);
    if (plan?.ok && plan.lossy) {
        warnings.push(
            file.media_type === "video"
                ? "Exporting or baking re-encodes the video, which loses a little quality."
                : file.media_type === "gif"
                  ? "Exporting or baking re-colours the GIF, which can lose a little quality."
                  : "Exporting or baking re-saves the picture, which loses a little quality.",
        );
    }
    if (plan?.ok && plan.larger) {
        warnings.push(
            `Larger file: ${formatLabel(d.format ?? own)} is usually several times the size of ${formatLabel(own)}.`,
        );
    }

    const section = "px-4 pt-3 pb-1 text-[11px] uppercase tracking-wider text-neutral-500";
    const chip = (on: boolean) =>
        `rounded-md px-2 py-1 text-xs transition-colors ${
            on ? "bg-neutral-200 text-neutral-900" : "bg-neutral-800 text-neutral-300 hover:bg-neutral-700"
        }`;
    return (
        <div className="flex flex-col pb-4">
            <p className={section}>Crop</p>
            <div className="flex flex-wrap gap-1 px-3">
                {PRESETS.map((p) => (
                    <button key={p.label} className={chip(d.preset === p.ratio)} onClick={() => pickPreset(p)}>
                        {p.label}
                    </button>
                ))}
            </div>
            <div className="px-3 pt-1.5">
                <button
                    disabled={isFull(d.crop)}
                    onClick={() => session.change({ crop: FULL, preset: null })}
                    className="rounded-md px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200 disabled:cursor-default disabled:text-neutral-600 disabled:hover:bg-transparent"
                >
                    Reset crop
                </button>
                <p className="px-2 pt-1 text-[11px] text-neutral-600">Hold Shift while dragging to keep the shape.</p>
            </div>

            <p className={section}>Rotate</p>
            <div className="flex gap-1 px-3">
                <button
                    onClick={() => turn(1)}
                    title="Rotate left (R)"
                    className="rounded-md bg-neutral-800 p-1.5 text-neutral-300 hover:bg-neutral-700 hover:text-white"
                >
                    <RotateIcon className="h-4 w-4" />
                </button>
                <button
                    onClick={() => turn(-1)}
                    title="Rotate right"
                    className="rounded-md bg-neutral-800 p-1.5 text-neutral-300 hover:bg-neutral-700 hover:text-white"
                >
                    <RotateIcon className="h-4 w-4 -scale-x-100" />
                </button>
            </div>

            {formats.length > 1 && (
                <>
                    <p className={section}>Format</p>
                    <div className="flex flex-wrap gap-1 px-3">
                        {formats.map((ext) => {
                            const on = d.format ? family(d.format) === family(ext) : ownFmt(ext);
                            return (
                                <button
                                    key={ext}
                                    className={chip(on)}
                                    onClick={() => session.change({ format: ownFmt(ext) ? null : ext })}
                                    title={ownFmt(ext) ? "The file's own format" : undefined}
                                >
                                    {formatLabel(ext)}
                                    {ownFmt(ext) && <span className="opacity-60"> (own)</span>}
                                </button>
                            );
                        })}
                    </div>
                </>
            )}

            {warnings.length > 0 && (
                <div className="mx-3 mt-3 space-y-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                    {warnings.map((w) => (
                        <p key={w} className="text-[11px] text-amber-200/90">
                            {w}
                        </p>
                    ))}
                </div>
            )}

            <div className="mt-4 flex gap-2 px-3">
                <button
                    onClick={session.cancel}
                    className="flex-1 rounded-md bg-neutral-800 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-700"
                    title="Throw the changes away (Esc)"
                >
                    Cancel
                </button>
                <button
                    onClick={() => void session.done()}
                    disabled={session.saving}
                    className="flex-1 rounded-md bg-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-white disabled:opacity-60"
                    title="Keep the changes (Enter)"
                >
                    Done
                </button>
            </div>
        </div>
    );
}
