import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/globals.css";
import { SettingsProvider } from "./contexts/SettingsContext";
import { StatusProvider } from "./contexts/StatusContext";
import { FolderProvider } from "./contexts/FolderContext";
import { TagsProvider } from "./contexts/TagsContext";
import { DragProvider } from "./contexts/DragContext";
import { PinProvider } from "./contexts/PinContext";
import { SimilarRequestProvider } from "./contexts/SimilarRequestContext";
import { RankProvider } from "./contexts/RankContext";
import { TagPointerProvider } from "./contexts/TagPointerContext";
import { PassProvider } from "./contexts/PassContext";
import { PendingChangeProvider } from "./contexts/PendingChangeContext";
import { MediaLayerProvider } from "./media/MediaLayer";
import { ExportsProvider } from "./contexts/ExportsContext";
import { SubfolderProvider } from "./contexts/SubfolderContext";
import { CollectionsProvider } from "./contexts/CollectionsContext";
import { ErrorLogBoundary, startErrorLog } from "./lib/errorLog";

startErrorLog();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
        <ErrorLogBoundary>
        <FolderProvider>
            <TagsProvider>
                <SettingsProvider>
                <SubfolderProvider>
                    <StatusProvider>
                        <DragProvider>
                                <PinProvider>
                                <SimilarRequestProvider>
                                    <RankProvider>
                                        <TagPointerProvider>
                                            <PassProvider>
                                                <PendingChangeProvider>
                                                    <MediaLayerProvider>
                                                        <ExportsProvider>
                                                            <CollectionsProvider>
                                                                <App />
                                                            </CollectionsProvider>
                                                        </ExportsProvider>
                                                    </MediaLayerProvider>
                                                </PendingChangeProvider>
                                            </PassProvider>
                                        </TagPointerProvider>
                                    </RankProvider>
                                </SimilarRequestProvider>
                                </PinProvider>
                        </DragProvider>
                    </StatusProvider>
                </SubfolderProvider>
                </SettingsProvider>
            </TagsProvider>
        </FolderProvider>
        </ErrorLogBoundary>
    </React.StrictMode>,
);
