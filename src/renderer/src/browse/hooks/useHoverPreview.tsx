import { useRef, useState, useCallback, useEffect } from "react";
import type { DbFile } from "@renderer/shared/types/types";
import { editedSize } from "@renderer/lib/turn";
import { dropPreload, isImageReady, preloadImage } from "@renderer/lib/imageCache";
import { toMediaUrl } from "@renderer/lib/media";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useSettings } from "../../contexts/SettingsContext";
import HoverPreview from "../components/HoverPreview";

export interface PreviewState {
    anchorY: number;
    tileRight: number;
    tileLeft: number;
    naturalW: number | null;
    naturalH: number | null;
}

export interface PreviewLayout {
    x: number;
    y: number;
    width: number;
    height: number;
}

function computeLayout(state: PreviewState): PreviewLayout {
    const maxW = window.innerWidth * 0.75;
    const maxH = window.innerHeight * 0.75;

    const natW = state.naturalW ?? 1600;
    const natH = state.naturalH ?? 900;

    const scale = Math.min(maxW / natW, maxH / natH);
    const width = natW * scale;
    const height = natH * scale;

    const spaceRight = window.innerWidth - state.tileRight;
    const x =
        spaceRight > width + 16
            ? state.tileRight + 8
            : state.tileLeft - width - 8;

    const y = Math.min(state.anchorY, window.innerHeight - height - 16);

    return {
        x: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
        y: Math.max(8, y),
        width,
        height,
    };
}

// ── Drag suppression ────────────────────────────────────────────────────────
// No hover previews while a file is being dragged (tile → sidebar folder, or
// from Finder). Drag events keep firing while a drag is over the window, so
// "dragging" = a drag event within the last DRAG_GRACE_MS.
const DRAG_GRACE_MS = 300;
let lastDragActivity = -Infinity;
const markDragActivity = () => {
    lastDragActivity = performance.now();
};
window.addEventListener("dragstart", markDragActivity, true);
window.addEventListener("dragenter", markDragActivity, true);
window.addEventListener("dragover", markDragActivity, true);
const isDragging = () => performance.now() - lastDragActivity < DRAG_GRACE_MS;

/** A picture starts loading once the mouse has rested this long on it, so
 *  it has a head start on the zoom (and sweeping across tiles loads nothing). */
const REST_MS = 80;

/** `off`: none at all meanwhile (a file view is up): a pending one is
 *  dropped, and one needs a fresh hover after. */
export function useHoverPreview(delayMs = 200, off = false, file: DbFile | null = null) {
    const { hoverPreviewEnabled } = useSettings();
    const offRef = useRef(off);
    offRef.current = off;
    const [preview, setPreview] = useState<PreviewState | null>(null);

    const previewRef = useRef<PreviewState | null>(null);
    const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const elementRef = useRef<HTMLElement | null>(null);

    const fileRef = useRef(file);
    fileRef.current = file;
    const { rootPath } = useFolders();
    const restTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const loadingUrl = useRef<string | null>(null);
    const stopLoading = useCallback(() => {
        if (restTimer.current) clearTimeout(restTimer.current);
        if (loadingUrl.current) dropPreload(loadingUrl.current);
        loadingUrl.current = null;
    }, []);
    // The zoom's shape from the start: the tile's thumbnail has it.
    const shapeNow = (): Pick<PreviewState, "naturalW" | "naturalH"> => {
        const img = elementRef.current?.querySelector("img");
        const f = fileRef.current;
        if (!f || !img?.naturalWidth || !img.naturalHeight) return { naturalW: null, naturalH: null };
        const [naturalW, naturalH] = editedSize(f, img.naturalWidth, img.naturalHeight);
        return { naturalW, naturalH };
    };

    const clearPreview = useCallback(() => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        stopLoading();
        previewRef.current = null;
        setPreview(null);
    }, [stopLoading]);
    // Scrolled away (or the view gone) under the mouse: no leave comes.
    useEffect(() => clearPreview, [clearPreview]);

    useEffect(() => {
  if (!hoverPreviewEnabled) {
    clearPreview()
    return
  }
  if (isHoveringRef.current) {
    const rect = elementRef.current?.getBoundingClientRect()
    if (!rect) return
    const state: PreviewState = {
      anchorY: rect.top,
      tileRight: rect.right,
      tileLeft: rect.left,
      ...shapeNow(),
    }
    previewRef.current = state
    setPreview(state)
  }
}, [hoverPreviewEnabled, clearPreview])

    const isHoveringRef = useRef(false);

    // Switched off: drop it (and any pending one).
    useEffect(() => {
        if (off) clearPreview();
    }, [off, clearPreview]);

    // Close an open preview as soon as a drag passes over the window.
    useEffect(() => {
        if (!preview) return;
        const onDrag = () => clearPreview();
        window.addEventListener("dragstart", onDrag, true);
        window.addEventListener("dragover", onDrag, true);
        return () => {
            window.removeEventListener("dragstart", onDrag, true);
            window.removeEventListener("dragover", onDrag, true);
        };
    }, [preview, clearPreview]);

    const handleMouseEnter = useCallback(() => {
      isHoveringRef.current = true;
        if (!hoverPreviewEnabled || isDragging() || offRef.current) return;
        const rect = elementRef.current?.getBoundingClientRect();
        if (!rect) return;

        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        stopLoading();
        const f = fileRef.current;
        if (f && rootPath && f.media_type !== "video") {
            const url = toMediaUrl(rootPath, f.path, f.content_hash);
            restTimer.current = setTimeout(() => {
                if (isDragging() || offRef.current || isImageReady(url)) return;
                loadingUrl.current = url;
                void preloadImage(url);
            }, REST_MS);
        }
        hoverTimer.current = setTimeout(() => {
            if (isDragging() || offRef.current) return;
            const state: PreviewState = {
                anchorY: rect.top,
                tileRight: rect.right,
                tileLeft: rect.left,
                ...shapeNow(),
            };
            previewRef.current = state;
            setPreview(state);
        }, delayMs);
    }, [hoverPreviewEnabled, delayMs, rootPath, stopLoading]);

    const handleMouseLeave = useCallback(() => {
        isHoveringRef.current = false;
        // Always cancel a pending timer, even if previews were just disabled.
        clearPreview();
    }, [clearPreview]);

    const handleNaturalSize = useCallback((w: number, h: number) => {
        if (!previewRef.current) return;
        const updated = { ...previewRef.current, naturalW: w, naturalH: h };
        previewRef.current = updated;
        setPreview(updated);
    }, []);

    const layout = preview ? computeLayout(preview) : null;

    // The zoom itself, for the caller to put next to its thumbnail.
    const zoom =
        preview && layout && !off && file && rootPath ? (
            <HoverPreview
                file={file}
                fullUrl={toMediaUrl(rootPath, file.path, file.content_hash)}
                x={layout.x}
                y={layout.y}
                width={layout.width}
                height={layout.height}
                onNaturalSize={handleNaturalSize}
            />
        ) : null;

    return { elementRef, handleMouseEnter, handleMouseLeave, zoom };
}
