// Exports: edited copies of library files, made in the background (see
// main/exports.ts). The queue, the list of made exports, and the short
// "Exported …" note the status row shows after one finishes.
//
// Exporting a file whose edits match an existing export makes nothing new:
// it opens the Exports view on that one.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { DbExport, ExportJob } from "@renderer/shared/types/types";
import { useFolders } from "./FolderContext";

interface ExportsCtx {
    exports: DbExport[];
    jobs: ExportJob[];
    /** "Exported clip.mp4", for a few seconds after one finishes. */
    doneNote: string | null;
    clearDoneNote: () => void;
    /** Starts exporting the file with its saved edits. An error's reason,
     *  or null. */
    startExport: (fileId: number) => Promise<string | null>;
    /** Stops a queued / running export, or clears a failed one. */
    cancelJob: (jobId: number) => void;
    deleteExports: (ids: number[]) => Promise<void>;
    /** Asks for the Exports view (App switches to it), showing `focus`. */
    openExports: (focus?: number) => void;
    /** Bumped by openExports; App follows it. */
    openTick: number;
    /** The export the Exports view should scroll to / mark. */
    focusId: number | null;
}

const Ctx = createContext<ExportsCtx | null>(null);

const DONE_NOTE_MS = 3500;

export function ExportsProvider({ children }: { children: React.ReactNode }): JSX.Element {
    const { rootPath } = useFolders();
    const [exports, setExports] = useState<DbExport[]>([]);
    const [jobs, setJobs] = useState<ExportJob[]>([]);
    const [doneNote, setDoneNote] = useState<string | null>(null);
    const [openTick, setOpenTick] = useState(0);
    const [focusId, setFocusId] = useState<number | null>(null);
    const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const refresh = useCallback(() => {
        window.api.listExports().then(setExports).catch(() => setExports([]));
    }, []);

    useEffect(() => {
        if (!rootPath) {
            setExports([]);
            setJobs([]);
            return;
        }
        refresh();
        window.api.exportJobs().then(setJobs).catch(() => {});
        const offs = [
            window.api.onExportJobs(setJobs),
            window.api.onExportDone(({ export: e }) => {
                refresh();
                if (noteTimer.current) clearTimeout(noteTimer.current);
                setDoneNote(`Exported ${e.filename}`);
                noteTimer.current = setTimeout(() => setDoneNote(null), DONE_NOTE_MS);
            }),
            window.api.onExportsChanged(refresh),
            // Undoing / redoing a delete brings an export back or takes it.
            window.api.onHistoryApplied(refresh),
        ];
        return () => offs.forEach((o) => o());
    }, [rootPath, refresh]);

    const openExports = useCallback((focus?: number) => {
        setFocusId(focus ?? null);
        setOpenTick((n) => n + 1);
    }, []);

    const startExport = useCallback(
        async (fileId: number): Promise<string | null> => {
            try {
                const res = await window.api.startExport(fileId);
                if (res.kind === "error") return res.reason;
                if (res.kind === "existing") openExports(res.export.id);
                return null;
            } catch (err) {
                return String((err as Error)?.message ?? err);
            }
        },
        [openExports],
    );

    const cancelJob = useCallback((jobId: number) => {
        void window.api.cancelExport(jobId);
    }, []);

    const deleteExports = useCallback(
        async (ids: number[]) => {
            await window.api.deleteExports(ids);
            refresh();
        },
        [refresh],
    );

    const clearDoneNote = useCallback(() => setDoneNote(null), []);

    const value = useMemo(
        () => ({
            exports,
            jobs,
            doneNote,
            clearDoneNote,
            startExport,
            cancelJob,
            deleteExports,
            openExports,
            openTick,
            focusId,
        }),
        [exports, jobs, doneNote, clearDoneNote, startExport, cancelJob, deleteExports, openExports, openTick, focusId],
    );
    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useExports(): ExportsCtx {
    const ctx = useContext(Ctx);
    if (!ctx) throw new Error("useExports must be used within ExportsProvider");
    return ctx;
}
