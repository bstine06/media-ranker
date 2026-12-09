import {
    useCallback,
    useEffect,
    useRef,
    useState,
} from "react";
import { DbFile, View } from "@renderer/shared/types/types";
import { useFolders } from "@renderer/contexts/FolderContext";
import ScrollView, { InspectProps } from "./ScrollView";
import { showInFolder } from "@renderer/lib/filesystem";
import { SlotResolver } from "@renderer/hooks/useScrollSlots";
import { useModelStatus } from "@renderer/hooks/useModelStatus";
import { usePin } from "@renderer/contexts/PinContext";
import { useSimilarRequest } from "@renderer/contexts/SimilarRequestContext";
import { siblingOf } from "@renderer/lib/fileView";


export default function SingleFileView({
    onClose,
    file,
    active,
    setView,
    inspect,
    siblings,
    onFileChange,
}: {
    onClose: () => void;
    file: DbFile;
    active: boolean;
    setView: (view: View) => void;
    /** Opened as an inspection (grows from its spot; see ScrollView). */
    inspect?: InspectProps;
    /** The files Q / E step through, in order (Compare: its sides, left to
     *  right), read at each step. Unset: just this one. */
    siblings?: () => DbFile[];
    /** A step brought another file on screen. */
    onFileChange?: (file: DbFile) => void;
}): JSX.Element {
    const [folderProfileHash, setFolderProfileHash] = useState<string | null>(
        null,
    );

    const { rootPath, setActiveFolder, setShowUnsorted, folderMetaVersion } = useFolders();
    // Find similar (shown in Browse) and Pin (in Compare), as in Browse's own
    // file view.
    const modelStatus = useModelStatus();
    const canSimilar = !!modelStatus?.installed && !modelStatus.indexError;
    const { requestSimilar } = useSimilarRequest();
    const { pin } = usePin();

    // Its file deleted (here, by a redo, in Finder): there's nothing to
    // move on to, so the view closes. Renames are followed first, so the
    // path compared is the current one.
    const pathRef = useRef(file.path);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    useEffect(() => {
        pathRef.current = file.path;
        const offRenamed = window.api.onMediaRenamed(({ oldRelativePath, relativePath }) => {
            if (oldRelativePath === pathRef.current) pathRef.current = relativePath;
        });
        const offRemoved = window.api.onMediaRemoved(({ relativePath }) => {
            if (relativePath === pathRef.current) onCloseRef.current();
        });
        return () => {
            offRenamed();
            offRemoved();
        };
    }, [file.id, file.path]);

    // Q / E: the file next to the one on screen in `siblings` (none at
    // either end).
    const shownId = useRef(file.id);
    const siblingsRef = useRef(siblings);
    siblingsRef.current = siblings;
    const resolver: SlotResolver = useCallback(
        async (dir) => siblingOf(siblingsRef.current?.() ?? [], shownId.current, dir),
        [],
    );
    const onFileChangeRef = useRef(onFileChange);
    onFileChangeRef.current = onFileChange;
    const onShown = useCallback((f: DbFile) => {
        shownId.current = f.id;
        onFileChangeRef.current?.(f);
    }, []);

    // Folder profile image
    const folder =
        file?.path.split("/")[0] ?? null;
    useEffect(() => {
        if (!folder) return;
        window.api
            .getFolder(folder)
            .then((f) => setFolderProfileHash(f?.profile_image_hash ?? null))
            .catch(() => setFolderProfileHash(null));
    }, [folder, folderMetaVersion]);

    if (!file)
        return (
            <div className="flex flex-1 items-center justify-center text-neutral-500">
                No file found
            </div>
        );

    return (
        <ScrollView
            onClose={onClose}
            initialFile={file}
            resolver={resolver}
            active={active}
            rootPath={rootPath!}
            folderProfileHash={folderProfileHash}
            onFolderClick={(folderName) => {
                setActiveFolder(folderName);
                if (folderName === null) setShowUnsorted(true);
                setView("browse");
            }}
            onFileClick={(file) => showInFolder(rootPath!, file.path)}
            onFileChange={onShown}
            inspect={inspect}
            onSimilar={
                canSimilar
                    ? (f, scope) => {
                          requestSimilar(f, scope === "here" ? "collection" : "library");
                          onClose();
                          setView("browse");
                      }
                    : undefined
            }
            similarHereLabel="Similar in its collection"
            onPin={(f) => {
                pin(f);
                onClose();
                setView("compare");
            }}
        />
    );
}
