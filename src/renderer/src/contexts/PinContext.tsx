import { createContext, useCallback, useContext, useState } from "react";
import type { DbFile } from "@renderer/shared/types/types";

// The file pinned in Compare: in every set, win or lose, against files near
// its score, until it's unpinned. (To put a score that looks wrong right.)

interface PinContextValue {
    pinned: DbFile | null;
    pin: (file: DbFile) => void;
    unpin: () => void;
}

const PinContext = createContext<PinContextValue>({ pinned: null, pin: () => {}, unpin: () => {} });

export function PinProvider({ children }: { children: React.ReactNode }): JSX.Element {
    const [pinned, setPinned] = useState<DbFile | null>(null);
    const unpin = useCallback(() => setPinned(null), []);
    return <PinContext.Provider value={{ pinned, pin: setPinned, unpin }}>{children}</PinContext.Provider>;
}

export const usePin = (): PinContextValue => useContext(PinContext);
