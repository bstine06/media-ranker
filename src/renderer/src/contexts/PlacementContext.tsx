import { createContext, useCallback, useContext, useState } from "react";
import type { DbFile, View } from "@renderer/shared/types/types";

/** One file's placement ends once its score settles, or after this many
 *  matches (a file that's already settled gets them all). */
export const PLACEMENT_MATCHES = 10;

/** A file taking part in a collection's placement is given up on after this
 *  many matches in one go (it may keep contradicting itself). */
export const PLACEMENT_GIVE_UP = 25;

/**
 * Placement run in Compare, against the whole library, then back to
 * `returnTo`:
 * - "folder": a collection's unsettled files, taking turns, until they
 *   settle (Browse's "Place N unsettled").
 * - "file": one file, until it settles or has had PLACEMENT_MATCHES (the
 *   file view's Place button).
 */
export type PlacementSession =
    | {
          kind: "folder";
          folder: string;
          /** Unsettled files when it started, for the "N placed" message. */
          total: number;
          returnTo: View;
      }
    | { kind: "file"; file: DbFile; returnTo: View };

interface PlacementContextValue {
    session: PlacementSession | null;
    startSession: (session: PlacementSession) => void;
    endSession: () => void;
    /** Bumped after each placement match, so counts shown elsewhere refresh. */
    version: number;
    bump: () => void;
}

const PlacementContext = createContext<PlacementContextValue>({
    session: null,
    startSession: () => {},
    endSession: () => {},
    version: 0,
    bump: () => {},
});

export function PlacementProvider({ children }: { children: React.ReactNode }) {
    const [session, setSession] = useState<PlacementSession | null>(null);
    const [version, setVersion] = useState(0);
    const startSession = useCallback((s: PlacementSession) => setSession(s), []);
    const endSession = useCallback(() => setSession(null), []);
    const bump = useCallback(() => setVersion((v) => v + 1), []);
    return (
        <PlacementContext.Provider
            value={{ session, startSession, endSession, version, bump }}
        >
            {children}
        </PlacementContext.Provider>
    );
}

export const usePlacement = () => useContext(PlacementContext);
