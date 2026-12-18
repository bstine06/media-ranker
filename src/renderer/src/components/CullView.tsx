import React, { useCallback, useEffect, useRef, useState } from "react";
import type { DbFile, View } from "@renderer/shared/types/types";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useTagPointer } from "@renderer/contexts/TagPointerContext";
import { usePin } from "@renderer/contexts/PinContext";
import { useInspectKeys } from "./lane";
import CullLobby from "./CullLobby";
import CullRun from "./CullRun";
import DupRun from "./DupRun";
import { type CullRound, cullFromSaved, cullToSaved, heldRound, savedCullIds } from "@renderer/lib/cull";
import { startDupRound, type DupRound } from "@renderer/lib/dupRound";
import { HELD_CULL_EVENT } from "@renderer/lib/heldCull";
import SingleFileView from "./SingleFileView";
import { INSPECT_MS, INSPECT_OUT_MS } from "@renderer/lib/inspect";

// Cull: deciding what goes. Its lobby (CullLobby) starts one of three
// rounds: Duplicates (lib/dupRound), a folder's held files (cull first) or
// the lowest-ranked files (lib/cull). A round stays while away from the view;
// Exit goes back to the lobby.

export default function CullView({
    active,
    setView,
}: {
    active: boolean;
    setView: (view: View) => void;
}): JSX.Element {
    const { rootPath } = useFolders();
    const { pickingRef } = useTagPointer();
    const { pin } = usePin();
    // G: a file open in the file view over the round, as an inspection: the
    // round stays on screen, dimmed, and the current tile's player flies
    // to the file view and back on closing.
    const [inspect, setInspect] = useState<{ file: DbFile; closing: boolean; shown: boolean } | null>(null);
    const openInspected = useCallback(
        (file: DbFile) => setInspect((i) => i ?? { file, closing: false, shown: false }),
        [],
    );

    // The cull round: kept across restarts (saved in the library), dropped on
    // Exit or once its files are deleted.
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

    // Duplicates: not kept across restarts.
    const [dup, setDup] = useState<DupRound | null>(null);
    useEffect(() => setDup(null), [rootPath]);

    // A folder's held files (main/held.ts), started here or from Browse. Its
    // place is saved per folder; Exit leaves it for later, finishing deletes
    // the marked files and releases the rest.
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

    // A file opened over a review: that one closes it.
    const [peekFile, setPeekFile] = useState<{ close: () => void } | null>(null);
    const onPeekFile = useCallback((close: (() => void) | null) => setPeekFile(close && { close }), []);

    useEffect(() => {
        if (!active) setInspect(null);
    }, [active]);

    const toCompare = useCallback(
        (file: DbFile) => {
            pin(file);
            setView("compare");
        },
        [pin, setView],
    );

    const closeInspected = useCallback(() => setInspect((i) => (i && !i.closing ? { ...i, closing: true } : i)), []);
    const onInspectShown = useCallback(() => setInspect((i) => (i && !i.shown ? { ...i, shown: true } : i)), []);
    const onInspectClosed = useCallback(() => setInspect(null), []);
    const inspecting = !!inspect && !inspect.closing;
    const dimmed = !!inspect?.shown && !inspect.closing;
    const fadeMs = inspect?.closing ? INSPECT_OUT_MS : INSPECT_MS;
    const liftFade = inspect ? { opacity: dimmed ? 0 : 1, ms: fadeMs } : null;
    useInspectKeys({
        active: active && (!!cull || !!held || !!dup),
        pickingRef,
        inspected: !!inspect || !!peekFile,
        closeInspected: peekFile?.close ?? closeInspected,
    });

    // One round on screen: a folder's held files first (started on
    // purpose, from Browse or the lobby), then duplicates, then the cull.
    const shown = held ? "held" : dup ? "dup" : cull ? "cull" : null;
    const roundBox = (child: React.ReactNode) => (
        <div
            className="flex flex-1 flex-col overflow-hidden"
            style={{ opacity: dimmed ? 0.06 : 1, transition: `opacity ${fadeMs}ms ease-out` }}
        >
            {child}
        </div>
    );
    return (
        <div className="relative flex flex-1 flex-col overflow-hidden bg-neutral-950">
            {!shown && !inspect && (
                <CullLobby
                    active={active}
                    onStartCull={setCull}
                    onStartDuplicates={(groups) => setDup(startDupRound(groups))}
                />
            )}
            {shown === "held" &&
                held &&
                rootPath &&
                roundBox(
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
                    />,
                )}
            {shown === "dup" &&
                dup &&
                rootPath &&
                roundBox(
                    <DupRun
                        round={dup}
                        setRound={setDup}
                        active={active && !inspecting}
                        rootPath={rootPath}
                        setView={setView}
                        onCompare={toCompare}
                        onPeekFile={onPeekFile}
                        onInspect={openInspected}
                        onExit={() => setDup(null)}
                    />,
                )}
            {shown === "cull" &&
                cull &&
                rootPath &&
                roundBox(
                    <CullRun
                        round={cull}
                        setRound={setCull}
                        active={active && !inspecting}
                        rootPath={rootPath}
                        setView={setView}
                        onCompare={toCompare}
                        onPeekFile={onPeekFile}
                        onInspect={openInspected}
                        onExit={() => setCull(null)}
                        liftFade={liftFade}
                    />,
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
