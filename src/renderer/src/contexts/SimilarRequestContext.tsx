import { createContext, useCallback, useContext, useState } from "react";
import type { DbFile } from "@renderer/shared/types/types";

// Find similar asked for outside Browse (a file view in Pass, Sweep, Compare,
// the Model view): Browse picks it up and shows the results. "collection":
// within the file's own collection; "library": the whole library.

export interface SimilarRequest {
    file: DbFile;
    scope: "collection" | "library";
    /** Counts up, so the same file asked twice still arrives. */
    n: number;
}

interface SimilarRequestValue {
    request: SimilarRequest | null;
    requestSimilar: (file: DbFile, scope: "collection" | "library") => void;
}

const SimilarRequestContext = createContext<SimilarRequestValue>({ request: null, requestSimilar: () => {} });

export function SimilarRequestProvider({ children }: { children: React.ReactNode }): JSX.Element {
    const [request, setRequest] = useState<SimilarRequest | null>(null);
    const requestSimilar = useCallback(
        (file: DbFile, scope: "collection" | "library") => setRequest((r) => ({ file, scope, n: (r?.n ?? 0) + 1 })),
        [],
    );
    return (
        <SimilarRequestContext.Provider value={{ request, requestSimilar }}>{children}</SimilarRequestContext.Provider>
    );
}

export const useSimilarRequest = (): SimilarRequestValue => useContext(SimilarRequestContext);
