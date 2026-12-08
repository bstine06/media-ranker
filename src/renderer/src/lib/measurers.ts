// The measurers (main/measurers.ts) as the screen sees them: each one's
// name, switch, progress and error, for Settings and the filter's
// measurement rows.

import { useEffect, useState } from "react";
import type { FilterNode, MeasurersState } from "@renderer/shared/types/types";

/** One file's numbers, kept current as measurers measure it (or forget). */
export function useFileMeasurements(hash: string | null): { id: string; name: string; value: number | null }[] {
    const [list, setList] = useState<{ id: string; name: string; value: number | null }[]>([]);
    useEffect(() => {
        setList([]);
        if (!hash) return;
        let gone = false;
        const load = () =>
            window.api
                .measurersForFile(hash)
                .then((l) => !gone && setList(l))
                .catch(() => {});
        load();
        const offMeasured = window.api.onMeasurersMeasured((m) => m.hash === hash && load());
        // (Measure again clears numbers: a status follows.)
        const offStatus = window.api.onMeasurersStatus(() => load());
        return () => {
            gone = true;
            offMeasured();
            offStatus();
        };
    }, [hash]);
    return list;
}

/** A measurement for showing: up to one decimal; null: none. */
export const formatMeasurement = (v: number | null): string =>
    v == null ? "none" : Number(v.toFixed(1)).toLocaleString();

/** The measurers, looked for again when a view using them opens. */
export function useMeasurers(): MeasurersState | null {
    const [state, setState] = useState<MeasurersState | null>(null);
    useEffect(() => {
        let gone = false;
        window.api
            .measurersStatus()
            .then((s) => !gone && setState(s))
            .catch(() => {});
        const off = window.api.onMeasurersStatus((s) => !gone && setState(s));
        return () => {
            gone = true;
            off();
        };
    }, []);
    return state;
}

/** A measurement item in words: "BPM 108–112", "BPM ≥ 120". */
export function describeMeasure(node: Extract<FilterNode, { kind: "measure" }>, name: string | null): string {
    const who = name ?? node.measurer;
    const n = (v: number) => v.toLocaleString();
    if (node.min != null && node.max != null) return `${who} ${n(node.min)}–${n(node.max)}`;
    if (node.min != null) return `${who} ≥ ${n(node.min)}`;
    if (node.max != null) return `${who} ≤ ${n(node.max)}`;
    return `${who} (any)`;
}
