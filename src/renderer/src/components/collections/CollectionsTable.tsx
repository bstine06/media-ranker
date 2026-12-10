import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CollectionFacts, CollectionField, View } from "@renderer/shared/types/types";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useCollectionFacts, useCollections } from "@renderer/contexts/CollectionsContext";
import { useHistoryVersion } from "@renderer/hooks/useHistoryVersion";
import { FACTS, factById } from "@renderer/lib/collectionFacts";
import { useFactAction } from "@renderer/hooks/useFactAction";
import { sortValue } from "@renderer/lib/collectionSort";
import ThumbnailImage from "@renderer/shared/components/ThumbnailImage";
import { FolderIcon } from "../icons/FolderIcon";
import { SingleValue, ValueListCell } from "./FieldValues";
import { FieldMenu, NewFieldForm, TYPE_WORDS } from "./FieldForms";
import { RichText } from "../InlineRefs";

// Manage → Collections: one row per collection, one column per field (in
// the fields' one order: drag a header to change it everywhere), plus the
// facts worked out from each collection's files, as columns to add. Click
// a cell to edit it (Enter commits; one undo step each); click a header to
// sort (empty values always last). Hiding a column only hides it here;
// drag a header's right edge to resize it, double-click the edge for its
// first width (widths and the sort are kept on this computer).

const NAME_W = 224;
const widthOf = (f: CollectionField) => (f.multi ? 150 : f.type === "date" ? 120 : f.type === "link" ? 176 : 208);
const FACT_W = 104;
const MIN_NAME_W = 140;
const MIN_W = 60;

/** Remembered on this computer (not library data). */
function useStored<T>(key: string, start: T): [T, (v: T) => void] {
    const [v, setV] = useState<T>(() => {
        try {
            const raw = localStorage.getItem(key);
            return raw ? (JSON.parse(raw) as T) : start;
        } catch {
            return start;
        }
    });
    return [
        v,
        (next: T) => {
            setV(next);
            localStorage.setItem(key, JSON.stringify(next));
        },
    ];
}

type SortKey = { key: string; dir: 1 | -1 } | null;
type Popover = { kind: "field"; field: CollectionField; rect: DOMRect } | { kind: "new"; rect: DOMRect } | { kind: "columns"; rect: DOMRect };

export default function CollectionsTable({ active, setView }: { active: boolean; setView: (v: View) => void }): JSX.Element {
    const { folders } = useFolders();
    const { fields, sites, valuesOf, setValues, openSites } = useCollections();
    const facts = useCollectionFacts(active);
    const factAction = useFactAction(setView);
    const [hidden, setHidden] = useStored<number[]>("collections.hiddenFields", []);
    const [factCols, setFactCols] = useStored<string[]>("collections.factColumns", ["files", "size"]);
    const [sort, setSort] = useStored<SortKey>("collections.sort", null);
    const [pop, setPop] = useState<Popover | null>(null);
    const [drag, setDrag] = useState<{ id: number; over: number | null } | null>(null);
    const [widths, setWidths] = useStored<Record<string, number>>("collections.widths", {});
    const [resizing, setResizing] = useState<{ key: string; w: number } | null>(null);
    const resizingRef = useRef(false);
    const colW = (key: string, start: number) => (resizing?.key === key ? resizing.w : (widths[key] ?? start));
    const startResize = (e: React.MouseEvent, key: string, start: number, min: number) => {
        e.preventDefault();
        e.stopPropagation();
        resizingRef.current = true;
        const x0 = e.clientX;
        const w0 = colW(key, start);
        let w = w0;
        const onMove = (ev: MouseEvent) => {
            w = Math.max(min, Math.round(w0 + ev.clientX - x0));
            setResizing({ key, w });
        };
        const onUp = () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            document.body.style.cursor = "";
            resizingRef.current = false;
            setResizing(null);
            if (w !== w0) setWidths({ ...widths, [key]: w });
        };
        document.body.style.cursor = "col-resize";
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
    };
    const handle = (key: string, start: number, min = MIN_W) => (
        <span
            onMouseDown={(e) => startResize(e, key, start, min)}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
                e.stopPropagation();
                if (key in widths) {
                    const { [key]: _, ...rest } = widths;
                    setWidths(rest);
                }
            }}
            title="Drag to resize, double-click for the first width"
            className={`absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-neutral-600 ${
                resizing?.key === key ? "bg-neutral-500" : ""
            }`}
        />
    );
    const nameW = colW("name", NAME_W);
    const fieldW = (f: CollectionField) => colW(`field:${f.id}`, widthOf(f));
    const factW = (id: string) => colW(`fact:${id}`, FACT_W);

    const shownFields = fields.filter((f) => !hidden.includes(f.id));
    const shownFacts = factCols.map(factById).filter((f): f is NonNullable<typeof f> => !!f);
    const factsOf = useMemo(() => new Map((facts ?? []).map((f) => [f.path, f])), [facts]);

    const rows = useMemo(() => {
        const list = [...folders].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
        if (!sort) return list;
        const key = (path: string): string | number | null => {
            if (sort.key.startsWith("field:")) {
                const field = fields.find((f) => `field:${f.id}` === sort.key);
                return field ? sortValue(field, valuesOf(path, field.id), sites) : null;
            }
            if (sort.key.startsWith("fact:")) {
                const f = factsOf.get(path);
                return f ? (factById(sort.key.slice(5))?.value(f) ?? null) : null;
            }
            return path.toLowerCase();
        };
        const keyed = list.map((n) => ({ n, k: key(n.relativePath) }));
        keyed.sort((a, b) => {
            // Empty always last, whichever way.
            if (a.k == null || a.k === "") return b.k == null || b.k === "" ? 0 : 1;
            if (b.k == null || b.k === "") return -1;
            const c =
                typeof a.k === "number" && typeof b.k === "number"
                    ? a.k - b.k
                    : String(a.k).localeCompare(String(b.k), undefined, { numeric: true, sensitivity: "base" });
            return c * sort.dir;
        });
        return keyed.map((x) => x.n);
    }, [folders, sort, fields, sites, valuesOf, factsOf]);
    const unsorted = factsOf.get(null);

    const clickSort = (key: string) =>
        setSort(sort?.key !== key ? { key, dir: 1 } : sort.dir === 1 ? { key, dir: -1 } : null);
    const arrow = (key: string) => (sort?.key === key ? (sort.dir === 1 ? " ↑" : " ↓") : "");

    // Popovers close on a click outside (not in a dialog they opened).
    const popRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!pop) return;
        const onDown = (e: MouseEvent) => {
            const t = e.target as HTMLElement;
            if (popRef.current?.contains(t) || t.closest?.("[data-modal]")) return;
            setPop(null);
        };
        window.addEventListener("mousedown", onDown);
        return () => window.removeEventListener("mousedown", onDown);
    }, [pop]);

    const dropOn = async (targetId: number) => {
        if (!drag || drag.id === targetId) return setDrag(null);
        const ids = fields.map((f) => f.id).filter((id) => id !== drag.id);
        ids.splice(ids.indexOf(targetId), 0, drag.id);
        setDrag(null);
        await window.api.reorderCollectionFields(ids);
    };

    const totalW = nameW + shownFields.reduce((a, f) => a + fieldW(f), 0) + shownFacts.reduce((a, f) => a + factW(f.id), 0) + 48;

    return (
        <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 items-center gap-2 border-b border-neutral-800 px-4 py-2">
                <span className="text-xs text-neutral-500">
                    {folders.length} collection{folders.length === 1 ? "" : "s"} · {fields.length} field{fields.length === 1 ? "" : "s"}
                </span>
                <div className="ml-auto flex items-center gap-1">
                    <button
                        onClick={(e) => setPop({ kind: "columns", rect: e.currentTarget.getBoundingClientRect() })}
                        className="rounded-md px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
                    >
                        Columns
                    </button>
                    <button
                        onClick={() => openSites()}
                        title="How links show in every link field"
                        className="rounded-md px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
                    >
                        Sites
                    </button>
                </div>
            </div>
            <div className="flex-1 overflow-auto">
                <table className="border-separate border-spacing-0 text-xs" style={{ width: totalW, tableLayout: "fixed" }}>
                    <colgroup>
                        <col style={{ width: nameW }} />
                        {shownFields.map((f) => (
                            <col key={f.id} style={{ width: fieldW(f) }} />
                        ))}
                        {shownFacts.map((f) => (
                            <col key={f.id} style={{ width: factW(f.id) }} />
                        ))}
                        <col style={{ width: 48 }} />
                    </colgroup>
                    <thead>
                        <tr>
                            <th
                                onClick={() => clickSort("name")}
                                className="sticky left-0 top-0 z-30 cursor-pointer select-none border-b border-r border-neutral-800 bg-neutral-900 px-3 py-2 text-left font-medium text-neutral-400 hover:text-neutral-200"
                            >
                                Collection{arrow("name")}
                                {handle("name", NAME_W, MIN_NAME_W)}
                            </th>
                            {shownFields.map((f) => (
                                <th
                                    key={f.id}
                                    draggable
                                    onDragStart={(e) => {
                                        if (resizingRef.current) return e.preventDefault();
                                        e.dataTransfer.effectAllowed = "move";
                                        setDrag({ id: f.id, over: null });
                                    }}
                                    onDragOver={(e) => {
                                        if (!drag) return;
                                        e.preventDefault();
                                        if (drag.over !== f.id) setDrag({ ...drag, over: f.id });
                                    }}
                                    onDrop={(e) => {
                                        e.preventDefault();
                                        void dropOn(f.id);
                                    }}
                                    onDragEnd={() => setDrag(null)}
                                    className={`group sticky top-0 z-10 select-none border-b border-neutral-800 bg-neutral-900 px-2 py-2 text-left font-medium text-neutral-400 ${
                                        drag?.over === f.id && drag.id !== f.id ? "shadow-[inset_2px_0_0_0_#a3a3a3]" : ""
                                    } ${drag?.id === f.id ? "opacity-40" : ""}`}
                                >
                                    <div className="flex items-center gap-1">
                                        <button
                                            onClick={() => clickSort(`field:${f.id}`)}
                                            title={`${TYPE_WORDS[f.type]}${f.multi ? ", several values" : ""} · click to sort, drag to reorder`}
                                            className="min-w-0 flex-1 truncate text-left hover:text-neutral-200"
                                        >
                                            {f.name}
                                            {arrow(`field:${f.id}`)}
                                        </button>
                                        <button
                                            onClick={(e) => setPop({ kind: "field", field: f, rect: e.currentTarget.getBoundingClientRect() })}
                                            title="Rename, type, hide, delete"
                                            className="shrink-0 rounded px-1 text-neutral-600 opacity-0 hover:bg-neutral-800 hover:text-neutral-200 group-hover:opacity-100"
                                        >
                                            ⋯
                                        </button>
                                    </div>
                                    {handle(`field:${f.id}`, widthOf(f))}
                                </th>
                            ))}
                            {shownFacts.map((f) => (
                                <th
                                    key={f.id}
                                    onClick={() => clickSort(`fact:${f.id}`)}
                                    title={f.title}
                                    className="sticky top-0 z-10 cursor-pointer select-none truncate border-b border-neutral-800 bg-neutral-900 px-2 py-2 text-right font-medium italic text-neutral-500 hover:text-neutral-300"
                                >
                                    {f.label}
                                    {arrow(`fact:${f.id}`)}
                                    {handle(`fact:${f.id}`, FACT_W)}
                                </th>
                            ))}
                            <th className="sticky top-0 z-10 border-b border-neutral-800 bg-neutral-900 px-2 py-1.5 text-left">
                                <button
                                    onClick={(e) => setPop({ kind: "new", rect: e.currentTarget.getBoundingClientRect() })}
                                    title="New field"
                                    className="rounded px-1.5 text-sm leading-none text-neutral-500 hover:bg-neutral-800 hover:text-neutral-100"
                                >
                                    +
                                </button>
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((n) => (
                            <tr key={n.relativePath} className="group/row">
                                <td className="sticky left-0 z-20 border-b border-r border-neutral-800/70 bg-neutral-900 px-2 py-1 group-hover/row:bg-[#1d1d1d]">
                                    <NameCell path={n.relativePath} name={n.name} />
                                </td>
                                {shownFields.map((f) => {
                                    const values = valuesOf(n.relativePath, f.id);
                                    const commit = (v: string[]) => setValues(n.relativePath, f.id, v);
                                    return (
                                        <td key={f.id} className="max-w-0 border-b border-neutral-800/70 px-1.5 py-1 text-neutral-200 group-hover/row:bg-neutral-900/60">
                                            {f.multi ? (
                                                <ValueListCell field={f} values={values} onCommit={commit} />
                                            ) : (
                                                <SingleValue field={f} values={values} onCommit={commit} />
                                            )}
                                        </td>
                                    );
                                })}
                                {shownFacts.map((f) => (
                                    <FactCell key={f.id} fact={f} facts={factsOf.get(n.relativePath)} onAction={(a) => factAction(a, n.relativePath)} />
                                ))}
                                <td className="border-b border-neutral-800/70" />
                            </tr>
                        ))}
                        {unsorted && unsorted.files > 0 && (
                            <tr>
                                <td className="sticky left-0 z-20 border-b border-r border-neutral-800/70 bg-neutral-900 px-3 py-1.5 italic text-neutral-400">
                                    Unsorted
                                </td>
                                {shownFields.map((f) => (
                                    <td key={f.id} className="border-b border-neutral-800/70 px-2 text-neutral-700" title="Unsorted isn't a folder: no fields">
                                        ·
                                    </td>
                                ))}
                                {shownFacts.map((f) => (
                                    <FactCell key={f.id} fact={f} facts={unsorted} onAction={(a) => factAction(a, null)} />
                                ))}
                                <td className="border-b border-neutral-800/70" />
                            </tr>
                        )}
                    </tbody>
                </table>
                {folders.length === 0 && <p className="px-4 py-6 text-xs text-neutral-500">No collections yet.</p>}
            </div>

            {pop &&
                createPortal(
                    <div
                        ref={popRef}
                        style={{
                            left: Math.max(8, Math.min(pop.rect.left, window.innerWidth - 290)),
                            top: Math.min(pop.rect.bottom + 4, window.innerHeight - 320),
                        }}
                        className="fixed z-40 max-h-[70vh] overflow-y-auto rounded-md border border-neutral-700 bg-neutral-900 p-3 shadow-xl"
                    >
                        {pop.kind === "field" ? (
                            <FieldMenu
                                key={pop.field.id}
                                field={fields.find((f) => f.id === pop.field.id) ?? pop.field}
                                onHide={() => {
                                    setHidden([...hidden, pop.field.id]);
                                    setPop(null);
                                }}
                                onClose={() => setPop(null)}
                            />
                        ) : pop.kind === "new" ? (
                            <NewFieldForm onDone={() => setPop(null)} />
                        ) : (
                            <div className="flex w-56 flex-col gap-1 text-xs">
                                <p className="text-[11px] text-neutral-500">Fields</p>
                                {fields.length === 0 && <p className="text-neutral-600">None yet (+ in the header)</p>}
                                {fields.map((f) => (
                                    <label key={f.id} className="flex cursor-pointer items-center gap-2 text-neutral-300">
                                        <input
                                            type="checkbox"
                                            className="accent-neutral-300"
                                            checked={!hidden.includes(f.id)}
                                            onChange={(e) =>
                                                setHidden(e.target.checked ? hidden.filter((h) => h !== f.id) : [...hidden, f.id])
                                            }
                                        />
                                        <span className="truncate">{f.name}</span>
                                    </label>
                                ))}
                                <p className="mt-2 text-[11px] text-neutral-500">Facts (from the files; read-only)</p>
                                {FACTS.map((f) => (
                                    <label key={f.id} title={f.title} className="flex cursor-pointer items-center gap-2 italic text-neutral-400">
                                        <input
                                            type="checkbox"
                                            className="accent-neutral-300"
                                            checked={factCols.includes(f.id)}
                                            onChange={(e) =>
                                                setFactCols(
                                                    e.target.checked
                                                        ? FACTS.map((x) => x.id).filter((id) => id === f.id || factCols.includes(id))
                                                        : factCols.filter((id) => id !== f.id),
                                                )
                                            }
                                        />
                                        {f.label}
                                    </label>
                                ))}
                            </div>
                        )}
                    </div>,
                    document.body,
                )}
        </div>
    );
}

function FactCell({
    fact,
    facts,
    onAction,
}: {
    fact: (typeof FACTS)[number];
    facts: CollectionFacts | undefined;
    onAction: (a: NonNullable<(typeof FACTS)[number]["action"]>) => void;
}) {
    const text = facts ? fact.text(facts) : "";
    const clickable = !!facts && !!fact.action && (fact.value(facts) ?? 0) > 0;
    return (
        <td className="truncate border-b border-neutral-800/70 px-2 py-1 text-right tabular-nums italic text-neutral-400">
            {clickable ? (
                <button onClick={() => onAction(fact.action!)} title={fact.title} className="underline decoration-neutral-700 underline-offset-2 hover:text-neutral-100">
                    {text}
                </button>
            ) : (
                text
            )}
        </td>
    );
}

/** A collection's picture (the folder icon when it has none). */
export function CollectionPicture({ path, className = "h-5 w-5" }: { path: string; className?: string }): JSX.Element {
    const [hash, setHash] = useState<string | null>(null);
    const historyVersion = useHistoryVersion();
    const { folderMetaVersion } = useFolders();
    useEffect(() => {
        let stale = false;
        void window.api
            .getFolder(path)
            .then((f) => !stale && setHash(f?.profile_image_hash ?? null))
            .catch(() => {});
        return () => {
            stale = true;
        };
    }, [path, historyVersion, folderMetaVersion]);
    return hash ? (
        <ThumbnailImage contentHash={hash} className={`${className} shrink-0 rounded-full`} />
    ) : (
        <span className={`${className} flex shrink-0 items-center justify-center rounded-full bg-neutral-700`}>
            <FolderIcon className="h-3/5 w-3/5 text-neutral-400" />
        </span>
    );
}

/** The collection column: picture and name; click the name to rename it. */
function NameCell({ path, name }: { path: string; name: string }) {
    const [editing, setEditing] = useState(false);
    return (
        <div className="flex min-w-0 items-center gap-2">
            <CollectionPicture path={path} />
            {editing ? (
                <RenameBox path={path} name={name} onDone={() => setEditing(false)} />
            ) : (
                <button onClick={() => setEditing(true)} title="Click to rename" className="min-w-0 truncate text-left text-neutral-100 hover:underline">
                    {name}
                </button>
            )}
        </div>
    );
}

/** Renaming a collection (the folder): Enter, Esc, or leave the box. */
export function RenameBox({ path, name, onDone, className = "" }: { path: string; name: string; onDone: () => void; className?: string }) {
    const [text, setText] = useState(name);
    const [error, setError] = useState<string | null>(null);
    const done = useRef(false);
    const commit = async (fromBlur: boolean) => {
        if (done.current) return;
        if (!text.trim() || text.trim() === name) {
            done.current = true;
            return onDone();
        }
        const r = await window.api.renameFolder(path, text);
        if (r.ok || fromBlur) {
            done.current = true;
            onDone();
        } else setError(r.error);
    };
    return (
        <span className={`flex min-w-0 flex-1 flex-col ${className}`}>
            <input
                autoFocus
                value={text}
                onChange={(e) => {
                    setText(e.target.value);
                    setError(null);
                }}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") void commit(false);
                    if (e.key === "Escape") {
                        done.current = true;
                        onDone();
                    }
                }}
                onBlur={() => void commit(true)}
                className={`w-full min-w-0 rounded bg-neutral-800 px-1.5 py-0.5 text-neutral-100 outline-none ring-1 ${error ? "ring-red-500/70" : "ring-neutral-600"}`}
            />
            {error && (
                <span className="mt-0.5 text-[10px] text-red-300">
                    <RichText text={error} />
                </span>
            )}
        </span>
    );
}
