import { FolderNode } from "@renderer/shared/types/types";
import {
    createContext,
    useContext,
    useState,
    useCallback,
    useEffect,
    useRef,
} from "react";


interface FolderContextValue {
    // Structure
    rootPath: string | null;
    setRootPath: (path: string) => void;
    folders: FolderNode[];
    refreshFolders: () => Promise<void>;

    // Looking: Browse shows one collection (or all files, or Unsorted)
    // without touching the selection. Not looking, Browse shows the
    // selection. Compare, Sweep and Pass always use the selection.
    /** A look is on. */
    looking: boolean;
    /** The collection looked at (null: all files, or Unsorted). */
    activeFolder: string | null;
    /** Looks at a collection (null: all files). */
    setActiveFolder: (path: string | null) => void;
    /** Looking at the files directly in the library folder. activeFolder
     *  is null while this is on. */
    showUnsorted: boolean;
    /** Looks at Unsorted (false: leaves Unsorted, the look stays). */
    setShowUnsorted: (show: boolean) => void;
    /** Back to the selection. */
    endLook: () => void;

    // Filtering
    checkedFolders: Set<string>;
    toggleFolder: (path: string, allPaths: string[]) => void;
    checkAll: () => void;
    setAllChecked: (paths: string[]) => void;
    /** Every collection (and Unsorted) selected. */
    selectAll: () => void;
    /** Derived: null = every collection selected (no limit, Unsorted
     *  included), [] = none selected (no files), else the selected ones. */
    folderPrefixes: string[] | null;

    // Compare's per-side folder checkboxes (session only). Same rules as
    // checkedFolders: none or all checked means no folder limit.

    // Folder metadata to prompt changes throughout app
    folderMetaVersion: number;
    handleFolderMetadataChanged: () => void;

    // Cleanup
    resetFolders: () => void;
}

const FolderContext = createContext<FolderContextValue>({
    rootPath: null,
    setRootPath: (path: string) => {},
    folders: [],
    refreshFolders: async () => {},
    looking: false,
    activeFolder: null,
    setActiveFolder: () => {},
    showUnsorted: false,
    setShowUnsorted: () => {},
    endLook: () => {},
    checkedFolders: new Set(),
    toggleFolder: () => {},
    checkAll: () => {},
    setAllChecked: () => {},
    selectAll: () => {},
    folderPrefixes: null,
    folderMetaVersion: 0,
    handleFolderMetadataChanged: () => {},
    resetFolders: () => {}
});

/** Unsorted's key in the selection (files directly in the library folder). */
export const UNSORTED = "";

/** Everything the selection can hold: Unsorted and every folder. */
function selectable(nodes: FolderNode[]): string[] {
    return [UNSORTED, ...getAllPaths(nodes)];
}

function getAllPaths(nodes: FolderNode[]): string[] {
    return nodes.flatMap((n) => [n.relativePath, ...getAllPaths(n.children)]);
}

// Path sets after a folder rename / removal (the folder and everything in it).
function renameInSet(
    prev: Set<string>,
    oldPath: string,
    newPath: string,
): Set<string> {
    const next = new Set<string>();
    for (const p of prev) {
        if (p === oldPath) next.add(newPath);
        else if (p.startsWith(oldPath + "/"))
            next.add(newPath + p.slice(oldPath.length));
        else next.add(p);
    }
    return next;
}

function removeFromSet(prev: Set<string>, path: string): Set<string> {
    const next = new Set(prev);
    for (const p of [...next]) {
        if (p === path || p.startsWith(path + "/")) next.delete(p);
    }
    return next;
}

function rebaseChildren(
    nodes: FolderNode[],
    oldBase: string,
    newBase: string,
): FolderNode[] {
    return nodes.map((n) => ({
        ...n,
        relativePath: newBase + n.relativePath.slice(oldBase.length),
        children: rebaseChildren(n.children, oldBase, newBase),
    }));
}

// helper — walks the tree and renames the matching node
function renameFolderNode(
    nodes: FolderNode[],
    oldPath: string,
    newPath: string,
): FolderNode[] {
    return nodes.map((n) => {
        if (n.relativePath === oldPath) {
            return {
                ...n,
                name: newPath.split("/").pop()!,
                relativePath: newPath,
                children: rebaseChildren(n.children, oldPath, newPath),
            };
        }
        if (oldPath.startsWith(n.relativePath + "/")) {
            return {
                ...n,
                children: renameFolderNode(n.children, oldPath, newPath),
            };
        }
        return n;
    });
}

export function FolderProvider({ children }: { children: React.ReactNode }) {
    const [rootPath, setRootPath] = useState<string | null>(null);
    const [folders, setFolders] = useState<FolderNode[]>([]);
    const [activeFolder, setActiveFolder] = useState<string | null>(null);
    const [showUnsorted, setShowUnsorted] = useState(false);
    const [looking, setLooking] = useState(false);
    const lookAtFolder = useCallback((path: string | null) => {
        setShowUnsorted(false);
        setActiveFolder(path);
        setLooking(true);
    }, []);
    const lookAtUnsorted = useCallback((on: boolean) => {
        setShowUnsorted(on);
        if (!on) return;
        setActiveFolder(null);
        setLooking(true);
    }, []);
    const endLook = useCallback(() => {
        setLooking(false);
        setActiveFolder(null);
        setShowUnsorted(false);
    }, []);
    const [checkedFolders, setCheckedFolders] = useState<Set<string>>(
        new Set(),
    );
    const [folderMetaVersion, setFolderMetaVersion] = useState(0);
    
    const handleFolderMetadataChanged = useCallback(() => {
        setFolderMetaVersion((v) => v + 1);
    }, []);

    // The folders as of now, for callbacks that outlive a render.
    const foldersRef = useRef(folders);
    foldersRef.current = folders;
    const loadedOnce = useRef(false);
    useEffect(() => {
        loadedOnce.current = false;
    }, [rootPath]);

    // New folders join the selection when every folder was selected, so
    // "all collections" stays all (from the app or from Finder).
    const joinIfAllSelected = useCallback((added: string[]) => {
        if (added.length === 0) return;
        const before = selectable(foldersRef.current);
        setCheckedFolders((prev) => {
            if (!before.every((p) => prev.has(p))) return prev;
            const next = new Set(prev);
            added.forEach((p) => next.add(p));
            return next;
        });
    }, []);

    // on mount, try to restore saved root path
    useEffect(() => {
        window.api.getRootPath().then((path) => {
            if (path) {
                setRootPath(path);
            }
        });
    }, []);

    useEffect(() => {
        if (rootPath) refreshFolders();
    }, [rootPath]);

    useEffect(() => {
        if (!rootPath) return;

        const unsubs = [
            window.api.onFolderRenamed(({ oldRelativePath, relativePath }) => {
                setFolders((prev) =>
                    renameFolderNode(prev, oldRelativePath, relativePath),
                );
                setActiveFolder((prev) =>
                    prev === oldRelativePath ? relativePath : prev,
                );
                setCheckedFolders((prev) =>
                    renameInSet(prev, oldRelativePath, relativePath),
                );
            }),

            window.api.onFolderRemoved(({ relativePath }) => {
                setFolders((prev) =>
                    prev.filter((f) => f.relativePath !== relativePath),
                );
                setActiveFolder((prev) => {
                    if (prev !== relativePath) return prev;
                    setLooking(false);
                    return null;
                });
                setCheckedFolders((prev) => removeFromSet(prev, relativePath));
            }),

            window.api.onFolderAdded(({ relativePath }) => {
                const depth = relativePath.split("/").filter(Boolean).length;
                if (depth !== 1) return;
                joinIfAllSelected([relativePath]);
                setFolders((prev) => prev.some((f) => f.relativePath === relativePath) ? prev : [
                    ...prev,
                    {
                        name: relativePath.split("/").pop() ?? relativePath,
                        relativePath,
                        children: [],
                    },
                ]);
            }),
        ];

        return () => unsubs.forEach((unsub) => unsub());
    }, [rootPath]);

    // Selection changes made by hand (checkboxes, clear, select all, reset)
    // go in the undo history; consecutive ones join one step (main/undo.ts).
    // Automatic ones (first load, a new folder joining, a folder removed)
    // don't.
    const checkedRef = useRef(checkedFolders);
    checkedRef.current = checkedFolders;
    const changeSelection = useCallback((fn: (prev: Set<string>) => Set<string>) => {
        const before = checkedRef.current;
        const after = fn(before);
        checkedRef.current = after;
        setCheckedFolders(after);
        void window.api.recordSelectionStep([...before], [...after]);
    }, []);

    // Undo / redo of a selection step puts that selection back.
    useEffect(
        () =>
            window.api.onHistoryApplied((a) => {
                if (a.error || a.meta?.kind !== "selection") return;
                const next = new Set(a.direction === "undo" ? a.meta.before : a.meta.after);
                checkedRef.current = next;
                setCheckedFolders(next);
            }),
        [],
    );

    const checkAll = useCallback(() => {
        const allPaths = selectable(folders);
        changeSelection((prev) =>
            allPaths.every((p) => prev.has(p)) ? new Set() : new Set(allPaths),
        );
    }, [folders, changeSelection]);

    const refreshFolders = useCallback(async () => {
        const next = await window.api.getSubfolders();
        // The library's first load selects everything. After that, new
        // folders join the selection only while everything is selected.
        if (!loadedOnce.current) {
            loadedOnce.current = true;
            setCheckedFolders(new Set(selectable(next)));
        } else {
            const known = new Set(selectable(foldersRef.current));
            joinIfAllSelected(selectable(next).filter((p) => !known.has(p)));
        }
        setFolders(next);
    }, [joinIfAllSelected]);

    const toggleFolder = useCallback(
        (path: string, allPaths: string[]) =>
            changeSelection((prev) => {
                const next = new Set(prev);
                if (next.has(path)) allPaths.forEach((p) => next.delete(p));
                else allPaths.forEach((p) => next.add(p));
                return next;
            }),
        [changeSelection],
    );

    const setAllChecked = useCallback(
        (paths: string[]) => changeSelection(() => new Set(paths)),
        [changeSelection],
    );
    const selectAll = useCallback(
        () => changeSelection(() => new Set(selectable(foldersRef.current))),
        [changeSelection],
    );


    const resetFolders = useCallback(() => {
        setRootPath(null);
        setFolders([]);
        setActiveFolder(null);
        setShowUnsorted(false);
        setLooking(false);
        setCheckedFolders(new Set());

    }, []);

    // Derived: see folderPrefixes above.
    const allPaths = selectable(folders);
    const folderPrefixes = allPaths.every((p) => checkedFolders.has(p))
        ? null
        : allPaths.filter((p) => checkedFolders.has(p));

    return (
        <FolderContext.Provider
            value={{
                rootPath,
                setRootPath,
                folders,
                refreshFolders,
                looking,
                activeFolder,
                setActiveFolder: lookAtFolder,
                showUnsorted,
                setShowUnsorted: lookAtUnsorted,
                endLook,
                checkedFolders,
                toggleFolder,
                checkAll,
                setAllChecked,
                selectAll,
                folderPrefixes,
                folderMetaVersion,
                handleFolderMetadataChanged,
                resetFolders
            }}
        >
            {children}
        </FolderContext.Provider>
    );
}

export const useFolders = () => useContext(FolderContext);
