// Exports: the edited copies made with Export (contexts/ExportsContext),
// newest first, and the ones still being made (a progress bar; × stops
// one). They're kept apart from the library: no tags, no edits, shown
// nowhere else. Drag one out of the app; that's what they're for.
//
// Opening one shows it alone: the picture or video, where it came from
// (with a way to that file while it's still in the library) and Delete
// (⌘Z brings it back).

import { useCallback, useEffect, useMemo, useState } from "react";
import type { DbExport, DbFile, ExportJob, View } from "@renderer/shared/types/types";
import { useExports } from "@renderer/contexts/ExportsContext";
import { useFolders } from "@renderer/contexts/FolderContext";
import { usePendingChange } from "@renderer/contexts/PendingChangeContext";
import { formatFileSize, toThumbnailUrl } from "@renderer/lib/media";
import { KEYS, isTyping } from "@renderer/lib/keys";
import { MediaPlayer } from "./MediaPlayer";
import ConfirmDialog from "./ConfirmDialog";
import { TrashIcon } from "./icons/TrashIcon";

/** An export as the player sees it (it only reads these fields). */
function asFile(e: DbExport): DbFile {
    return {
        id: -e.id,
        content_hash: e.content_hash,
        path: e.path,
        filename: e.filename,
        media_type: e.media_type,
        elo_score: 0,
        comparison_count: 0,
        date_indexed: e.created,
        mtime: 0,
        size: e.size,
        status: "active",
        missing_since: null,
        rotation: 0,
        crop: null,
        format: null,
    };
}

function useThumb(hash: string): string | null {
    const [url, setUrl] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        window.api.getThumbnailPath(hash).then((p) => live && setUrl(p ? toThumbnailUrl(p) : null));
        return () => {
            live = false;
        };
    }, [hash]);
    return url;
}

/** "27 Nov" (with the year if it isn't this one). */
function shortDate(sqlDate: string): string {
    const d = new Date(sqlDate.replace(" ", "T") + "Z");
    if (isNaN(d.getTime())) return "";
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}

function ExportTile({ e, onOpen }: { e: DbExport; onOpen: () => void }): JSX.Element {
    const thumb = useThumb(e.content_hash);
    return (
        <div
            data-export-id={e.id}
            className="group relative aspect-square cursor-pointer overflow-hidden rounded-md bg-neutral-800"
            onClick={onOpen}
            draggable
            onDragStart={(ev) => {
                ev.preventDefault();
                window.getSelection()?.removeAllRanges();
                window.api.dragExportOut(e);
            }}
            title={`${e.filename}\nFrom ${e.source_name}`}
        >
            {thumb ? (
                <img src={thumb} alt="" className="h-full w-full object-cover" draggable={false} />
            ) : (
                <div className="flex h-full w-full items-center justify-center text-xs text-neutral-600">
                    {e.media_type === "video" ? "▶" : "?"}
                </div>
            )}
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-2 pb-1.5 pt-6">
                <p className="truncate text-xs font-medium text-white">{e.filename}</p>
                <p className="truncate text-[11px] text-neutral-400">{shortDate(e.created)}</p>
            </div>
            {e.media_type !== "photo" && (
                <span className="absolute right-1.5 top-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                    {e.media_type === "video" ? "VIDEO" : "GIF"}
                </span>
            )}
        </div>
    );
}

function JobTile({ job, onCancel }: { job: ExportJob; onCancel: () => void }): JSX.Element {
    const thumb = useThumb(job.sourceHash);
    const pct = job.progress != null ? Math.round(job.progress * 100) : null;
    const failed = job.state === "failed";
    return (
        <div className="relative aspect-square overflow-hidden rounded-md bg-neutral-800" title={job.error ?? job.name}>
            {thumb && <img src={thumb} alt="" className="h-full w-full object-cover opacity-30" draggable={false} />}
            <div className="absolute inset-0 flex flex-col justify-end p-2">
                <p className="truncate text-xs font-medium text-neutral-200">{job.name}</p>
                <p className={`truncate text-[11px] ${failed ? "text-red-300" : "text-neutral-400"}`}>
                    {failed ? "Couldn't export" : job.state === "queued" ? "Waiting…" : pct != null ? `${pct}%` : "Exporting…"}
                </p>
                {!failed && (
                    <div className="mt-1.5 h-1 overflow-hidden rounded bg-neutral-700">
                        <div
                            className={`h-full bg-sky-400 ${pct == null ? "w-1/3 animate-pulse" : "transition-[width] duration-150"}`}
                            style={pct != null ? { width: `${pct}%` } : undefined}
                        />
                    </div>
                )}
            </div>
            <button
                onClick={onCancel}
                title={failed ? "Clear" : "Stop this export"}
                className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-sm text-neutral-300 hover:bg-black/80 hover:text-white"
            >
                ×
            </button>
        </div>
    );
}

export default function ExportsView({ active, setView }: { active: boolean; setView: (v: View) => void }): JSX.Element {
    const { exports, jobs, cancelJob, deleteExports, focusId, openTick } = useExports();
    const { rootPath } = useFolders();
    const { setOpenFile } = usePendingChange();
    const [openId, setOpenId] = useState<number | null>(null);
    const [confirmDelete, setConfirmDelete] = useState<DbExport | null>(null);

    // Asked to show one (Export on a file already exported that way).
    useEffect(() => {
        if (focusId != null) setOpenId(focusId);
    }, [openTick, focusId]);

    const index = useMemo(() => exports.findIndex((e) => e.id === openId), [exports, openId]);
    const open = index >= 0 ? exports[index] : null;
    // It went (deleted, or undone): back to the grid.
    useEffect(() => {
        if (openId != null && exports.length > 0 && index < 0) setOpenId(null);
    }, [openId, index, exports.length]);

    const step = useCallback(
        (by: number) => {
            if (index < 0) return;
            const next = exports[index + by];
            if (next) setOpenId(next.id);
        },
        [exports, index],
    );

    useEffect(() => {
        if (!active || !open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
            if (document.querySelector("[data-modal]")) return;
            if (e.code === "Escape") setOpenId(null);
            else if (e.code === KEYS.back || e.code === "ArrowLeft") step(-1);
            else if (e.code === KEYS.next || e.code === "ArrowRight") step(1);
            else return;
            e.preventDefault();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [active, open, step]);

    // Where it came from, while that file is still in the library.
    const [source, setSource] = useState<DbFile | null>(null);
    useEffect(() => {
        setSource(null);
        if (!open?.source_id) return;
        let live = true;
        window.api
            .getFilesByIds([open.source_id])
            .then((files) => live && setSource(files.find((f) => f.status === "active") ?? null))
            .catch(() => {});
        return () => {
            live = false;
        };
    }, [open?.id, open?.source_id]);

    const shownJobs = jobs;
    const empty = exports.length === 0 && shownJobs.length === 0;

    if (open && rootPath) {
        return (
            <div className="relative flex min-h-0 flex-1">
                <div className="relative min-h-0 flex-1 bg-black">
                    <MediaPlayer
                        key={open.id}
                        file={asFile(open)}
                        rootPath={rootPath}
                        className="h-full w-full"
                        muted={false}
                        disabled={!active}
                    />
                    <button
                        onClick={() => setOpenId(null)}
                        className="absolute left-3 top-3 z-20 rounded-full bg-black/50 px-3 py-1.5 text-xs text-neutral-300 transition-colors hover:bg-black/70"
                    >
                        ← Exports
                    </button>
                    <div className="absolute right-3 top-3 z-20 rounded-full bg-black/50 px-3 py-1.5 text-xs text-neutral-300">
                        {index + 1} / {exports.length}
                    </div>
                </div>
                <div className="flex w-72 shrink-0 flex-col gap-3 border-l border-neutral-800 bg-neutral-900 px-4 py-4 text-sm">
                    <p className="break-all font-medium text-neutral-200">{open.filename}</p>
                    <p className="text-xs text-neutral-500">
                        {formatFileSize(open.size)} · {shortDate(open.created)}
                    </p>
                    <div className="text-xs text-neutral-400">
                        Exported from <span className="break-all text-neutral-200">{open.source_name}</span>
                    </div>
                    {source && (
                        <button
                            onClick={() => setOpenFile(source)}
                            className="self-start rounded-md bg-neutral-800 px-2.5 py-1 text-xs text-neutral-200 hover:bg-neutral-700"
                        >
                            Go to the source file
                        </button>
                    )}
                    <p className="text-[11px] text-neutral-600">Drag it out of the app to use it.</p>
                    <button
                        onClick={() => setConfirmDelete(open)}
                        className="mt-auto flex items-center gap-1.5 self-start rounded-md px-2 py-1 text-xs text-neutral-400 hover:bg-red-950 hover:text-red-300"
                    >
                        <TrashIcon className="h-4 w-4" /> Delete
                    </button>
                </div>
                {confirmDelete && (
                    <ConfirmDialog
                        title="Delete export"
                        message={`Delete "${confirmDelete.filename}"? ⌘Z brings it back until the app quits; then it goes to the Trash.`}
                        confirmText="Delete"
                        onConfirm={() => {
                            const id = confirmDelete.id;
                            setConfirmDelete(null);
                            step(index < exports.length - 1 ? 1 : -1);
                            void deleteExports([id]);
                        }}
                        onCancel={() => setConfirmDelete(null)}
                    />
                )}
            </div>
        );
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-3 border-b border-neutral-800 px-5 py-3">
                <h2 className="text-sm font-semibold text-neutral-200">Exports</h2>
                <span className="text-xs text-neutral-500">
                    Edited copies. The source files stay as they are. Drag one out of the app to use it.
                </span>
            </div>
            {empty ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-neutral-500">
                    <p>No exports yet.</p>
                    <button className="text-xs text-neutral-400 underline hover:text-neutral-200" onClick={() => setView("browse")}>
                        Back to Browse
                    </button>
                </div>
            ) : (
                <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))" }}>
                        {shownJobs.map((j) => (
                            <JobTile key={`j${j.id}`} job={j} onCancel={() => cancelJob(j.id)} />
                        ))}
                        {exports.map((e) => (
                            <ExportTile key={e.id} e={e} onOpen={() => setOpenId(e.id)} />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
