import { useEffect, useState } from "react";
import type { DbFolder, FilterNode } from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { pruneFilter, tagStateWords } from "@renderer/lib/tagFilters";
import { describeMeasure, useMeasurers } from "@renderer/lib/measurers";
import ThumbnailImage from "@renderer/shared/components/ThumbnailImage";
import { FolderIcon } from "./icons/FolderIcon";
import { useCollections } from "@renderer/contexts/CollectionsContext";
import { describeFieldPiece } from "@renderer/lib/fieldPiece";
import { SiteIcon } from "./collections/LinkValue";

// A read-only picture of a set of files: which collections, and which tag
// filter, drawn the way the sidebar and the filter tree draw them, so it
// looks the same as where it was set. Used where a number or a job depends
// on the selection (Coverage's Selection view, the pass lobby).

export function ScopeSummary({
    folderPrefixes,
    filter,
    files = null,
}: {
    /** Collections (relative paths); null = all of them. */
    folderPrefixes: string[] | null;
    filter: FilterNode | null;
    /** Files in the scope, if known. */
    files?: number | null;
}): JSX.Element {
    const tree = pruneFilter(filter);
    // Unsorted is always part of a selection, also while it's empty and
    // hidden in the sidebar: no chip for it then.
    const [unsortedEmpty, setUnsortedEmpty] = useState(false);
    const hasUnsorted = !!folderPrefixes?.includes("");
    useEffect(() => {
        if (!hasUnsorted) return;
        let gone = false;
        window.api
            .countRootFiles()
            .then((n) => !gone && setUnsortedEmpty(n === 0))
            .catch(() => {});
        return () => {
            gone = true;
        };
    }, [hasUnsorted, files]);
    const chips = folderPrefixes?.filter((p) => !(p === "" && unsortedEmpty && folderPrefixes.length > 1)) ?? null;
    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
                {folderPrefixes && folderPrefixes.length === 0 ? (
                    <span className="rounded-full bg-amber-950/60 px-2.5 py-1 text-xs text-amber-200">
                        No collections selected
                    </span>
                ) : chips ? (
                    chips.map((p) => <CollectionChip key={p} path={p} />)
                ) : (
                    <span className="rounded-full bg-neutral-800 px-2.5 py-1 text-xs text-neutral-300">
                        All collections
                    </span>
                )}
                {files != null && (
                    <span className="ml-1 text-xs text-neutral-500 tabular-nums">
                        {files.toLocaleString()} file{files === 1 ? "" : "s"}
                    </span>
                )}
            </div>
            {tree && (
                <div className="flex flex-wrap items-center gap-1.5">
                    <FilterView node={tree} top />
                </div>
            )}
        </div>
    );
}

export function CollectionChip({ path }: { path: string }): JSX.Element {
    const [folder, setFolder] = useState<DbFolder | null>(null);
    useEffect(() => {
        let gone = false;
        if (path === "") return;
        window.api
            .getFolder(path)
            .then((f) => {
                if (!gone) setFolder(f);
            })
            .catch(() => {});
        return () => {
            gone = true;
        };
    }, [path]);
    const name = path === "" ? "Unsorted" : folder?.name ?? path.split("/").pop() ?? path;
    return (
        <span className="flex items-center gap-1.5 rounded-full bg-neutral-800 py-0.5 pl-0.5 pr-2.5 text-xs text-neutral-200">
            {folder?.profile_image_hash ? (
                <ThumbnailImage contentHash={folder.profile_image_hash} className="h-5 w-5 rounded-full" />
            ) : (
                <span className="rounded-full bg-neutral-700">
                    <FolderIcon className="m-0.5 h-4 w-4 text-neutral-500" />
                </span>
            )}
            {name}
        </span>
    );
}

const Without = () => (
    <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-red-300">WITHOUT</span>
);

/** A measurement item: "BPM 108–112", amber when it matches nothing (off or gone). */
function MeasureView({ node }: { node: Extract<FilterNode, { kind: "measure" }> }): JSX.Element {
    const m = useMeasurers()?.measurers.find((x) => x.id === node.measurer);
    const idle = !m || !m.on || m.error != null;
    return (
        <span className="flex items-center gap-1">
            {node.without && <Without />}
            <span
                className={`rounded-full px-2 py-0.5 text-xs tabular-nums ${
                    idle ? "bg-amber-950 text-amber-300 ring-1 ring-amber-600/60" : "bg-neutral-700 text-neutral-100"
                }`}
                title={idle ? "Matches nothing until it's switched on (Settings → Measurers)" : undefined}
            >
                {describeMeasure(node, m?.name ?? null)}
            </span>
        </span>
    );
}

/** A collection field item: "Broke ground 2015–2018". */
function FieldView({ node }: { node: Extract<FilterNode, { kind: "field" }> }): JSX.Element {
    const { fields, sites } = useCollections();
    const d = describeFieldPiece(node, fields, sites);
    return (
        <span className="flex items-center gap-1">
            {node.without && <Without />}
            <span
                className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${
                    d.broken ? "bg-red-950 text-red-300 ring-1 ring-red-500" : "bg-neutral-700 text-neutral-100"
                }`}
            >
                <span className="text-neutral-400">{d.field}</span>
                <SiteIcon site={d.site} className="h-3 w-3" />
                {d.text}
            </span>
        </span>
    );
}

function FilterView({ node, top = false }: { node: FilterNode; top?: boolean }): JSX.Element {
    const { tagMap, allCategories } = useTags();

    if (node.kind === "measure") return <MeasureView node={node} />;
    if (node.kind === "field") return <FieldView node={node} />;

    if (node.kind === "files") {
        return (
            <span className="flex items-center gap-1">
                {node.without && <Without />}
                <span className="rounded-full bg-neutral-700 px-2 py-0.5 text-xs text-neutral-100">"{node.label}"</span>
            </span>
        );
    }

    if (node.kind === "tag") {
        const tag = tagMap.get(node.id);
        return (
            <span className="flex items-center gap-1">
                {node.without && <Without />}
                {node.state && <span className="text-[11px] text-neutral-400">{tagStateWords(node.state).slice(0, -2)}</span>}
                <span className="flex items-center gap-1 rounded-full bg-neutral-200 px-2 py-0.5 text-xs text-neutral-900">
                    {tag?.category && (
                        <span
                            className="rounded-full bg-neutral-900 px-1 py-0.5 text-[10px] leading-none"
                            style={{ color: tag.category.color ?? undefined }}
                        >
                            {tag.category.icon}
                        </span>
                    )}
                    {tag?.name ?? "deleted tag"}
                </span>
            </span>
        );
    }

    if (node.kind === "count") {
        const cat = typeof node.from === "number" ? allCategories.find((c) => c.id === node.from) : null;
        const from =
            node.from === "all"
                ? "all categories"
                : node.from === "uncategorized"
                  ? "uncategorized"
                  : cat
                    ? `${cat.icon ?? ""} ${cat.name}`.trim()
                    : "deleted category";
        return (
            <span className="flex items-center gap-1 text-xs text-neutral-300">
                {node.without && <Without />}
                <span className="tabular-nums">
                    {node.op} {node.n}
                </span>
                <span className="text-neutral-500">tags from</span>
                <span>{from}</span>
            </span>
        );
    }

    const items = node.items.flatMap((item, i) => [
        ...(i > 0
            ? [
                  <span key={`op${i}`} className="text-[10px] font-semibold text-neutral-500">
                      {node.op.toUpperCase()}
                  </span>,
              ]
            : []),
        <FilterView key={i} node={item} />,
    ]);
    if (top && !node.without) return <>{items}</>;
    return (
        <span className="flex items-center gap-1">
            {node.without && <Without />}
            <span className="flex flex-wrap items-center gap-1.5 rounded-md border-x-2 border-neutral-600 px-1.5 py-0.5">
                {items}
            </span>
        </span>
    );
}
