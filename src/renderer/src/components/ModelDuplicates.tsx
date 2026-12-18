import { useCallback, useEffect, useRef, useState } from "react";
import type { DbFile, DuplicateState, View } from "@renderer/shared/types/types";
import { formatFileSize } from "@renderer/lib/media";
import { turnedAspect } from "@renderer/lib/turn";
import { INSPECT_MS, INSPECT_OUT_MS } from "@renderer/lib/inspect";
import { useFolders } from "@renderer/contexts/FolderContext";
import { usePin } from "@renderer/contexts/PinContext";
import { useHistoryVersion } from "@renderer/hooks/useHistoryVersion";
import type { TileShape } from "@renderer/media/MediaLayer";
import { PeekFile, PeekThumb } from "./FolderPeek";
import ConfirmDialog from "./ConfirmDialog";

// Settings → Model: the old Duplicates list, near-copies found on request (the same photo
// resized, re-saved or very slightly cropped; the same video re-encoded, resized
// or trimmed; main/modelLearner.ts). Only shown: nothing is done to them
// unless asked. Hover zoom on the previews; G (or a click) opens one in the
// file view, Q / E through its group.

const button =
    "rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:bg-neutral-800 disabled:opacity-40";

function length(seconds: number): string {
    const s = Math.round(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function ModelDuplicates({ setView }: { setView: (view: View) => void }): JSX.Element {
    const { rootPath, setActiveFolder, setShowUnsorted } = useFolders();
    const { pin } = usePin();
    const [state, setState] = useState<DuplicateState | null>(null);
    useEffect(() => {
        let live = true;
        void window.api.modelDuplicates().then((s) => live && setState(s));
        const off = window.api.onModelDuplicates((s) => live && setState(s));
        return () => {
            live = false;
            off();
        };
    }, []);

    // The groups' files, as they are now (a deleted one leaves its group).
    const [files, setFiles] = useState<Map<number, DbFile>>(new Map());
    const groupsKey = JSON.stringify(state?.groups ?? []);
    useEffect(() => {
        const ids = (state?.groups ?? []).flat();
        if (ids.length === 0) return setFiles(new Map());
        let live = true;
        void window.api.getFilesByIds(ids).then((list) => live && setFiles(new Map(list.map((f) => [f.id, f]))));
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [groupsKey]);
    useEffect(
        () =>
            window.api.onMediaRemoved(({ relativePath }) =>
                setFiles((m) => new Map([...m].filter(([, f]) => f.path !== relativePath))),
            ),
        [],
    );
    // Groups set aside with Ignore (every pair in them); ⌘Z brings one back.
    const [ignored, setIgnored] = useState<Set<string>>(new Set());
    const historyVersion = useHistoryVersion();
    const loadIgnored = useCallback(() => {
        void window.api.getDuplicateIgnores().then((list) => setIgnored(new Set(list)));
    }, []);
    useEffect(loadIgnored, [loadIgnored, historyVersion]);
    const allIgnored = (g: DbFile[]) => {
        const ids = g.map((f) => f.id).sort((x, y) => x - y);
        for (let i = 0; i < ids.length; i++)
            for (let j = i + 1; j < ids.length; j++) if (!ignored.has(`${ids[i]}:${ids[j]}`)) return false;
        return true;
    };
    const groups = (state?.groups ?? [])
        .map((g) => g.map((id) => files.get(id)).filter((f): f is DbFile => !!f && f.status === "active"))
        .filter((g) => g.length > 1 && !allIgnored(g));

    const [deleting, setDeleting] = useState<DbFile | null>(null);
    const toCollection = (f: DbFile) => {
        const folder = f.path.includes("/") ? f.path.split("/")[0] : null;
        setActiveFolder(folder);
        setShowUnsorted(folder === null);
        setView("browse");
    };

    // ── G: a file open over the view, Q / E through its group ──
    const listRef = useRef<HTMLDivElement>(null);
    const [view, setOpened] = useState<{
        file: DbFile;
        files: DbFile[];
        arrive: TileShape | null;
        poster?: string;
        shown: boolean;
        closing: boolean;
    } | null>(null);
    const viewRef = useRef(view);
    viewRef.current = view;
    const tileOf = (file: DbFile): { shape: TileShape; poster: string } | null => {
        const el = listRef.current?.querySelector<HTMLElement>(`[data-peek-id="${file.id}"]`);
        const img = el?.querySelector<HTMLImageElement>("img");
        if (!el || !img?.naturalWidth || !img.naturalHeight) return null;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) return null;
        return { shape: { rect, aspect: turnedAspect(file, img.naturalWidth / img.naturalHeight) }, poster: img.src };
    };
    const groupsRef = useRef(groups);
    groupsRef.current = groups;
    const openFile = (file: DbFile) => {
        if (viewRef.current) return;
        const group = groupsRef.current.find((g) => g.some((f) => f.id === file.id)) ?? [file];
        const t = tileOf(file);
        setOpened({ file, files: group, arrive: t?.shape ?? null, poster: t?.poster, shown: false, closing: false });
    };
    const openRef = useRef(openFile);
    openRef.current = openFile;
    const closeFile = useCallback(() => setOpened((v) => v && { ...v, closing: true }), []);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.code !== "KeyG" || e.metaKey || e.ctrlKey || e.altKey || e.repeat || viewRef.current) return;
            const el = listRef.current?.querySelector<HTMLElement>("[data-peek-id]:hover");
            const id = el ? Number(el.dataset.peekId) : NaN;
            const file = groupsRef.current.flat().find((f) => f.id === id);
            if (!file) return;
            e.preventDefault();
            openRef.current(file);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
    const dimmed = !!view?.shown && !view.closing;

    if (!state) return <></>;
    return (
        <div className="space-y-3">
            <div>
                <h3 className="text-sm font-semibold text-neutral-200">Duplicates</h3>
                <p className="text-xs text-neutral-500">
                    Near-copies: the same photo resized, re-saved or very slightly cropped, the same video re-encoded or
                    trimmed. Files not read yet are left out. Nothing is changed unless you delete one.
                </p>
            </div>
            <div className="flex items-center gap-3">
                {state.running ? (
                    <>
                        <span className="text-xs text-neutral-400">
                            Looking… {state.total > 0 && `${state.done} of ${state.total} possible pairs checked`}
                        </span>
                        <button className={button} onClick={() => void window.api.modelStopDuplicates()}>
                            Stop
                        </button>
                    </>
                ) : (
                    <button className={button} onClick={() => void window.api.modelFindDuplicates()}>
                        {state.groups ? "Look again" : "Look for duplicates"}
                    </button>
                )}
                {!state.running && state.error && <span className="text-xs text-red-400">{state.error}</span>}
                {!state.running && state.groups && !state.error && (
                    <span className="text-xs text-neutral-500">
                        {groups.length === 0
                            ? "None found"
                            : `${groups.length} group${groups.length === 1 ? "" : "s"} · G or click: file view`}
                    </span>
                )}
            </div>
            {rootPath && groups.length > 0 && (
                <div ref={listRef} className="space-y-3">
                    {groups.map((g) => (
                        <div key={g[0].id} className="flex flex-wrap gap-3 rounded-md border border-neutral-800 p-3">
                            <div className="flex w-full justify-end">
                                <button
                                    className="text-[11px] text-neutral-400 hover:text-neutral-200"
                                    title="Don't show this group again"
                                    onClick={() =>
                                        void window.api.ignoreDuplicates(g.map((f) => f.id)).then(loadIgnored)
                                    }
                                >
                                    Ignore
                                </button>
                            </div>
                            {g.map((f) => (
                                <div key={f.id} className="flex w-44 flex-col gap-1">
                                    <div className="cursor-pointer" onClick={() => openFile(f)}>
                                        <PeekThumb file={f} rootPath={rootPath} losing={false} previewOff={!!view} />
                                    </div>
                                    <span className="truncate text-xs text-neutral-200" title={f.path}>
                                        {f.filename}
                                    </span>
                                    <span className="text-[11px] text-neutral-500">
                                        {formatFileSize(f.size)}
                                        {state.lengths[f.id] != null && ` · ${length(state.lengths[f.id])}`}
                                    </span>
                                    <div className="flex items-center gap-2 text-[11px]">
                                        <button
                                            className="truncate text-neutral-400 hover:text-neutral-200"
                                            title="Show in Browse"
                                            onClick={() => toCollection(f)}
                                        >
                                            {f.path.includes("/") ? f.path.split("/")[0] : "Unsorted"}
                                        </button>
                                        <button
                                            className="ml-auto shrink-0 text-red-400 hover:text-red-300"
                                            onClick={() => setDeleting(f)}
                                        >
                                            Delete
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ))}
                </div>
            )}
            {deleting && (
                <ConfirmDialog
                    title="Delete File"
                    message={`Delete "${deleting.filename}"? ⌘Z brings it back until the app quits; then it goes to the Trash.`}
                    confirmText="Delete"
                    onConfirm={() => {
                        const f = deleting;
                        setDeleting(null);
                        void window.api.deleteFiles([f.id]);
                    }}
                    onCancel={() => setDeleting(null)}
                />
            )}
            {view && rootPath && (
                <div className="absolute inset-0 z-30 flex flex-col">
                    <div
                        className="absolute inset-0 bg-neutral-950"
                        style={{
                            opacity: dimmed ? 0.94 : 0,
                            transition: `opacity ${view.closing ? INSPECT_OUT_MS : INSPECT_MS}ms ease-out`,
                        }}
                    />
                    <PeekFile
                        files={view.files}
                        first={view.file}
                        active
                        rootPath={rootPath}
                        setView={setView}
                        onCompare={(f) => {
                            pin(f);
                            setView("compare");
                        }}
                        onClose={closeFile}
                        inspect={{
                            closing: view.closing,
                            onShown: () => setOpened((v) => (v && !v.shown ? { ...v, shown: true } : v)),
                            onClosed: () => setOpened(null),
                            arriveFrom: () => viewRef.current?.arrive ?? null,
                            posterUrl: view.poster,
                            leaveTo: (f) => tileOf(f)?.shape ?? null,
                        }}
                    />
                </div>
            )}
        </div>
    );
}
