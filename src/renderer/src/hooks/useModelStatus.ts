import { useEffect, useState } from "react";
import type { ModelStatus } from "@renderer/shared/types/types";

/** The Model's download and indexing state, kept up to date by main. */
export function useModelStatus(): ModelStatus | null {
    const [status, setStatus] = useState<ModelStatus | null>(null);
    useEffect(() => {
        let live = true;
        window.api
            .modelStatus()
            .then((s) => live && setStatus(s))
            .catch(() => {});
        const off = window.api.onModelStatus((s) => setStatus(s));
        return () => {
            live = false;
            off();
        };
    }, []);
    return status;
}
