import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type {
    CollectionFacts,
    CollectionField,
    CollectionResult,
    LinkSite,
    LinkSiteInput,
} from "@renderer/shared/types/types";
import { useFolders } from "./FolderContext";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";

// Collection fields, the sites that show links, and every collection's
// values, held once for the whole app (the Collections table, the
// collection panel, the top bar, the sidebar's sort). Reloaded after any
// change and every undo / redo. Also the one Sites window.

interface CollectionsValue {
    fields: CollectionField[];
    sites: LinkSite[];
    /** A collection's values for a field, in its order ([] when none). */
    valuesOf: (path: string, fieldId: number) => string[];
    /** Every collection path with any value, by field. */
    byField: Map<number, Map<string, string[]>>;
    /** Replaces a collection's values for a field (one undo step). */
    setValues: (path: string, fieldId: number, values: string[]) => Promise<CollectionResult<{ values: string[] }>>;
    refresh: () => Promise<void>;
    /** Opens the Sites window; `prefill`: a new site filled in. */
    openSites: (prefill?: LinkSiteInput) => void;
    sitesWindow: { prefill: LinkSiteInput | null } | null;
    closeSites: () => void;
}

const Ctx = createContext<CollectionsValue | null>(null);

export function CollectionsProvider({ children }: { children: React.ReactNode }): JSX.Element {
    const { rootPath } = useFolders();
    const [fields, setFields] = useState<CollectionField[]>([]);
    const [sites, setSites] = useState<LinkSite[]>([]);
    const [byField, setByField] = useState<Map<number, Map<string, string[]>>>(new Map());
    const seq = useRef(0);

    const refresh = useCallback(async () => {
        const n = ++seq.current;
        if (!rootPath) {
            setFields([]);
            setSites([]);
            setByField(new Map());
            return;
        }
        const state = await window.api.collectionsState();
        if (n !== seq.current) return;
        setFields(state.fields);
        setSites(state.sites);
        const map = new Map<number, Map<string, string[]>>();
        for (const v of state.values) {
            let m = map.get(v.fieldId);
            if (!m) map.set(v.fieldId, (m = new Map()));
            m.set(v.path, v.values);
        }
        setByField(map);
    }, [rootPath]);

    // Any change (here or elsewhere: a rename, a delete) and every undo.
    const dataVersion = useDataVersion();
    useEffect(() => {
        void refresh();
    }, [refresh, dataVersion]);

    const valuesOf = useCallback((path: string, fieldId: number) => byField.get(fieldId)?.get(path) ?? [], [byField]);

    const setValues = useCallback(
        async (path: string, fieldId: number, values: string[]) => {
            const r = await window.api.setCollectionValues(path, fieldId, values);
            await refresh();
            return r;
        },
        [refresh],
    );

    const [sitesWindow, setSitesWindow] = useState<{ prefill: LinkSiteInput | null } | null>(null);
    const openSites = useCallback((prefill?: LinkSiteInput) => setSitesWindow({ prefill: prefill ?? null }), []);
    const closeSites = useCallback(() => setSitesWindow(null), []);

    const value = useMemo(
        () => ({ fields, sites, valuesOf, byField, setValues, refresh, openSites, sitesWindow, closeSites }),
        [fields, sites, valuesOf, byField, setValues, refresh, openSites, sitesWindow, closeSites],
    );
    return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCollections(): CollectionsValue {
    const v = useContext(Ctx);
    if (!v) throw new Error("useCollections outside CollectionsProvider");
    return v;
}

/** Facts about every collection (and Unsorted, path null), while `active`;
 *  refreshed after changes, a moment after the last one. */
export function useCollectionFacts(active: boolean): CollectionFacts[] | null {
    const dataVersion = useDataVersion();
    const { rootPath } = useFolders();
    const [facts, setFacts] = useState<CollectionFacts[] | null>(null);
    useEffect(() => {
        if (!active || !rootPath) return;
        let stale = false;
        const t = setTimeout(() => {
            void window.api.collectionFacts().then((f) => !stale && setFacts(f));
        }, 250);
        return () => {
            stale = true;
            clearTimeout(t);
        };
    }, [active, rootPath, dataVersion]);
    return facts;
}
