import { createContext, useCallback, useContext, useRef, useState } from "react";
import type { DbFile } from "@renderer/shared/types/types";

// Find similar asked for outside Browse (a file view in Pass, Sweep, Compare,
// the Model view): Browse picks it up and shows the results. Plain: from the
// whole library (the selection, filter and words step aside); `keep`: with
// them as they are. Browse also says here what's on, for the top bar.
//
// Three ways to match: Looks (the Model's embeddings), Palette and Layout
// (colors: main/colors.ts, no Model needed). The top bar switches between
// them on the same file.

export type SimilarMode = "looks" | "palette" | "layout";

export interface SimilarRequest {
    file: DbFile;
    keep: boolean;
    /** Counts up, so the same file asked twice still arrives. */
    n: number;
}

export interface SimilarShown {
    file: DbFile;
    mode: SimilarMode;
    /** Looks can be picked (the Model is ready). */
    canLooks: boolean;
    busy: boolean;
    /** Palette / Layout: files whose colors aren't read yet (at the end). */
    unread?: number;
    error?: string;
}

interface SimilarRequestValue {
    request: SimilarRequest | null;
    requestSimilar: (file: DbFile, keep?: boolean) => void;
    /** The file Browse is showing lookalikes of (null: none). */
    current: SimilarShown | null;
    setCurrent: (shown: SimilarShown | null) => void;
    /** Ends it, putting back what it set aside (Browse fills it in). */
    endRef: React.MutableRefObject<() => void>;
    /** Matches the same file another way (Browse fills it in). */
    modeRef: React.MutableRefObject<(mode: SimilarMode) => void>;
}

const SimilarRequestContext = createContext<SimilarRequestValue>({
    request: null,
    requestSimilar: () => {},
    current: null,
    setCurrent: () => {},
    endRef: { current: () => {} },
    modeRef: { current: () => {} },
});

export function SimilarRequestProvider({ children }: { children: React.ReactNode }): JSX.Element {
    const [request, setRequest] = useState<SimilarRequest | null>(null);
    const [current, setCurrent] = useState<SimilarShown | null>(null);
    const endRef = useRef<() => void>(() => {});
    const modeRef = useRef<(mode: SimilarMode) => void>(() => {});
    const requestSimilar = useCallback(
        (file: DbFile, keep = false) => setRequest((r) => ({ file, keep, n: (r?.n ?? 0) + 1 })),
        [],
    );
    return (
        <SimilarRequestContext.Provider value={{ request, requestSimilar, current, setCurrent, endRef, modeRef }}>
            {children}
        </SimilarRequestContext.Provider>
    );
}

export const useSimilarRequest = (): SimilarRequestValue => useContext(SimilarRequestContext);
