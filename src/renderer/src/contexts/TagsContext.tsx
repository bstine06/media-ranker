import {
    DbTag,
    DbTagCategory,
    DbTagWithCategory,
    FilterState,
    FilterNode,
    TagImplication,
    TagUsage,
} from "@renderer/shared/types/types";
import {
    canonical,
    filterIsBroken,
    filterKey,
    pruneFilter,
    replaceTag,
} from "@renderer/lib/tagFilters";
import {
    createContext,
    useContext,
    useState,
    useCallback,
    useEffect,
    useMemo,
    useRef,
} from "react";
import { useHistoryVersion } from "@renderer/hooks/useHistoryVersion";
import { useModelStatus } from "@renderer/hooks/useModelStatus";

export interface TextSearch {
    words: string;
    busy: boolean;
    error?: string;
    /** The likely matches, best first (plus the "not this" ones at the end
     *  while they're shown). */
    matches: number[];
    /** Each video's best-matching moment (seconds). */
    moments: Record<number, number>;
    /** Files the Model hasn't read yet (they can't match). */
    unread: number;
}

interface Tags {
    // Data
    allTags: DbTagWithCategory[];
    allCategories: DbTagCategory[];
    /** Tag links: "kitten" (tag_id) implies "cat" (implies_id). */
    implications: TagImplication[];

    // The tag filter (a tree, see lib/tagFilters.ts), edited in the filter
    // builder and applied when it closes.
    /** The applied filter as built: empty groups dropped, may be broken. */
    filter: FilterNode | null;
    /** What views filter by: `filter` (null when it's broken) AND the text
     *  search's likely matches, if there are words. */
    activeFilter: FilterNode | null;
    /** filterKey(activeFilter), for effect dependencies. */
    activeFilterKey: string;
    /** The applied filter refers to a deleted tag or category, so it's off. */
    filterBroken: boolean;
    /** Applies a filter (and records it in the recent filters). */
    applyFilter: (tree: FilterNode | null) => void;
    clearFilter: () => void;
    /** The filter on screen is used: it goes in the recent ones. */
    commitFilter: () => void;
    resetTags: () => void;

    // The bar's words: a text search (the Model) over the whole library.
    // Only its likely matches count, and they join activeFilter as a files
    // item, so every view narrows the same way (the rest ANDs with it).
    /** The words as applied (the bar applies them after a pause). */
    textQuery: string;
    setTextQuery: (text: string) => void;
    /** The search for textQuery: null with no words, or no Model. */
    textSearch: TextSearch | null;
    /** Files marked "not this" for the words (left out of the matches). */
    textNoes: number[];
    setTextNo: (fileId: number, on: boolean) => void;
    /** The "not this" files put back in (at the end, marked). */
    showLeftOut: boolean;
    setShowLeftOut: (on: boolean) => void;
    /** The Model is there to search with. */
    canSearch: boolean;
    /** Puts words in the recent searches (once they're used). */
    recordTextSearch: (text: string) => void;
    /** Changes when a search is recorded. */
    textHistoryVersion: number;

    // Refresh
    refreshTags: () => Promise<void>;

    // Tag CRUD
    createTag: (name: string, categoryId: number | null) => Promise<void>;
    /** On a name clash nothing changes and the other tag comes back as
     *  `conflict`, so the caller can offer to merge. */
    updateTag: (
        id: number,
        name: string,
        categoryId: number | null,
    ) => Promise<
        | { ok: true }
        | { ok: false; conflict: DbTag & TagUsage }
    >;
    /** Source's files and folders get target instead; source is deleted.
     *  Refused when the tags' links would then go round in a circle. */
    mergeTags: (
        sourceId: number,
        targetId: number,
    ) => Promise<{ ok: true } | { ok: false; error: string }>;

    // Tag links
    addImplication: (
        tagId: number,
        impliesId: number,
    ) => Promise<{ ok: true } | { ok: false; error: string }>;
    removeImplication: (tagId: number, impliesId: number) => Promise<void>;
    deleteTag: (id: number) => Promise<void>;

    // Category CRUD
    createCategory: (
        name: string,
        color: string,
        icon: string,
    ) => Promise<void>;
    updateCategory: (
        id: number,
        updates: Partial<Pick<DbTagCategory, "name" | "color" | "icon" | "order_index" | "sweep">>,
    ) => Promise<void>;
    deleteCategory: (id: number) => Promise<void>;
    /** Puts these tags first in the category, in this order (moving any
     *  from other categories into it). */
    reorderTags: (categoryId: number | null, tagIds: number[]) => Promise<void>;
    /** Whether a tag is meant for full coverage. */
    setTagSweep: (tagId: number, on: boolean) => Promise<void>;
    /** Words for the Model (empty: the tag's name stands in). */
    setTagDescription: (tagId: number, text: string) => Promise<void>;
    /** The description off (kept, not given to the Model) or on. */
    setTagDescriptionOff: (tagId: number, off: boolean) => Promise<void>;
    /** Every tag in a category in or out of Sweep. */
    setCategoryTagsSweep: (categoryId: number, on: boolean) => Promise<void>;

    // upgrade tags
    getTagsWithCategory: (tags: DbTag[]) => DbTagWithCategory[];
    tagMap: Map<number, DbTagWithCategory>;
}

const TagsContext = createContext<Tags>({
    allTags: [],
    allCategories: [],
    implications: [],
    filter: null,
    activeFilter: null,
    activeFilterKey: "",
    filterBroken: false,
    applyFilter: () => {},
    clearFilter: () => {},
    commitFilter: () => {},
    resetTags: () => {},
    textQuery: "",
    setTextQuery: () => {},
    textSearch: null,
    textNoes: [],
    setTextNo: () => {},
    showLeftOut: false,
    setShowLeftOut: () => {},
    canSearch: false,
    recordTextSearch: () => {},
    textHistoryVersion: 0,
    refreshTags: async () => {},
    createTag: async () => {},
    updateTag: async () => ({ ok: true }),
    mergeTags: async () => ({ ok: true }),
    addImplication: async () => ({ ok: true }),
    removeImplication: async () => {},
    deleteTag: async () => {},
    createCategory: async () => {},
    updateCategory: async () => {},
    deleteCategory: async () => {},
    reorderTags: async () => {},
    setTagSweep: async () => {},
    setTagDescription: async () => {},
    setTagDescriptionOff: async () => {},
    setCategoryTagsSweep: async () => {},
    getTagsWithCategory: () => [],
    tagMap: new Map(),
});

export function TagsProvider({ children }: { children: React.ReactNode }) {
    const [allTags, setAllTags] = useState<DbTag[]>([]);
    const [allCategories, setAllCategories] = useState<DbTagCategory[]>([]);
    const [implications, setImplications] = useState<TagImplication[]>([]);
    const [filter, setFilter] = useState<FilterNode | null>(null);

    const refreshTags = useCallback(async () => {
        const [tags, categories, links] = await Promise.all([
            window.api.getAllTags(),
            window.api.getAllTagCategories(),
            window.api.getTagImplications(),
        ]);
        setAllTags(tags);
        setAllCategories(categories);
        setImplications(links);
    }, []);

    // An undo/redo can bring back, rename or delete tags and categories.
    const historyVersion = useHistoryVersion();
    useEffect(() => {
        if (historyVersion > 0) void refreshTags();
    }, [historyVersion, refreshTags]);

    // Join tags with their categories in one memo — components never have to do this themselves
    const allTagsWithCategory = useMemo<DbTagWithCategory[]>(() => {
        const catMap = new Map(allCategories.map((c) => [c.id, c]));
        return allTags.map((tag) => ({
            ...tag,
            category:
                tag.category_id != null
                    ? (catMap.get(tag.category_id) ?? null)
                    : null,
        }));
    }, [allTags, allCategories]);

    const tagMap = useMemo(() => {
        return new Map(allTagsWithCategory.map((t) => [t.id, t]));
    }, [allTagsWithCategory]);

    const getTagsWithCategory = useCallback(
    (tags: DbTag[]) => {
        return tags
            .map((t) => {
                const full = tagMap.get(t.id);
                // Keep a file tag's `inherited` flag, its source and any
                // conflict (the map's copy has none of them).
                if (!full || (!t.inherited && !t.conflict)) return full;
                return {
                    ...full,
                    ...(t.inherited ? { inherited: true, inheritedVia: t.inheritedVia } : {}),
                    ...(t.conflict ? { conflict: t.conflict } : {}),
                };
            })
            .filter((t): t is DbTagWithCategory => t != null);
    },
    [tagMap],
);

    // --- Filtering ---

    // Applying or clearing the filter is a step in the app's undo history
    // (each change in the top bar).
    const current = useRef<FilterState>({ tree: null });
    current.current = { tree: filter };
    const recordFilter = (next: FilterState) => {
        const before = current.current;
        if (filterKey(before.tree) === filterKey(next.tree)) return;
        const label = next.tree ? "Applied a filter" : "Cleared the filter";
        current.current = next;
        void window.api.recordFilterStep(label, before, next);
    };

    // Undo / redo of one of those steps puts the filter back.
    useEffect(
        () =>
            window.api.onHistoryApplied((a) => {
                if (a.error || a.meta?.kind !== "filter") return;
                const state = a.direction === "undo" ? a.meta.before : a.meta.after;
                current.current = { tree: state.tree };
                setFilter(state.tree);
            }),
        [],
    );

    const applyFilter = useCallback((tree: FilterNode | null) => {
        const pruned = pruneFilter(tree);
        const next = pruned ? canonical(pruned) : null;
        recordFilter({ tree: next });
        setFilter(next);
    }, []);
    // Recent filters: main keeps the one on screen, and it goes in once
    // it's used (the bar commits when focus leaves it) or when the app
    // quits. The steps of building one a piece at a time aren't kept.
    useEffect(() => window.api.setCurrentFilter(filter), [filter]);
    const commitFilter = useCallback(() => void window.api.commitFilter(), []);

    const clearFilter = useCallback(() => {
        recordFilter({ tree: null });
        setFilter(null);
    }, []);

    const filterBroken = useMemo(
        () => filterIsBroken(filter, allTags, allCategories),
        [filter, allTags, allCategories],
    );
    const tagFilter = filterBroken ? null : filter;

    // --- The text search ---
    const modelStatus = useModelStatus();
    const canSearch = !!modelStatus?.installed && !modelStatus.indexError;
    const [textQuery, setTextQueryState] = useState("");
    const setTextQuery = useCallback((text: string) => setTextQueryState(text.trim().replace(/\s+/g, " ")), []);
    const [found, setFound] = useState<(TextSearch & { order: number[]; sure: number }) | null>(null);
    const [noesVersion, setNoesVersion] = useState(0);
    const [textNoes, setTextNoes] = useState<number[]>([]);
    const [showLeftOut, setShowLeftOut] = useState(false);
    useEffect(() => setShowLeftOut(false), [textQuery]);
    useEffect(() => {
        if (!textQuery || !canSearch) {
            setFound(null);
            setTextNoes([]);
            return;
        }
        let stale = false;
        // The last result stays meanwhile (no flash of everything).
        setFound((f) => (f ? { ...f, busy: true } : f));
        void Promise.all([window.api.modelSearch(textQuery, null), window.api.modelSearchNoes(textQuery)]).then(
            ([r, noes]) => {
                if (stale) return;
                setTextNoes(noes);
                setFound({
                    words: textQuery,
                    busy: false,
                    error: r.error,
                    order: r.order,
                    sure: r.sure,
                    matches: r.error ? [] : r.order.slice(0, r.sure),
                    moments: r.moments,
                    unread: r.unread,
                });
            },
        );
        return () => {
            stale = true;
        };
    }, [textQuery, canSearch, noesVersion]);
    const [textHistoryVersion, setTextHistoryVersion] = useState(0);
    const recordTextSearch = useCallback(
        (text: string) => {
            if (!text.trim() || !canSearch) return;
            void window.api.modelSearchRecord(text).then(() => setTextHistoryVersion((v) => v + 1));
        },
        [canSearch],
    );
    const setTextNo = useCallback(
        (fileId: number, on: boolean) => {
            if (!textQuery) return;
            // At once here; the new matches follow.
            setTextNoes((n) => (on ? [fileId, ...n.filter((id) => id !== fileId)] : n.filter((id) => id !== fileId)));
            void window.api.modelSearchNo(textQuery, fileId, on).then(() => {
                setNoesVersion((v) => v + 1);
                recordTextSearch(textQuery);
            });
        },
        [textQuery, recordTextSearch],
    );
    const textSearch = useMemo<TextSearch | null>(() => {
        if (!found) return null;
        const noes = new Set(textNoes);
        const kept = found.matches.filter((id) => !noes.has(id));
        return { ...found, matches: showLeftOut ? [...kept, ...textNoes] : kept };
    }, [found, textNoes, showLeftOut]);

    const activeFilter = useMemo<FilterNode | null>(() => {
        if (!textSearch) return tagFilter;
        const files: FilterNode = { kind: "files", ids: textSearch.matches, label: textSearch.words };
        return tagFilter ? { kind: "group", op: "and", items: [tagFilter, files] } : files;
    }, [tagFilter, textSearch]);
    const activeFilterKey = useMemo(() => filterKey(activeFilter), [activeFilter]);

    const resetTags = useCallback(() => {
        setAllTags([]);
        setAllCategories([]);
        setImplications([]);
        setFilter(null);
        setTextQueryState("");
    }, []);

    // --- Tag CRUD ---

    const createTag = useCallback(
        async (name: string, categoryId: number | null) => {
            await window.api.createTag(name, categoryId);
            await refreshTags();
        },
        [refreshTags],
    );

    const updateTag = useCallback(
        async (id: number, name: string, categoryId: number | null) => {
            const result = await window.api.updateTag(id, name, categoryId);
            if (!result.ok) return result;
            // Swap in the saved values without a round-trip
            setAllTags((prev) =>
                prev.map((t) => (t.id === id ? result.tag : t)),
            );
            return { ok: true as const };
        },
        [],
    );

    const mergeTags = useCallback(
        async (sourceId: number, targetId: number) => {
            const result = await window.api.mergeTags(sourceId, targetId);
            if (!result.ok) return result;
            await refreshTags();
            // The filter follows the merge (main rewrites the recent ones).
            setFilter((prev) => (prev ? replaceTag(prev, sourceId, targetId) : prev));
            return result;
        },
        [refreshTags],
    );

    // --- Tag links ---

    const addImplication = useCallback(
        async (tagId: number, impliesId: number) => {
            const result = await window.api.addTagImplication(tagId, impliesId);
            setImplications(await window.api.getTagImplications());
            return result;
        },
        [],
    );

    const removeImplication = useCallback(
        async (tagId: number, impliesId: number) => {
            await window.api.removeTagImplication(tagId, impliesId);
            setImplications(await window.api.getTagImplications());
        },
        [],
    );

    const deleteTag = useCallback(async (id: number) => {
        await window.api.deleteTag(id);
        setAllTags((prev) => prev.filter((t) => t.id !== id));
        setImplications((prev) =>
            prev.filter((l) => l.tag_id !== id && l.implies_id !== id),
        );
        // A filter using it is now broken (see filterBroken).
    }, []);

    const reorderTags = useCallback(
        async (categoryId: number | null, tagIds: number[]) => {
            // Optimistic, so a dragged tag doesn't jump back for a moment.
            const position = new Map(tagIds.map((id, i) => [id, i]));
            setAllTags((prev) =>
                prev.map((t) =>
                    position.has(t.id)
                        ? { ...t, category_id: categoryId, order_index: position.get(t.id)! }
                        : t.category_id === categoryId
                          ? { ...t, order_index: t.order_index + tagIds.length }
                          : t,
                ),
            );
            await window.api.reorderTags(categoryId, tagIds);
            await refreshTags();
        },
        [refreshTags],
    );

    const setTagSweep = useCallback(async (tagId: number, on: boolean) => {
        setAllTags((prev) => prev.map((t) => (t.id === tagId ? { ...t, sweep: on ? 1 : 0 } : t)));
        await window.api.setTagSweep(tagId, on);
    }, []);

    const setTagDescription = useCallback(async (tagId: number, text: string) => {
        const clean = text.trim().replace(/\s+/g, " ").slice(0, 300) || null;
        setAllTags((prev) => prev.map((t) => (t.id === tagId ? { ...t, description: clean } : t)));
        await window.api.setTagDescription(tagId, text);
    }, []);

    const setTagDescriptionOff = useCallback(async (tagId: number, off: boolean) => {
        setAllTags((prev) => prev.map((t) => (t.id === tagId ? { ...t, description_off: off ? 1 : 0 } : t)));
        await window.api.setTagDescriptionOff(tagId, off);
    }, []);

    const setCategoryTagsSweep = useCallback(async (categoryId: number, on: boolean) => {
        setAllTags((prev) =>
            prev.map((t) => (t.category_id === categoryId ? { ...t, sweep: on ? 1 : 0 } : t)),
        );
        await window.api.setCategoryTagsSweep(categoryId, on);
    }, []);

    // --- Category CRUD ---

    const createCategory = useCallback(
        async (name: string, color: string, icon: string) => {
            await window.api.createTagCategory(name, color, icon);
            await refreshTags();
            console.log("create category");
        },
        [refreshTags],
    );

    const updateCategory = useCallback(
    async (
        id: number,
        updates: Partial<Pick<DbTagCategory, "name" | "color" | "icon" | "order_index" | "sweep">>,
    ) => {
        await window.api.updateTagCategory(id, updates);
        // Optimistic update
        setAllCategories((prev) =>
            prev.map((c) => (c.id === id ? { ...c, ...updates } : c)),
        );
    },
    [],
);

    const deleteCategory = useCallback(async (id: number) => {
        await window.api.deleteTagCategory(id);
        // Null out category_id on any tags that belonged to it
        setAllTags((prev) =>
            prev.map((t) =>
                t.category_id === id ? { ...t, category_id: null } : t,
            ),
        );
        setAllCategories((prev) => prev.filter((c) => c.id !== id));
        // A filter counting tags in it is now broken (see filterBroken).
    }, []);

    return (
        <TagsContext.Provider
            value={{
                allTags: allTagsWithCategory,
                allCategories,
                implications,
                filter,
                activeFilter,
                activeFilterKey,
                filterBroken,
                applyFilter,
                clearFilter,
                commitFilter,
                resetTags,
                textQuery,
                setTextQuery,
                textSearch,
                textNoes,
                setTextNo,
                showLeftOut,
                setShowLeftOut,
                canSearch,
                recordTextSearch,
                textHistoryVersion,
                refreshTags,
                createTag,
                updateTag,
                mergeTags,
                addImplication,
                removeImplication,
                deleteTag,
                createCategory,
                updateCategory,
                deleteCategory,
                reorderTags,
                setTagSweep,
                setTagDescription,
                setTagDescriptionOff,
                setCategoryTagsSweep,
                getTagsWithCategory,
                tagMap
            }}
        >
            {children}
        </TagsContext.Provider>
    );
}

export const useTags = () => useContext(TagsContext);
