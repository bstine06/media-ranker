import { useMemo, useRef, useState } from "react";
import type { CollectionFacts, CollectionField, View } from "@renderer/shared/types/types";
import { useCollectionFacts, useCollections } from "@renderer/contexts/CollectionsContext";
import { useSubfolders } from "@renderer/contexts/SubfolderContext";
import { searchTags } from "@renderer/lib/tagSearch";
import { factById } from "@renderer/lib/collectionFacts";
import { useFactAction } from "@renderer/hooks/useFactAction";
import { SingleValue, ValueList } from "@renderer/components/collections/FieldValues";
import { NewFieldForm, TYPE_WORDS } from "@renderer/components/collections/FieldForms";
import { CollectionPicture, RenameBox } from "@renderer/components/collections/CollectionsTable";

// Browse's panel for the collection looked at: its picture and name (click
// the name to rename; the picture comes from a file's menu, "Use as
// collection picture"), its fields (click a value to edit it, Enter
// commits, one undo step each), facts worked out from its files, then its
// folder tags and noes (`rules`). Unsorted isn't a folder: facts only.

export default function CollectionPanel({
    path,
    active,
    setView,
    onDelete,
    rules,
}: {
    /** The collection (null: Unsorted). */
    path: string | null;
    active: boolean;
    setView: (v: View) => void;
    /** Delete this folder (asks first). */
    onDelete: () => void;
    /** The folder tags and noes section. */
    rules: React.ReactNode;
}): JSX.Element {
    const { fields, valuesOf, setValues } = useCollections();
    const { reports, openFor } = useSubfolders();
    const subfolders = path ? reports.get(path) : undefined;
    const [renaming, setRenaming] = useState(false);
    // Fields added here, not set yet: an empty slot, open to type in.
    const [added, setAdded] = useState<{ path: string | null; ids: number[] }>({ path, ids: [] });
    const addedIds = added.path === path ? added.ids : [];
    const facts = useCollectionFacts(active)?.find((f) => f.path === path) ?? null;

    const shown = path
        ? fields.filter((f) => f.everywhere || valuesOf(path, f.id).length > 0 || addedIds.includes(f.id))
        : [];
    const notShown = path ? fields.filter((f) => !shown.includes(f)) : [];

    return (
        <div className="flex flex-col">
            {/* Picture and name */}
            <div className="flex items-center gap-3 px-4 pb-3 pt-4">
                {path ? (
                    <span title="To change it: right-click a file → Use as collection picture">
                        <CollectionPicture path={path} className="h-14 w-14" />
                    </span>
                ) : null}
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                    {path && renaming ? (
                        <RenameBox path={path} name={path} onDone={() => setRenaming(false)} className="text-sm font-semibold" />
                    ) : (
                        <button
                            disabled={!path}
                            onClick={() => setRenaming(true)}
                            title={path ? "Click to rename" : undefined}
                            className="truncate text-left text-sm font-semibold text-neutral-100 enabled:hover:underline disabled:cursor-default disabled:italic"
                        >
                            {path ?? "Unsorted"}
                        </button>
                    )}
                    {path && (
                        <div className="flex items-center gap-1">
                            {subfolders && (
                                <button
                                    onClick={() => openFor(path)}
                                    title={`${subfolders.files} file${subfolders.files === 1 ? "" : "s"} in subfolders`}
                                    className="rounded px-1.5 py-0.5 text-[11px] text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
                                >
                                    Flatten…
                                </button>
                            )}
                            <button
                                onClick={onDelete}
                                className="rounded px-1.5 py-0.5 text-[11px] text-neutral-600 hover:bg-red-950/40 hover:text-red-300"
                            >
                                Delete folder
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* Fields */}
            {path && (
                <div className="flex flex-col gap-1 px-4 pb-3">
                    {shown.map((f) => (
                        <div key={f.id} className="flex items-start gap-2 text-xs">
                            <span className="w-24 shrink-0 truncate pt-0.5 text-right text-neutral-500" title={`${f.name} (${TYPE_WORDS[f.type].toLowerCase()}${f.multi ? ", several values" : ""})`}>
                                {f.name}
                            </span>
                            <div className="min-w-0 flex-1 text-neutral-200">
                                {f.multi ? (
                                    <ValueList
                                        key={`${path}:${f.id}:${addedIds.includes(f.id)}`}
                                        autoAdd={addedIds.includes(f.id) && valuesOf(path, f.id).length === 0}
                                        field={f}
                                        values={valuesOf(path, f.id)}
                                        onCommit={(v) => setValues(path, f.id, v)}
                                        makeSite
                                    />
                                ) : (
                                    <SingleValue
                                        key={`${path}:${f.id}:${addedIds.includes(f.id)}`}
                                        field={f}
                                        values={valuesOf(path, f.id)}
                                        onCommit={(v) => setValues(path, f.id, v)}
                                        placeholder="empty"
                                        autoEdit={addedIds.includes(f.id) && valuesOf(path, f.id).length === 0}
                                        makeSite
                                    />
                                )}
                            </div>
                        </div>
                    ))}
                    <AddField
                        candidates={notShown}
                        onPick={(f) => setAdded({ path, ids: [...addedIds, f.id] })}
                    />
                </div>
            )}

            {/* Facts */}
            <Facts facts={facts} path={path} setView={setView} />

            {/* Folder tags and noes */}
            {path && <div className="border-t border-neutral-800">{rules}</div>}
        </div>
    );
}

/** "+ field": the forgiving search over the library's fields (the ones not
 *  shown here), existing ones first; the last suggestion makes a new one. */
function AddField({ candidates, onPick }: { candidates: CollectionField[]; onPick: (f: CollectionField) => void }) {
    const { fields } = useCollections();
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState("");
    const [at, setAt] = useState(0);
    const [creating, setCreating] = useState<string | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const name = q.trim().replace(/\s+/g, " ");
    const hits = useMemo(() => (name ? searchTags(name, candidates, 8) : candidates.slice(0, 8)), [name, candidates]);
    // A name taken (any case) is never offered as new: no "Source" and
    // "source".
    const taken = fields.some((f) => f.name.toLowerCase() === name.toLowerCase());
    const offerCreate = !!name && !taken;
    const options = [...hits.map((f) => ({ field: f })), ...(offerCreate ? [{ create: name }] : [])];
    const close = () => {
        setOpen(false);
        setQ("");
        setAt(0);
    };
    const choose = (i: number) => {
        const o = options[i];
        if (!o) return;
        if ("field" in o) {
            onPick(o.field);
            close();
        } else setCreating(o.create);
    };

    if (creating !== null) {
        return (
            <div className="mt-1 rounded-md border border-neutral-700 bg-neutral-900 p-2">
                <NewFieldForm
                    name={creating}
                    onDone={(f) => {
                        setCreating(null);
                        close();
                        if (f) onPick(f);
                    }}
                />
            </div>
        );
    }
    if (!open) {
        return (
            <button
                onClick={() => {
                    setOpen(true);
                    setTimeout(() => inputRef.current?.focus());
                }}
                className="ml-[6.5rem] self-start rounded px-1 text-[11px] text-neutral-600 hover:text-neutral-300"
            >
                + field
            </button>
        );
    }
    return (
        <div className="relative ml-[6.5rem]">
            <input
                ref={inputRef}
                value={q}
                placeholder="Field name…"
                onChange={(e) => {
                    setQ(e.target.value);
                    setAt(0);
                }}
                onBlur={() => setTimeout(close, 120)}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
                        e.preventDefault();
                        setAt((i) => Math.min(options.length - 1, i + 1));
                    } else if (e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey)) {
                        e.preventDefault();
                        setAt((i) => Math.max(0, i - 1));
                    } else if (e.key === "Enter") {
                        e.preventDefault();
                        choose(at);
                    } else if (e.key === "Escape") close();
                }}
                className="w-full rounded bg-neutral-800 px-1.5 py-0.5 text-xs text-neutral-100 placeholder-neutral-600 outline-none ring-1 ring-neutral-600"
            />
            {options.length > 0 && (
                <div
                    className="absolute left-0 right-0 top-full z-30 mt-1 rounded-md border border-neutral-700 bg-neutral-900 py-1 text-xs shadow-xl"
                    onMouseDown={(e) => e.preventDefault()}
                >
                    {options.map((o, i) => (
                        <div
                            key={"field" in o ? o.field.id : "create"}
                            onMouseEnter={() => setAt(i)}
                            onClick={() => choose(i)}
                            className={`flex cursor-pointer items-center gap-2 px-2.5 py-1 ${i === at ? "bg-neutral-800" : ""}`}
                        >
                            {"field" in o ? (
                                <>
                                    <span className="truncate text-neutral-200">{o.field.name}</span>
                                    <span className="ml-auto shrink-0 text-[10px] text-neutral-500">{TYPE_WORDS[o.field.type]}</span>
                                </>
                            ) : (
                                <span className="truncate text-neutral-400">
                                    Create field "<span className="text-neutral-100">{o.create}</span>"
                                </span>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

/** The facts, read-only; some lead somewhere. */
function Facts({ facts, path, setView }: { facts: CollectionFacts | null; path: string | null; setView: (v: View) => void }) {
    const act = useFactAction(setView);
    if (!facts) return <div className="px-4 pb-3 text-[11px] italic text-neutral-600">Working out facts…</div>;
    const link = (id: string, words: string) => {
        const def = factById(id)!;
        const n = def.value(facts) ?? 0;
        return n > 0 && def.action ? (
            <button
                onClick={() => act(def.action!, path)}
                title={def.title}
                className="underline decoration-neutral-700 underline-offset-2 hover:text-neutral-100"
            >
                {words}
            </button>
        ) : (
            <span title={def.title}>{words}</span>
        );
    };
    const kinds = [
        facts.photos && `${facts.photos.toLocaleString()} photo${facts.photos === 1 ? "" : "s"}`,
        facts.videos && `${facts.videos.toLocaleString()} video${facts.videos === 1 ? "" : "s"}`,
        facts.gifs && `${facts.gifs.toLocaleString()} GIF${facts.gifs === 1 ? "" : "s"}`,
    ].filter(Boolean);
    const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
        <div className="flex items-baseline gap-2">
            <span className="w-24 shrink-0 text-right text-neutral-600">{label}</span>
            <span className="min-w-0 flex-1">{children}</span>
        </div>
    );
    return (
        <div className="flex flex-col gap-1 border-t border-neutral-800/70 px-4 py-3 text-xs italic text-neutral-400">
            <Row label="Files">
                {facts.files.toLocaleString()}
                {kinds.length > 0 && <span className="text-neutral-500"> · {kinds.join(" · ")}</span>}
            </Row>
            <Row label="Size">{factById("size")!.text(facts)}</Row>
            {facts.averageRank != null && (
                <Row label="Average rank">
                    <span title={factById("rank")!.title}>{factById("rank")!.text(facts)}</span>
                    {facts.place != null && (
                        <span className="text-neutral-500" title={factById("place")!.title}>
                            {" "}
                            · {factById("place")!.text(facts)} collections
                        </span>
                    )}
                </Row>
            )}
            {facts.files > 0 && (
                <Row label="Compare">
                    {link("unseen", `${facts.unseen.toLocaleString()} unseen`)}
                    <span className="text-neutral-500">
                        {" "}
                        · {facts.rough.toLocaleString()} rough · {facts.settled.toLocaleString()} settled
                    </span>
                </Row>
            )}
            {facts.stamped > 0 && <Row label="Stamped">{link("stamped", `${facts.stamped.toLocaleString()} waiting for Compare`)}</Row>}
            {facts.answered != null && <Row label="Answered">{link("answered", factById("answered")!.text(facts))}</Row>}
        </div>
    );
}
