import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { SubfolderReport } from "@renderer/shared/types/types";
import { useFolders } from "./FolderContext";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";

// Collections with files in subfolders (main/flatten.ts): the sidebar marks
// them, and the app offers to flatten each once a session until it's
// flattened or its subfolders are kept (then only the marker).

interface SubfolderValue {
    /** Collections with files in subfolders, by folder name. */
    reports: Map<string, SubfolderReport>;
    /** The collection whose flatten dialog is open (null: none). */
    open: SubfolderReport | null;
    /** A collection was flattened (asked again if subfolders come back). */
    flattened: (folder: string) => void;
    /** Opens a collection's flatten dialog (the marker, its menu). */
    openFor: (folder: string) => void;
    close: () => void;
    refresh: () => Promise<void>;
}

const SubfolderContext = createContext<SubfolderValue | null>(null);

export function SubfolderProvider({ children }: { children: React.ReactNode }) {
    const { rootPath } = useFolders();
    const dataVersion = useDataVersion();
    const [reports, setReports] = useState<Map<string, SubfolderReport>>(new Map());
    const [openFolder, setOpenFolder] = useState<string | null>(null);
    // Offered already this session (asked once; "Not now" waits for the next).
    const asked = useRef(new Set<string>());
    const rootRef = useRef(rootPath);
    rootRef.current = rootPath;

    const refresh = useCallback(async () => {
        if (!rootPath) {
            setReports(new Map());
            return;
        }
        const list = await window.api.subfolderReports().catch(() => [] as SubfolderReport[]);
        // A report for a library since switched away from is never offered.
        if (rootRef.current !== rootPath) return;
        setReports(new Map(list.map((r) => [r.folder, r])));
    }, [rootPath]);

    // A new library: a fresh session of asking, and the old library's
    // reports go (Flatten on one would act on the new library).
    useEffect(() => {
        asked.current = new Set();
        setReports(new Map());
        setOpenFolder(null);
    }, [rootPath]);

    // On opening, after any change, and when files arrive (Finder, a scan):
    // looked at again once things are quiet.
    useEffect(() => {
        const t = setTimeout(() => void refresh(), 1200);
        return () => clearTimeout(t);
    }, [refresh, dataVersion]);
    useEffect(() => {
        let t: ReturnType<typeof setTimeout> | undefined;
        const later = () => {
            clearTimeout(t);
            t = setTimeout(() => void refresh(), 1500);
        };
        const offs = [window.api.onMediaAdded(later), window.api.onMediaRenamed(later)];
        return () => {
            clearTimeout(t);
            offs.forEach((off) => off());
        };
    }, [refresh]);

    // Offer the next collection not yet asked about (one at a time).
    useEffect(() => {
        if (openFolder) return;
        const next = [...reports.values()].find((r) => !r.kept && !asked.current.has(r.folder));
        if (!next) return;
        asked.current.add(next.folder);
        setOpenFolder(next.folder);
    }, [reports, openFolder]);

    const openFor = useCallback((folder: string) => {
        asked.current.add(folder);
        setOpenFolder(folder);
    }, []);
    const close = useCallback(() => setOpenFolder(null), []);
    // Flattened: if subfolders turn up there again, it asks again.
    const flattened = useCallback((folder: string) => {
        asked.current.delete(folder);
    }, []);
    const open = openFolder ? reports.get(openFolder) ?? null : null;

    return (
        <SubfolderContext.Provider value={{ reports, open, openFor, close, refresh, flattened }}>
            {children}
        </SubfolderContext.Provider>
    );
}

export const useSubfolders = (): SubfolderValue => {
    const v = useContext(SubfolderContext);
    if (!v) throw new Error("useSubfolders is used outside SubfolderProvider");
    return v;
};
