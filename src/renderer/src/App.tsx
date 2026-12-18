import { FlattenPrompt } from "./components/FlattenDialog";
import { useEffect, useState, useCallback } from "react";
import type { DbFile, FolderNode, View } from "./shared/types/types";
import BrowseView from "./browse/components/BrowseView";
import Sidebar from "./components/Sidebar";
import { useKeyboardShortcut } from "./hooks/useKeyboard";
import { useSettings } from "./contexts/SettingsContext";
import { useStatus } from "./contexts/StatusContext";
import WelcomeScreen from "./components/WelcomeScreen";
import { useTags } from "./contexts/TagsContext";
import { useFolders } from "./contexts/FolderContext";
import ScrollView from "./components/ScrollView";
import CompareView from "./components/CompareView";
import PassView from "./components/PassView";
import SweepView from "./components/SweepView";
import TagManagerView from "./components/TagManagerView";
import SitesWindow from "./components/collections/SitesWindow";
import { CursorPointer } from "./components/TagPointer";
import { HeartStamps } from "./lib/heart";
import { HistoryDrawer, UndoToast } from "./components/History";
import TopBar from "./components/TopBar";

/** The views the top bar narrows (the sidebar's first row). */
const MEDIA_VIEWS = new Set<View>(["browse", "compare", "sweep", "pass"]);
import { PendingDock } from "./components/PendingDock";
import SingleFileView from "./components/SingleFileView";
import { usePendingChange } from "./contexts/PendingChangeContext";
import { KEYS, isTyping } from "./lib/keys";
import { useTagPointer } from "./contexts/TagPointerContext";
import { MediaScope } from "./media/MediaLayer";
import ExportsView from "./components/ExportsView";
import StatsView from "./components/StatsView";
import CullView from "./components/CullView";
import SettingsView from "./components/SettingsView";
import { useExports } from "./contexts/ExportsContext";

export default function App(): JSX.Element {
    const [view, setView] = useState<View>("browse");
    const [isScanning, setIsScanning] = useState(false);
    const [scanResult, setScanResult] = useState<{
        scanned: number;
        added: number;
    } | null>(null);
    const { toggleHoverPreview } = useSettings();

    const [welcomeMessage, setWelcomeMessage] = useState<string | null>(null);
    const [isFullscreen, setIsFullscreen] = useState(false);
    // Focus (F, in every view): the sidebar and the undo history away, till
    // F again; the top bar stays. A docked pending change stays (it waits on
    // an answer). The window's own full screen is separate: the green
    // button's alone.
    const [focus, setFocus] = useState(false);
    // H, in every view: the top bar away too (with whatever H hides in the
    // view itself: the tag pointer, Compare's info, Sweep's overlay).
    const [barHidden, setBarHidden] = useState(false);
    const { pickingRef } = useTagPointer();
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.code !== KEYS.focus || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
            if (isTyping() || pickingRef.current || document.querySelector("[data-modal]")) return;
            e.preventDefault();
            setFocus((f) => !f);
        };
        // Capture: the views' own H handlers claim the key, so this goes
        // first and leaves it to them.
        const onHide = (e: KeyboardEvent) => {
            if (e.code !== KEYS.hide || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
            if (isTyping() || pickingRef.current || document.querySelector("[data-modal]")) return;
            setBarHidden((h) => !h);
        };
        window.addEventListener("keydown", onKey);
        window.addEventListener("keydown", onHide, true);
        return () => {
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("keydown", onHide, true);
        };
    }, [pickingRef]);

    const { setStatus, resetStatus } = useStatus();
    // Export on a file already exported that way: to the Exports view.
    const { openTick } = useExports();
    useEffect(() => {
        if (openTick === 0) return;
        setOpenFile(null);
        setView("exports");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [openTick]);
    const {
        rootPath,
        setRootPath,
        refreshFolders,
        activeFolder,
        setActiveFolder,
        setShowUnsorted,
        resetFolders,
    } = useFolders();
    const { resetTags } = useTags();
    // A file opened from the pending-change dock shows in place of the view.
    const { docked, openFile, setOpenFile } = usePendingChange();
    const shown: View | null = openFile ? null : view;
    // The Model's reading pauses while Sweep is open (it plays the most).
    useEffect(() => {
        void window.api.modelSweepOpen(shown === "sweep");
    }, [shown]);
    // Esc closes it, back to the view (like ← Back). Not while typing or
    // with a confirm box up; an open tag picker keeps Esc for itself.
    const fileOpen = !!openFile;
    useEffect(() => {
        if (!fileOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.code !== "Escape" || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
            if (document.querySelector("[data-modal]")) return;
            e.preventDefault();
            setOpenFile(null);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [fileOpen, setOpenFile]);

    useEffect(() => {
        window.api.onLibraryInvalid(() => {
            setView("browse");
            setIsScanning(false);
            setScanResult(null);
            resetFolders();
            resetTags();
            setStatus("Couldn't find the library folder.");
            setWelcomeMessage(
                "Library folder was moved or renamed. Please select a new location.",
            );
        });
    }, []);

    // Catch-up scan at launch (files changed while the app was closed). Runs
    // in the background; the library is usable meanwhile.
    useEffect(() => {
        const unsubs = [
            window.api.onLibraryScanStarted(() => {
                setStatus("Checking library for changes…");
            }),
            window.api.onLibraryScanned((result) => {
                if (!result) {
                    setStatus("Couldn't check the library for changes.");
                    return;
                }
                setScanResult({ scanned: result.scanned, added: result.added });
                refreshFolders();
                if (result.added > 0) {
                    setStatus(
                        `Found ${result.added} new file${result.added === 1 ? "" : "s"}`,
                    );
                    setTimeout(resetStatus, 3000);
                } else {
                    resetStatus();
                }
            }),
        ];
        return () => unsubs.forEach((u) => u());
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const cleanup = window.api.onFullscreenChange((isFullscreen) => {
            console.log("Fullscreen changed:", isFullscreen);
            setIsFullscreen(isFullscreen);
        });
        return cleanup;
    }, []);

    const toggleHoverzoom = useCallback(() => {
        toggleHoverPreview();
    }, []);

    useKeyboardShortcut({ key: "z", onKeyPressed: toggleHoverzoom });

    const openLibrary = useCallback(
        async (path: string, activeFolder: string | null = null) => {
            setIsScanning(true);
            await new Promise((resolve) => setTimeout(resolve, 1000));
            setWelcomeMessage("Scanning the selected library...");
            setStatus(activeFolder ? "Rescanning..." : "Opening library...");

            // The path changes here only once main has the new library open,
            // or anything loading in between would read the old one.
            let result;
            try {
                result = await window.api.openLibrary(path);
            } catch (e) {
                setRootPath(path);
                setStatus(
                    "Library not found. Change library to select a valid folder.",
                );
                setIsScanning(false);
                return;
            }
            setRootPath(path);

            setScanResult({ scanned: result.scanned, added: result.added });
            await refreshFolders();
            setActiveFolder(activeFolder);
            resetStatus();
            setIsScanning(false);
        },
        [refreshFolders, setActiveFolder],
    );

    const handleSelectFolder = async () => {
        const path = await window.api.selectRootFolder();
        if (path) await openLibrary(path);
    };

    const handleRescanLibrary = async () => {
        const path = await window.api.getRootPath();
        if (path) await openLibrary(path, activeFolder);
    };

    if (!rootPath || isScanning) {
        return (
            <WelcomeScreen
                onSelect={handleSelectFolder}
                isLoading={isScanning}
                message={welcomeMessage}
            />
        );
    }

    return (
        <div className="flex h-full flex-col">
            {!isFullscreen && (
                <div className="titlebar-drag flex h-10 shrink-0 items-center bg-neutral-900 px-4 pl-20">
                    <div className="titlebar-drag flex flex-1 items-center justify-center">
                        <span className="text-sm font-medium text-neutral-400">
                            Sift
                        </span>
                        {scanResult && (
                            <span className="ml-3 text-xs text-neutral-600">
                                {scanResult.scanned} files · {scanResult.added}{" "}
                                new
                            </span>
                        )}
                    </div>
                </div>
            )}

            <div className="flex flex-1 overflow-hidden">
                {!focus && (
                    <Sidebar
                        view={view}
                        setView={setView}
                        onChangeLibrary={handleSelectFolder}
                        onRescanLibrary={handleRescanLibrary}
                        isFullscreen={isFullscreen}
                    />
                )}

                <main className="flex flex-1 flex-col overflow-hidden bg-neutral-950 min-w-0">
                    {!barHidden && shown && MEDIA_VIEWS.has(shown) && <TopBar view={shown} />}
                    <div
                        className={
                            shown === "browse"
                                ? "flex flex-1 flex-col overflow-hidden"
                                : "hidden"
                        }
                    >
                        <MediaScope name="browse">
                        <BrowseView
                            setView={setView}
                            active={shown === "browse"}
                        />
                        </MediaScope>
                    </div>
                    <div
                        className={
                            shown === "compare"
                                ? "flex flex-1 flex-col overflow-hidden"
                                : "hidden"
                        }
                    >
                        <MediaScope name="compare">
                        <CompareView
                            active={shown === "compare"}
                            setView={setView}
                        />
                        </MediaScope>
                    </div>
                    <div
                        className={
                            shown === "sweep"
                                ? "flex flex-1 flex-col overflow-hidden"
                                : "hidden"
                        }
                    >
                        <MediaScope name="sweep">
                        <SweepView
                            active={shown === "sweep"}
                            setView={setView}
                            focus={focus}
                        />
                        </MediaScope>
                    </div>
                    <div
                        className={
                            shown === "pass"
                                ? "flex flex-1 flex-col overflow-hidden"
                                : "hidden"
                        }
                    >
                        <MediaScope name="pass">
                        <PassView
                            active={shown === "pass"}
                            setView={setView}
                        />
                        </MediaScope>
                    </div>
                    <div
                        className={
                            shown === "tag-manager"
                                ? "flex flex-1 flex-col overflow-hidden"
                                : "hidden"
                        }
                    >
                        <TagManagerView
                            active={shown === "tag-manager"}
                            setView={setView}
                        />
                    </div>
                    <div
                        className={
                            shown === "exports"
                                ? "flex flex-1 flex-col overflow-hidden"
                                : "hidden"
                        }
                    >
                        <ExportsView active={shown === "exports"} setView={setView} />
                    </div>
                    <div
                        className={
                            shown === "stats"
                                ? "flex flex-1 flex-col overflow-hidden"
                                : "hidden"
                        }
                    >
                        <StatsView active={shown === "stats"} />
                    </div>
                    <div
                        className={
                            shown === "cull"
                                ? "flex flex-1 flex-col overflow-hidden"
                                : "hidden"
                        }
                    >
                        <MediaScope name="cull">
                        <CullView active={shown === "cull"} setView={setView} />
                        </MediaScope>
                    </div>
                    <div
                        className={
                            shown === "settings"
                                ? "flex flex-1 flex-col overflow-hidden"
                                : "hidden"
                        }
                    >
                        <MediaScope name="settings">
                        <SettingsView
                            active={shown === "settings"}
                            setView={setView}
                            onRescanLibrary={handleRescanLibrary}
                            onChangeLibrary={handleSelectFolder}
                        />
                        </MediaScope>
                    </div>
                    {openFile && (
                        <div className="flex flex-1 flex-col overflow-hidden">
                            <MediaScope name="panel">
                            <SingleFileView
                                key={openFile.id}
                                file={openFile}
                                active={true}
                                setView={(v) => {
                                    setOpenFile(null);
                                    setView(v);
                                }}
                                onClose={() => setOpenFile(null)}
                            />
                            </MediaScope>
                        </div>
                    )}
                </main>
                {docked ? (
                    <MediaScope name="dock">
                    <PendingDock
                        onOpenFolder={(path) => {
                            setOpenFile(null);
                            setActiveFolder(path);
                            setShowUnsorted(false);
                            setView("browse");
                        }}
                    />
                    </MediaScope>
                ) : (
                    !focus && <HistoryDrawer />
                )}
            </div>
            <CursorPointer />
            <HeartStamps />
            <UndoToast />
            <FlattenPrompt />
            <SitesWindow />
        </div>
    );
}
