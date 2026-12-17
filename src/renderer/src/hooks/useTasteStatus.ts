import { useEffect, useState } from "react";

/** Whether the Model is learning a taste now (main/taste.ts), and how far. */
export function useTasteStatus(): { running: boolean; progress: { done: number; total: number } | null } {
    const [state, setState] = useState<{ running: boolean; progress: { done: number; total: number } | null }>({
        running: false,
        progress: null,
    });
    useEffect(() => window.api.onTasteStatus((s) => setState({ running: s.running, progress: s.progress ?? null })), []);
    return state;
}
