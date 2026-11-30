import { useEffect, useRef, useState } from "react";
import type { DbFile, DbTag, FolderNoPreview } from "@renderer/shared/types/types";
import { toThumbnailUrl } from "@renderer/lib/media";
import { plural } from "@renderer/lib/pending";
import { TurnedImg } from "@renderer/lib/turn";
import { FolderRef, TagRef } from "./InlineRefs";

// A look at a collection before ruling a tag out of it, over a pass's lane
// (N; N again applies, Esc goes back). Only still thumbnails: a player here
// would be taken from the lane's own tile.

export interface PeekData {
    folder: string;
    tag: DbTag;
    /** Opened with Shift (a pair's upper tag): the same key applies. */
    upper: boolean;
    preview: FolderNoPreview;
    /** Files that would lose tags, then the ones with no answer yet. */
    losing: DbFile[];
    unanswered: DbFile[];
}

/** Thumbnails added at a time, as the grid scrolls. */
const CHUNK = 150;

export default function FolderNoPeek({
    data,
    onApply,
    onClose,
}: {
    data: PeekData;
    onApply: () => void;
    onClose: () => void;
}): JSX.Element {
    const { folder, tag, upper, preview, losing, unanswered } = data;
    const actions = useRef({ onApply, onClose });
    actions.current = { onApply, onClose };
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            e.stopImmediatePropagation();
            if (e.code === "Escape") {
                e.preventDefault();
                actions.current.onClose();
            } else if (e.code === "KeyN") {
                e.preventDefault();
                if (!e.repeat && e.shiftKey === upper) actions.current.onApply();
            } else if (e.code === "Space" || e.code === "Tab") {
                e.preventDefault();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [upper]);

    const files = [...losing, ...unanswered];
    const [shown, setShown] = useState(CHUNK);
    const endRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = endRef.current;
        if (!el) return;
        const io = new IntersectionObserver(
            (entries) => entries[0].isIntersecting && setShown((n) => n + CHUNK),
            { rootMargin: "400px" },
        );
        io.observe(el);
        return () => io.disconnect();
        // Watched afresh after each chunk: one that doesn't fill the panel
        // leaves the end in view, and no change would be reported.
    }, [shown, files.length]);

    return (
        <div
            data-modal
            className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 p-6"
            onMouseDown={(e) => e.target === e.currentTarget && onClose()}
        >
            <div className="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-neutral-700 bg-neutral-900 shadow-2xl">
                <div className="flex flex-wrap items-center gap-1.5 px-4 py-3 text-sm text-neutral-200">
                    <TagRef name={tag.name} no /> in <FolderRef path={folder} />?
                    <span className="ml-auto text-xs tabular-nums text-neutral-400">
                        {plural(unanswered.length, "file")} with no answer
                    </span>
                </div>
                {(preview.removed.length > 0 || preview.swap) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-3 text-xs text-red-200">
                        {preview.swap && (
                            <span className="flex items-center gap-1.5">
                                Replaces the folder's tag <TagRef name={tag.name} />
                            </span>
                        )}
                        {preview.removed.map((r) => (
                            <span key={r.name} className="flex items-center gap-1.5">
                                Will remove <TagRef name={r.name} /> from {plural(r.files, "file")}
                            </span>
                        ))}
                    </div>
                )}
                <div className="min-h-0 flex-1 overflow-y-auto px-4">
                    <div
                        className="grid gap-1"
                        style={{ gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))" }}
                    >
                        {files.slice(0, shown).map((f, i) => (
                            <PeekThumb key={f.id} file={f} losing={i < losing.length} />
                        ))}
                    </div>
                    {shown < files.length && <div ref={endRef} className="h-4" />}
                </div>
                <div className="px-4 py-2 text-right text-[11px] text-neutral-500">
                    Esc back · {upper ? "⇧N" : "N"} add the no
                </div>
            </div>
        </div>
    );
}

function PeekThumb({ file, losing }: { file: DbFile; losing: boolean }): JSX.Element {
    const [url, setUrl] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        window.api
            .getThumbnailPath(file.content_hash)
            .then((p) => live && p && setUrl(toThumbnailUrl(p)))
            .catch(() => {});
        return () => {
            live = false;
        };
    }, [file.content_hash]);
    return (
        <div className="relative aspect-square overflow-hidden bg-neutral-800">
            {url && (
                <TurnedImg
                    rotation={file.rotation}
                    crop={file.crop}
                    src={url}
                    alt={file.filename}
                    className="h-full w-full object-cover"
                    draggable={false}
                />
            )}
            {losing && <div className="pointer-events-none absolute inset-0 border-2 border-red-500" />}
        </div>
    );
}
