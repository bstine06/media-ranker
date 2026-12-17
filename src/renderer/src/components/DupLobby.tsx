import { useCallback, useEffect, useState } from "react";
import type { DbFile, DuplicateState } from "@renderer/shared/types/types";
import { useHistoryVersion } from "@renderer/hooks/useHistoryVersion";

// The Pass lobby's Cull section: Duplicates. Near-copies the Model found
// (main/modelLearner.ts, the whole library), looked for on request; Start
// goes through them two at a time (DupRun). Groups already set aside, and
// files gone since, are left out.

const heading = "text-xs font-medium uppercase tracking-wider text-neutral-500";
const primary = "rounded bg-neutral-200 px-5 py-2 font-medium text-neutral-900 hover:bg-white";
const button =
    "rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:bg-neutral-800 disabled:opacity-40";

export default function DupLobby({
    active,
    onStart,
}: {
    active: boolean;
    onStart: (groups: DbFile[][]) => void;
}): JSX.Element | null {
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

    // The groups' files as they are now, and the pairs set aside.
    const [files, setFiles] = useState<Map<number, DbFile>>(new Map());
    const [ignored, setIgnored] = useState<Set<string>>(new Set());
    const historyVersion = useHistoryVersion();
    const groupsKey = JSON.stringify(state?.groups ?? []);
    const load = useCallback(() => {
        const ids = (state?.groups ?? []).flat();
        void window.api.getDuplicateIgnores().then((list) => setIgnored(new Set(list)));
        if (ids.length === 0) return setFiles(new Map());
        void window.api.getFilesByIds(ids).then((list) => setFiles(new Map(list.map((f) => [f.id, f]))));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [groupsKey]);
    useEffect(() => {
        if (active) load();
    }, [active, load, historyVersion]);

    // Each group without its files gone; a pair set aside isn't shown
    // together: such a group splits where it can't hold together.
    const groups = (state?.groups ?? [])
        .map((g) => g.map((id) => files.get(id)).filter((f): f is DbFile => !!f && f.status === "active"))
        .flatMap((g) => apartGroups(g, ignored))
        .filter((g) => g.length > 1);
    const copies = groups.reduce((n, g) => n + g.length - 1, 0);

    if (!state) return null;
    return (
        <div className="flex flex-col gap-2">
            <span className={heading}>Duplicates</span>
            <p className="max-w-2xl text-neutral-400">
                Near-copies in the library, two at a time: keep the better one, and the other goes, leaving its tags,
                noes and Compare picks to the one kept. Nothing is deleted before the review at the end.
            </p>
            <div className="flex min-h-[2.5rem] flex-wrap items-center gap-3">
                {state.running ? (
                    <>
                        <span className="text-neutral-400">
                            Looking… {state.total > 0 && `${state.done} of ${state.total} possible pairs checked`}
                        </span>
                        <button className={button} onClick={() => void window.api.modelStopDuplicates()}>
                            Stop
                        </button>
                    </>
                ) : (
                    <>
                        {state.groups && !state.error && (
                            <span className="tabular-nums text-neutral-400">
                                {groups.length === 0
                                    ? "None found"
                                    : `${groups.length} group${groups.length === 1 ? "" : "s"} · ${copies} cop${copies === 1 ? "y" : "ies"} to decide`}
                            </span>
                        )}
                        {groups.length > 0 && (
                            <button className={primary} onClick={() => onStart(groups)}>
                                Start
                            </button>
                        )}
                        <button className={button} onClick={() => void window.api.modelFindDuplicates()}>
                            {state.groups ? "Look again" : "Look for duplicates"}
                        </button>
                        {state.error && <span className="text-red-400">{state.error}</span>}
                    </>
                )}
            </div>
        </div>
    );
}

/** A group with some pairs set aside: the files that can stay together, in
 *  order (each joins the first part where it's set aside from no one). */
function apartGroups(g: DbFile[], ignored: Set<string>): DbFile[][] {
    const apart = (a: number, b: number) => ignored.has(a < b ? `${a}:${b}` : `${b}:${a}`);
    const parts: DbFile[][] = [];
    for (const f of g) {
        const part = parts.find((p) => p.every((o) => !apart(o.id, f.id)));
        if (part) part.push(f);
        else parts.push([f]);
    }
    return parts;
}
