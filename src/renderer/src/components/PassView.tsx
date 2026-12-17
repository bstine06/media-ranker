import React, { useCallback, useEffect, useRef, useState } from "react";
import type { DbFile, View } from "@renderer/shared/types/types";
import { useFolders } from "@renderer/contexts/FolderContext";
import { isRunning, usePass } from "@renderer/contexts/PassContext";
import { useTagPointer } from "@renderer/contexts/TagPointerContext";
import { usePin } from "@renderer/contexts/PinContext";
import { useInspectKeys } from "./lane";
import PassLobby from "./PassLobby";
import PassRun from "./PassRun";
import CullRun from "./CullRun";
import DupRun from "./DupRun";
import { startDupRound, type DupRound } from "@renderer/lib/dupRound";
import { type CullRound, cullFromSaved, cullToSaved, heldRound, savedCullIds } from "@renderer/lib/cull";
import { HELD_CULL_EVENT } from "@renderer/lib/heldCull";
import SingleFileView from "./SingleFileView";
import { INSPECT_MS, INSPECT_OUT_MS } from "@renderer/lib/inspect";

// Pass: going through a fixed list of files, one tag at a time (see
// PassContext). Its own view, next to Sweep. With a pass under way, leaving
// pauses it where it is (still mounted) and coming back goes on; otherwise it
// opens the lobby. Exit (in the strip) goes to the lobby, which offers to
// resume it.

export default function PassView({
    active,
    setView,
}: {
    active: boolean;
    setView: (view: View) => void;
}): JSX.Element {
    const { rootPath } = useFolders();
    const { lobby, run, runActive, enterPass, leaveRun, loaded } = usePass();
    const { pickingRef } = useTagPointer();
    const { pin } = usePin();
    // G: a file open in the file view over the run, as an inspection (as
    // over Compare): the run stays on screen, dimmed, and the current tile's
    // very player flies to the file view and back on closing.
    const [inspect, setInspect] = useState<{ file: DbFile; closing: boolean; shown: boolean } | null>(null);
    const openInspected = useCallback(
        (file: DbFile) => setInspect((i) => i ?? { file, closing: false, shown: false }),
        [],
    );

    // A cull round (see lib/cull): kept while away from the view and across
    // restarts (saved in the library), dropped on Exit or once its files
    // are deleted.
    const [cull, setCull] = useState<CullRound | null>(null);
    // The library whose saved round has been read: only then is it saved.
    const cullLoadedFor = useRef<string | null>(null);
    useEffect(() => {
        setCull(null);
        cullLoadedFor.current = null;
        if (!rootPath) return;
        let gone = false;
        (async () => {
            const json = await window.api.loadCullRound();
            const ids = json ? savedCullIds(json) : [];
            const round = json && ids.length > 0 ? cullFromSaved(json, await window.api.getFilesByIds(ids)) : null;
            if (gone) return;
            if (json && !round) window.api.clearCullRound().catch(() => {});
            if (round) setCull(round);
            cullLoadedFor.current = rootPath;
        })().catch((err) => console.error("Couldn't read the saved cull round:", err));
        return () => {
            gone = true;
        };
    }, [rootPath]);
    useEffect(() => {
        if (!rootPath || cullLoadedFor.current !== rootPath) return;
        const t = setTimeout(() => {
            if (cull) window.api.saveCullRound(cullToSaved(cull)).catch(() => {});
            else window.api.clearCullRound().catch(() => {});
        }, 250);
        return () => clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cull]);

    // A duplicates round (lib/dupRound): kept while away from the view, not
    // across restarts; dropped on Exit or once it's finished.
    const [dup, setDup] = useState<DupRound | null>(null);
    useEffect(() => setDup(null), [rootPath]);

    // Cull first: a folder's held files (main/held.ts), started from Browse.
    // Its place is saved per folder; Exit leaves it for later, finishing
    // deletes the marked files and releases the rest.
    const [held, setHeld] = useState<{ folder: string; round: CullRound } | null>(null);
    useEffect(() => setHeld(null), [rootPath]);
    useEffect(() => {
        const onStart = (e: Event) => {
            const folder = (e as CustomEvent<{ folder: string }>).detail?.folder ?? "";
            void Promise.all([window.api.loadHeldCull(folder), window.api.heldFiles(folder)])
                .then(([json, files]) => {
                    const round = heldRound(json, files);
                    if (round) setHeld({ folder, round });
                })
                .catch((err) => console.error("Couldn't start the cull:", err));
        };
        window.addEventListener(HELD_CULL_EVENT, onStart);
        return () => window.removeEventListener(HELD_CULL_EVENT, onStart);
    }, []);
    useEffect(() => {
        if (!held) return;
        const t = setTimeout(() => {
            window.api.saveHeldCull(held.folder, cullToSaved(held.round)).catch(() => {});
        }, 250);
        return () => clearTimeout(t);
    }, [held]);
    const setHeldRound = useCallback<React.Dispatch<React.SetStateAction<CullRound | null>>>(
        (next) =>
            setHeld((h) => {
                if (!h) return h;
                const round = typeof next === "function" ? next(h.round) : next;
                return round ? { ...h, round } : null;
            }),
        [],
    );
    const finishHeld = useCallback(async (folder: string, deleteIds: number[]) => {
        const failed = await window.api.finishHeldCull(folder, deleteIds);
        if (failed.length > 0) console.error("Couldn't delete:", failed);
        setHeld(null);
    }, []);

    // The same over a pass's look at a collection (N): that one closes it.
    const [peekFile, setPeekFile] = useState<{ close: () => void } | null>(null);
    const onPeekFile = useCallback((close: (() => void) | null) => setPeekFile(close && { close }), []);

    // Leaving the view pauses the run; coming back goes on with it (or opens
    // the lobby), once the library's saved one has been read.
    useEffect(() => {
        if (!active) {
            leaveRun();
            setInspect(null);
        } else if (loaded && !lobby && !runActive) {
            enterPass();
        }
    }, [active, lobby, runActive, enterPass, leaveRun, loaded]);

    const toCompare = useCallback(
        (file: DbFile) => {
            pin(file);
            setView("compare");
        },
        [pin, setView],
    );

    // Closing: the file view's spot goes, so the player flies back to its
    // tile; done once it has landed.
    const closeInspected = useCallback(() => setInspect((i) => (i && !i.closing ? { ...i, closing: true } : i)), []);
    const onInspectShown = useCallback(() => setInspect((i) => (i && !i.shown ? { ...i, shown: true } : i)), []);
    const onInspectClosed = useCallback(() => setInspect(null), []);
    const inspecting = !!inspect && !inspect.closing;
    const dimmed = !!inspect?.shown && !inspect.closing;
    const fadeMs = inspect?.closing ? INSPECT_OUT_MS : INSPECT_MS;
    // The run's pieces on the media go above the flight meanwhile, fading
    // with the dim (see Liftable).
    const liftFade = inspect ? { opacity: dimmed ? 0 : 1, ms: fadeMs } : null;
    useInspectKeys({
        active: active && ((!!run && runActive) || !!cull || !!held || !!dup),
        pickingRef,
        inspected: !!inspect || !!peekFile,
        closeInspected: peekFile?.close ?? closeInspected,
    });

    // Once it's been on screen it stays mounted, also while another view is
    // up (a saved run isn't, before Pass is first opened).
    const going = !!run && !lobby && (runActive || isRunning(run));
    const [openedFor, setOpenedFor] = useState<string | null>(null);
    useEffect(() => {
        if (active && going) setOpenedFor(rootPath);
    }, [active, going, rootPath]);
    const running = going && (active || openedFor === rootPath) && !cull && !held && !dup;
    const shownCull = held ? null : cull;
    const shownDup = held || shownCull ? null : dup;
    return (
        <div className="relative flex flex-1 flex-col overflow-hidden bg-neutral-950">
            {!running && !shownCull && !held && !shownDup && !inspect && (
                <PassLobby
                    active={active}
                    onStartCull={setCull}
                    onStartDuplicates={(groups) => setDup(startDupRound(groups))}
                />
            )}
            {shownDup && rootPath && (
                <div
                    className="flex flex-1 flex-col overflow-hidden"
                    style={{ opacity: dimmed ? 0.06 : 1, transition: `opacity ${fadeMs}ms ease-out` }}
                >
                    <DupRun
                        round={shownDup}
                        setRound={setDup}
                        active={active && !inspecting}
                        rootPath={rootPath}
                        setView={setView}
                        onCompare={toCompare}
                        onPeekFile={onPeekFile}
                        onInspect={openInspected}
                        onExit={() => setDup(null)}
                    />
                </div>
            )}
            {held && rootPath && (
                <div
                    className="flex flex-1 flex-col overflow-hidden"
                    style={{ opacity: dimmed ? 0.06 : 1, transition: `opacity ${fadeMs}ms ease-out` }}
                >
                    <CullRun
                        key={`held:${held.folder}`}
                        round={held.round}
                        setRound={setHeldRound}
                        active={active && !inspecting}
                        rootPath={rootPath}
                        setView={setView}
                        onCompare={toCompare}
                        onPeekFile={onPeekFile}
                        onInspect={openInspected}
                        onExit={() => setHeld(null)}
                        liftFade={liftFade}
                        held={{ folder: held.folder, onFinish: (ids) => finishHeld(held.folder, ids) }}
                    />
                </div>
            )}
            {shownCull && rootPath && (
                <div
                    className="flex flex-1 flex-col overflow-hidden"
                    style={{ opacity: dimmed ? 0.06 : 1, transition: `opacity ${fadeMs}ms ease-out` }}
                >
                    <CullRun
                        round={shownCull}
                        setRound={setCull}
                        active={active && !inspecting}
                        rootPath={rootPath}
                        setView={setView}
                        onCompare={toCompare}
                        onPeekFile={onPeekFile}
                        onInspect={openInspected}
                        onExit={() => setCull(null)}
                        liftFade={liftFade}
                    />
                </div>
            )}
            {/* Stays on screen under the file view (dimmed), so G comes back
                to the same file and its player can fly there and back. */}
            {running && rootPath && (
                <div
                    className="flex flex-1 flex-col overflow-hidden"
                    style={{ opacity: dimmed ? 0.06 : 1, transition: `opacity ${fadeMs}ms ease-out` }}
                >
                    <PassRun
                        active={active && !inspecting}
                        rootPath={rootPath}
                        onInspect={openInspected}
                        onCompare={toCompare}
                        setView={setView}
                        peekFileOpen={!!peekFile}
                        onPeekFile={onPeekFile}
                        liftFade={liftFade}
                    />
                </div>
            )}
            {inspect && (
                <div className="absolute inset-0 z-20 flex flex-col">
                    <SingleFileView
                        file={inspect.file}
                        active={active}
                        setView={setView}
                        onClose={closeInspected}
                        inspect={{ closing: inspect.closing, onClosed: onInspectClosed, onShown: onInspectShown }}
                    />
                </div>
            )}
        </div>
    );
}
