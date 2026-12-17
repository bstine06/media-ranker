import { useEffect, useState } from "react";

/** Copies being made while views wait for them (main/preparing.ts): done
 *  of total since none were under way. */
export function usePreparing(): { done: number; total: number } {
    const [state, setState] = useState({ done: 0, total: 0 });
    useEffect(() => {
        let live = true;
        window.api
            .preparingStatus()
            .then((s) => live && setState(s))
            .catch(() => {});
        const off = window.api.onPreparingStatus((s) => live && setState(s));
        return () => {
            live = false;
            off();
        };
    }, []);
    return state;
}
