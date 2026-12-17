import { useTags } from "@renderer/contexts/TagsContext";
import {
    DbFile,
    DbTag,
    DbTagWithCategory,
    FileNo,
} from "@renderer/shared/types/types";
import { useCallback, useEffect, useMemo, useState } from "react";
import CategoryGroup from "./CategoryGroup";
import { plainText, RichText } from "./InlineRefs";
import { TagPill } from "./TagPill";
import { EditsMenu, type EditSession } from "./EditMode";
import { useExports } from "@renderer/contexts/ExportsContext";
import { formatLabel, hasEdits, ownExt } from "@renderer/lib/edits";
import ConfirmDialog from "./ConfirmDialog";
import { useFileTags } from "@renderer/hooks/useFileTags";
import { groupTagsByCategory } from "@renderer/lib/tagGroups";
import { useTagPointer } from "@renderer/contexts/TagPointerContext";
import { FileTagBox } from "./FileTagBox";

// The "Not" section stays open or closed across files (this session).
let notOpenRemembered = false;

/** Where a no on a file comes from, one line each, names marked for
 *  RichText ("tag", «folder»); plainText() of it for hover titles. */
function noSource(n: FileNo): string {
    const lines: string[] = [];
    if (n.hard) lines.push("Marked as no");
    if (n.pass) lines.push("No from a pass");
    if (n.folder) {
        lines.push(
            n.via
                ? `Not allowed in «${n.folder}»: "${n.name}" means "${n.via}"`
                : `Not allowed in «${n.folder}»`,
        );
    }
    if (n.impliedBy) {
        lines.push(`From its no for "${n.impliedBy}": "${n.name}" means "${n.impliedBy}"`);
    }
    return lines.join("\n");
}

export function TagPanel({
    file,
    session,
}: {
    file: DbFile;
    /** Edit mode: while it's on, the edits menu replaces the tags below
     *  the edits bar. */
    session: EditSession;
}): JSX.Element {
    const { tags, setTags } = useFileTags(file.id);
    const { hidden: pointerHidden, passMode } = useTagPointer();
    const { tagMap } = useTags();
    // Firm noes (own and from the folder); reread whenever the tags change,
    // since adding a tag settles a no and taking one off makes one.
    const [noes, setNoes] = useState<FileNo[]>([]);
    const [notOpen, setNotOpenState] = useState(notOpenRemembered);
    const setNotOpen = (open: boolean) => {
        notOpenRemembered = open;
        setNotOpenState(open);
    };
    const [note, setNote] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        window.api
            .getFileNoes(file.id)
            .then((n) => {
                if (live) setNoes(n);
            })
            .catch(() => {});
        return () => {
            live = false;
        };
    }, [file.id, tags]);
    useEffect(() => setNote(null), [file.id]);
    useEffect(() => {
        if (!note) return;
        const t = setTimeout(() => setNote(null), 4000);
        return () => clearTimeout(t);
    }, [note]);
    const clearNo = useCallback(
        async (n: FileNo) => {
            await window.api.clearFileNo(file.id, n.id);
            setNoes(await window.api.getFileNoes(file.id));
        },
        [file.id],
    );
    const [suggestionMode, setSuggestionMode] = useState<"folder" | "global">(
        "folder",
    );

    const [popularTags, setPopularTags] = useState<{
        folder: DbTagWithCategory[];
        global: DbTagWithCategory[];
    }>({ folder: [], global: [] });

    const { refreshTags, getTagsWithCategory } = useTags();

    const tagsWithCategory = useMemo(
        () => getTagsWithCategory(tags),
        [tags, getTagsWithCategory],
    );

    useEffect(() => {
        Promise.all([
            file.folder_id
                ? window.api.getMostUsedTags(file.folder_id)
                : Promise.resolve([]),
            window.api.getMostUsedTags(), // ← Use this for sort order
            window.api.getAllTags(), // ← Use this for complete list
        ]).then(([folderTags, sortedGlobalTags, allGlobalTags]) => {
            // Create a map of tag ID -> popularity rank
            const popularityRank = new Map(
                sortedGlobalTags.map((t, i) => [t.id, i]),
            );

            // Sort all tags by popularity (tags not in getMostUsedTags go to end)
            const allGlobal = allGlobalTags.sort((a, b) => {
                const rankA = popularityRank.get(a.id) ?? Infinity;
                const rankB = popularityRank.get(b.id) ?? Infinity;
                return rankA - rankB;
            });

            setPopularTags({
                folder: getTagsWithCategory(folderTags),
                global: getTagsWithCategory(allGlobal),
            });
        });
    }, [file.folder_id, tags, getTagsWithCategory]);

    // add-tag upserts the tag without touching an existing tag's category,
    // so this both applies existing tags and creates new ones.
    const addTag = useCallback(
        async (name: string) => {
            const trimmed = name.trim().toLowerCase();
            if (!trimmed || tags.some((t) => t.name === trimmed)) return undefined;

            const updated = await window.api.addTag(file.id, trimmed);
            await refreshTags();
            setTags(updated);
            // Refused: the folder rules it out.
            if (!updated.some((t) => t.name === trimmed)) {
                const ruled = noes.find((n) => n.name === trimmed && n.folder);
                if (ruled) setNote(noSource({ ...ruled, hard: false, pass: false }));
            }
            return updated;
        },
        [file.id, tags, refreshTags, setTags, noes],
    );

    const removeTag = useCallback(
        async (tag: DbTag) => {
            const updated = await window.api.removeTag(file.id, tag.name);
            setTags(updated);
        },
        [file.id, setTags],
    );

    const visiblePopularTags =
        suggestionMode === "folder" ? popularTags.folder : popularTags.global;

    return (
        <div
            className="flex flex-col w-full h-full bg-neutral-900 border-neutral-800 overflow-y-auto"
            style={{ scrollbarGutter: "stable" }}
        >
            <EditsBar file={file} session={session} />
            {session.draft ? (
                <EditsMenu file={file} session={session} />
            ) : (
            <>
            {/* Applied tags */}
            <div className="px-3 py-3 space-y-2">
                {groupTagsByCategory(tagsWithCategory).map((g) => (
                    <CategoryGroup
                        key={g.label}
                        applied={true}
                        activeTags={tagsWithCategory}
                        group={g}
                        onRemoveTag={removeTag}
                        onAddTag={addTag}
                    />
                ))}
            </div>

            {/* The tag box, while the tag pointer is put away (H): one way
                to add tags at a time. Never in a pass (the pointer's on). */}
            {pointerHidden && !passMode && <FileTagBox applied={tags} noes={noes} onAdd={addTag} />}
            {note && (
                <p className="px-4 pb-1 text-[11px] text-red-300/90">
                    <RichText text={note} />
                </p>
            )}

            {/* Noes: less useful than the tags, so folded away by default. */}
            <div className="border-t border-neutral-800 mt-2">
                <button
                    onClick={() => setNotOpen(!notOpen)}
                    className="flex w-full items-center gap-2 px-4 py-2 text-left text-[11px] uppercase tracking-wider text-neutral-500 hover:text-neutral-300 transition-colors"
                >
                    <span className={`inline-block transition-transform ${notOpen ? "rotate-90" : ""}`}>›</span>
                    Not
                    <span className="normal-case tracking-normal text-neutral-600 tabular-nums">
                        ({noes.length})
                    </span>
                </button>
                {notOpen && (
                    // Grouped by category, in category order, like the tags above.
                    <div className="px-3 pb-3 space-y-2">
                        {noes.length === 0 && (
                            <p className="px-1 text-[11px] text-neutral-600">No firm noes yet.</p>
                        )}
                        {groupTagsByCategory(
                            noes.map((n) => (tagMap.get(n.id) ?? n) as DbTagWithCategory),
                        ).map((g) => (
                            <CategoryGroup
                                key={g.label}
                                applied={true}
                                activeTags={[]}
                                group={g}
                                onRemoveTag={() => {}}
                                onAddTag={() => {}}
                                renderTag={(tag) => {
                                    const n = noes.find((x) => x.id === tag.id)!;
                                    const own = n.hard || n.pass;
                                    return (
                                        <TagPill
                                            tag={tag}
                                            applied
                                            no
                                            inherited={!own}
                                            title={plainText(noSource(n))}
                                            onRemove={own ? () => clearNo(n) : undefined}
                                        />
                                    );
                                }}
                            />
                        ))}
                    </div>
                )}
            </div>

            <div className="flex px-4 py-3 items-center border-neutral-800">
                <p className="text-[11px] flex grow text-neutral-400 font-medium">
                    Popular
                </p>
                <button
                    onClick={() => setSuggestionMode("folder")}
                    className={`text-xs p-1 rounded-sm flex-grow uppercase tracking-wide ${
                        suggestionMode === "folder"
                            ? "text-neutral-200 bg-neutral-600"
                            : "text-neutral-600"
                    }`}
                >
                    Folder
                </button>

                <button
                    onClick={() => setSuggestionMode("global")}
                    className={`text-xs p-1 rounded-sm flex-grow uppercase tracking-wide ${
                        suggestionMode === "global"
                            ? "text-neutral-200 bg-neutral-600"
                            : "text-neutral-600"
                    }`}
                >
                    Global
                </button>
            </div>

            {/* Suggestions */}
            {(popularTags.folder.length > 0 ||
                popularTags.global.length > 0) && (
                <div className="px-3 pb-4 space-y-4 border-t border-neutral-800 pt-3">
                    {visiblePopularTags.length > 0 && (
                        <div>
                            {groupTagsByCategory(visiblePopularTags).map((g) => (
                                <CategoryGroup
                                    key={g.label}
                                    applied={false}
                                    activeTags={tagsWithCategory}
                                    group={g}
                                    onRemoveTag={removeTag}
                                    onAddTag={addTag}
                                />
                            ))}
                        </div>
                    )}
                </div>
            )}
            </>
            )}
        </div>
    );
}


/**
 * Edits to the file: shown in the app at once, kept in the library; the file
 * on disk changes only when they're baked. Edit opens Edit mode (the edits
 * menu takes the panel's lower part); Export makes an edited copy in Exports
 * (the source stays as it is); Bake writes the edits into the file itself.
 * Bake stands out while there are edits not in the file.
 */
function EditsBar({ file, session }: { file: DbFile; session: EditSession }): JSX.Element {
    const editing = !!session.draft;
    const unbaked = hasEdits(file);
    const { jobs, startExport } = useExports();
    const job = jobs.find((j) => j.fileId === file.id && j.state !== "failed");
    const [baking, setBaking] = useState(false);
    // What the Bake press asks first (lossy or a bigger file: a warning), or
    // why it can't be done / why it failed.
    const [ask, setAsk] = useState<
        { kind: "warn"; lossy: boolean; larger: boolean } | { kind: "info"; title: string; text: string } | null
    >(null);
    useEffect(() => setAsk(null), [file.id]);

    const bake = async () => {
        setAsk(null);
        setBaking(true);
        try {
            await window.api.bakeFile(file.id);
        } catch (err) {
            setAsk({ kind: "info", title: "Couldn't bake", text: String((err as Error)?.message ?? err) });
        } finally {
            setBaking(false);
        }
    };
    const startBake = async () => {
        try {
            const plan = await window.api.bakePlan(file.id);
            if (!plan.ok) setAsk({ kind: "info", title: "Can't bake this file", text: plan.reason });
            else if (plan.lossy || plan.larger) setAsk({ kind: "warn", lossy: plan.lossy, larger: plan.larger });
            else void bake();
        } catch (err) {
            setAsk({ kind: "info", title: "Couldn't bake", text: String((err as Error)?.message ?? err) });
        }
    };
    const exportNow = async () => {
        const err = await startExport(file.id);
        if (err) setAsk({ kind: "info", title: "Can't export this file", text: err });
    };

    const pct = job?.progress != null ? Math.round(job.progress * 100) : null;
    const canExport = unbaked && !editing && !job;
    const own = formatLabel(ownExt(file));
    const out = file.format ? formatLabel(file.format) : own;
    const warnText = [
        ask?.kind === "warn" && ask.lossy
            ? file.media_type === "video"
                ? "Baking re-encodes the video, which lowers its quality slightly."
                : "Baking re-saves the file, which lowers its quality slightly."
            : null,
        ask?.kind === "warn" && ask.larger ? `The file will likely get bigger: ${out} is usually several times the size of ${own}.` : null,
        "⌘Z restores the original until the app quits; then the original goes to the Trash.",
    ]
        .filter(Boolean)
        .join(" ");

    return (
        <div className="px-3 py-2 border-b border-neutral-800 flex items-center gap-1.5">
            <button
                onClick={session.start}
                disabled={editing}
                title="Edit: crop, rotate, format"
                className={`px-2.5 py-1 text-xs rounded-full transition ${
                    editing ? "bg-neutral-200 text-neutral-900 cursor-default" : "bg-neutral-800 text-neutral-200 hover:bg-neutral-700"
                }`}
            >
                Edit
            </button>
            <button
                onClick={() => void exportNow()}
                disabled={!canExport}
                title={
                    job
                        ? job.state === "queued"
                            ? "Waiting to export"
                            : "Exporting"
                        : unbaked
                          ? "Export: an edited copy in Exports; this file stays as it is"
                          : "No edits to export"
                }
                className={`relative ml-auto overflow-hidden px-3 py-1 text-xs rounded-full transition ${
                    canExport
                        ? "bg-sky-500/25 text-sky-100 ring-1 ring-sky-400/60 hover:bg-sky-500/35"
                        : job
                          ? "bg-neutral-800 text-sky-100 ring-1 ring-sky-400/40 cursor-default"
                          : "bg-neutral-800 text-neutral-600 cursor-default"
                }`}
            >
                {job && (
                    <span
                        className={`absolute inset-y-0 left-0 bg-sky-500/40 ${pct == null ? "w-full animate-pulse" : "transition-[width] duration-150"}`}
                        style={pct != null ? { width: `${pct}%` } : undefined}
                    />
                )}
                <span className="relative">{job ? (job.state === "queued" ? "Queued" : pct != null ? `${pct}%` : "Exporting") : "Export"}</span>
            </button>
            <button
                disabled={!unbaked || baking || editing}
                onClick={() => void startBake()}
                title={unbaked ? "Bake: write the edits into the file itself" : "No edits to bake"}
                className={`px-2.5 py-1 text-xs rounded-full transition ${
                    unbaked && !baking && !editing
                        ? "text-amber-200 ring-1 ring-amber-400/50 hover:bg-amber-500/20"
                        : "text-neutral-600 cursor-default"
                }`}
            >
                {baking ? "Baking…" : "Bake"}
            </button>
            {ask?.kind === "warn" && (
                <ConfirmDialog
                    title="Bake edits"
                    message={warnText}
                    confirmText="Bake"
                    onConfirm={() => void bake()}
                    onCancel={() => setAsk(null)}
                />
            )}
            {ask?.kind === "info" && (
                <ConfirmDialog
                    title={ask.title}
                    message={ask.text}
                    confirmText="OK"
                    danger={false}
                    onConfirm={() => setAsk(null)}
                />
            )}
        </div>
    );
}
