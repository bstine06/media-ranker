import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CollectionField, CollectionResult, LinkSite } from "@renderer/shared/types/types";
import { linkLabel, normalizeLink, parseDate, siteFromLink } from "@renderer/lib/collectionValues";
import { useCollections } from "@renderer/contexts/CollectionsContext";
import { LinkValue } from "./LinkValue";

// A collection's values for one field, edited in place: click a value (a
// link's pencil, as a click on a link opens it), Enter commits, Esc puts it
// back. Each commit is one undo step. A field with several values edits
// as a list: add, change, drag to reorder, remove.

type Commit = (values: string[]) => Promise<CollectionResult<{ values: string[] }>>;

/** A typed value's problem before it's sent (main checks again). */
export function valueError(field: Pick<CollectionField, "type">, text: string): string | null {
    const s = text.trim();
    if (!s) return null;
    if (field.type === "date") {
        const d = parseDate(s);
        return "error" in d ? d.error : null;
    }
    if (field.type === "link" && !normalizeLink(s)) return "Not a link";
    return null;
}

/** One value as it shows. */
export function ValueText({
    field,
    value,
    sites,
    iconOnly,
}: {
    field: Pick<CollectionField, "type">;
    value: string;
    sites: LinkSite[];
    iconOnly?: boolean;
}): JSX.Element {
    if (field.type === "link") return <LinkValue url={value} sites={sites} iconOnly={iconOnly} />;
    return (
        <span className={`truncate ${field.type === "date" ? "tabular-nums" : ""}`} title={value}>
            {value}
        </span>
    );
}

/** A text box that commits on Enter (and on leaving it), Esc cancels. */
export function ValueInput({
    field,
    initial,
    placeholder,
    onCommit,
    onDone,
    keepOpen = false,
    className = "",
}: {
    field: Pick<CollectionField, "type">;
    initial: string;
    placeholder?: string;
    /** Resolves with an error to show, or null when it went in. */
    onCommit: (text: string) => Promise<string | null>;
    onDone: () => void;
    /** Stays open (emptied) after a commit: adding to a list. */
    keepOpen?: boolean;
    className?: string;
}): JSX.Element {
    const [text, setText] = useState(initial);
    const [error, setError] = useState<string | null>(null);
    const busy = useRef(false);
    const done = useRef(false);
    // Closed from outside (a popover shut by a click elsewhere) before the
    // box lost focus: what was typed still goes in, if it reads.
    const latest = useRef({ text, onCommit });
    latest.current = { text, onCommit };
    useEffect(
        () => () => {
            const { text: t, onCommit: commitNow } = latest.current;
            if (done.current || busy.current || t.trim() === initial.trim() || valueError(field, t)) return;
            void commitNow(t);
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
    );
    const commit = async (fromBlur: boolean) => {
        if (busy.current || done.current) return;
        if (text.trim() === initial.trim()) {
            if (!keepOpen || fromBlur) {
                done.current = true;
                onDone();
            }
            return;
        }
        const local = valueError(field, text);
        if (local) {
            // Leaving the box with something unreadable: put it back.
            if (fromBlur) {
                done.current = true;
                onDone();
            } else setError(local);
            return;
        }
        busy.current = true;
        const err = await onCommit(text);
        busy.current = false;
        if (err) {
            if (fromBlur) {
                done.current = true;
                onDone();
            } else setError(err);
            return;
        }
        if (keepOpen && !fromBlur) {
            setText("");
            setError(null);
        } else {
            done.current = true;
            onDone();
        }
    };
    return (
        <span className={`flex min-w-0 flex-col ${className}`}>
            <input
                autoFocus
                value={text}
                placeholder={placeholder ?? (field.type === "date" ? "e.g. Mar 2016" : field.type === "link" ? "Paste a link" : "")}
                onChange={(e) => {
                    setText(e.target.value);
                    setError(null);
                }}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") {
                        e.preventDefault();
                        void commit(false);
                    } else if (e.key === "Escape") {
                        e.preventDefault();
                        done.current = true;
                        onDone();
                    }
                }}
                onBlur={() => void commit(true)}
                className={`w-full min-w-0 rounded bg-neutral-800 px-1.5 py-0.5 text-xs text-neutral-100 outline-none ring-1 ${
                    error ? "ring-red-500/70" : "ring-neutral-600"
                } ${field.type === "date" ? "tabular-nums" : ""}`}
            />
            {error && <span className="mt-0.5 text-[10px] leading-tight text-red-300">{error}</span>}
        </span>
    );
}

const Pencil = ({ onClick }: { onClick: () => void }) => (
    <button
        type="button"
        title="Edit the link"
        onClick={(e) => {
            e.stopPropagation();
            onClick();
        }}
        className="shrink-0 rounded px-0.5 text-neutral-500 opacity-0 hover:text-neutral-200 group-hover/value:opacity-100"
    >
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} className="h-3 w-3">
            <path d="M12.5 4.5l3 3L7 16H4v-3z" strokeLinejoin="round" />
        </svg>
    </button>
);

/** "Make a site from this", for a link no site matches. */
function MakeSite({ url }: { url: string }) {
    const { sites, openSites } = useCollections();
    if (linkLabel(url, sites).site) return null;
    const guess = siteFromLink(url);
    if (!guess) return null;
    return (
        <button
            type="button"
            title="Make a site from this link, to show links like it your way"
            onClick={(e) => {
                e.stopPropagation();
                openSites({ ...guess, icon: null });
            }}
            className="shrink-0 whitespace-nowrap rounded px-1 text-[10px] text-neutral-500 opacity-0 hover:bg-neutral-800 hover:text-neutral-200 group-hover/value:opacity-100"
        >
            Make a site
        </button>
    );
}

/** A one-value field: the value, click to edit. */
export function SingleValue({
    field,
    values,
    onCommit,
    placeholder = "—",
    makeSite = false,
    autoEdit = false,
}: {
    field: CollectionField;
    values: string[];
    onCommit: Commit;
    placeholder?: string;
    /** Offer "Make a site" on a link no site matches (the panel). */
    makeSite?: boolean;
    /** Starts open to type in (a field just added). */
    autoEdit?: boolean;
}): JSX.Element {
    const { sites } = useCollections();
    const [editing, setEditing] = useState(autoEdit);
    const value = values[0] ?? "";
    if (editing) {
        return (
            <ValueInput
                field={field}
                initial={value}
                onCommit={async (text) => {
                    const r = await onCommit(text.trim() ? [text] : []);
                    return r.ok ? null : r.error;
                }}
                onDone={() => setEditing(false)}
            />
        );
    }
    return (
        <span
            role="button"
            onClick={() => setEditing(true)}
            title={value ? undefined : "Click to set"}
            className="group/value flex min-h-[1.25rem] min-w-0 cursor-text items-center gap-1 rounded px-0.5 hover:bg-neutral-800/70"
        >
            {value ? (
                <>
                    <ValueText field={field} value={value} sites={sites} />
                    {field.type === "link" && <Pencil onClick={() => setEditing(true)} />}
                    {field.type === "link" && makeSite && <MakeSite url={value} />}
                </>
            ) : (
                <span className="text-neutral-600">{placeholder}</span>
            )}
        </span>
    );
}

/** A several-values field's list: change, add, drag to reorder, remove. */
export function ValueList({
    field,
    values,
    onCommit,
    makeSite = false,
    autoAdd = false,
}: {
    field: CollectionField;
    values: string[];
    onCommit: Commit;
    makeSite?: boolean;
    /** Starts with the add box open (a field just added). */
    autoAdd?: boolean;
}): JSX.Element {
    const { sites } = useCollections();
    const [editing, setEditing] = useState<number | null>(null);
    const [adding, setAdding] = useState(autoAdd);
    const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const put = async (next: string[]) => {
        const r = await onCommit(next);
        setError(r.ok ? null : r.error);
        return r.ok ? null : r.error;
    };
    return (
        <div className="flex min-w-0 flex-col gap-0.5">
            {values.map((v, i) =>
                editing === i ? (
                    <ValueInput
                        key={i}
                        field={field}
                        initial={v}
                        onCommit={(text) => put(text.trim() ? values.map((x, k) => (k === i ? text : x)) : values.filter((_, k) => k !== i))}
                        onDone={() => setEditing(null)}
                    />
                ) : (
                    <div
                        key={i}
                        draggable
                        onDragStart={(e) => {
                            e.dataTransfer.effectAllowed = "move";
                            setDrag({ from: i, over: i });
                        }}
                        onDragOver={(e) => {
                            if (!drag) return;
                            e.preventDefault();
                            if (drag.over !== i) setDrag({ ...drag, over: i });
                        }}
                        onDrop={(e) => {
                            e.preventDefault();
                            if (!drag || drag.from === drag.over) return setDrag(null);
                            const next = [...values];
                            const [moved] = next.splice(drag.from, 1);
                            next.splice(drag.over, 0, moved);
                            setDrag(null);
                            void put(next);
                        }}
                        onDragEnd={() => setDrag(null)}
                        onClick={() => setEditing(i)}
                        className={`group/value flex min-w-0 cursor-text items-center gap-1 rounded px-0.5 hover:bg-neutral-800/70 ${
                            drag && drag.over === i && drag.from !== i ? "ring-1 ring-neutral-500" : ""
                        } ${drag?.from === i ? "opacity-40" : ""}`}
                    >
                        <span title="Drag to reorder" className="shrink-0 cursor-grab text-[10px] text-neutral-600">
                            ⋮⋮
                        </span>
                        <ValueText field={field} value={v} sites={sites} />
                        {field.type === "link" && <Pencil onClick={() => setEditing(i)} />}
                        {field.type === "link" && makeSite && <MakeSite url={v} />}
                        <button
                            type="button"
                            title="Remove"
                            onClick={(e) => {
                                e.stopPropagation();
                                void put(values.filter((_, k) => k !== i));
                            }}
                            className="ml-auto shrink-0 px-0.5 text-neutral-600 opacity-0 hover:text-neutral-200 group-hover/value:opacity-100"
                        >
                            ×
                        </button>
                    </div>
                ),
            )}
            {adding ? (
                <ValueInput
                    field={field}
                    initial=""
                    keepOpen
                    onCommit={(text) => put([...values, text])}
                    onDone={() => setAdding(false)}
                />
            ) : (
                <button
                    type="button"
                    onClick={() => setAdding(true)}
                    className="self-start rounded px-0.5 text-[11px] text-neutral-600 hover:text-neutral-300"
                >
                    + add
                </button>
            )}
            {error && <span className="text-[10px] text-red-300">{error}</span>}
        </div>
    );
}

/** A several-values cell in the table: the first value as it shows (a
 *  link opens on a click) and a + that opens the list over it. */
export function ValueListCell({ field, values, onCommit }: { field: CollectionField; values: string[]; onCommit: Commit }): JSX.Element {
    const { sites } = useCollections();
    const [open, setOpen] = useState<DOMRect | null>(null);
    const ref = useRef<HTMLDivElement>(null);
    const popRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            if (!popRef.current?.contains(e.target as Node) && !ref.current?.contains(e.target as Node)) setOpen(null);
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape" && !(document.activeElement instanceof HTMLInputElement)) setOpen(null);
        };
        window.addEventListener("mousedown", onDown);
        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("mousedown", onDown);
            window.removeEventListener("keydown", onKey);
        };
    }, [open]);
    const toggle = () => setOpen(open ? null : ref.current!.getBoundingClientRect());
    return (
        <>
            <div ref={ref} className="flex w-full min-w-0 items-center gap-0.5">
                <span
                    role="button"
                    onClick={toggle}
                    title={values.length ? undefined : "Click to add"}
                    className="flex min-h-[1.25rem] min-w-0 flex-1 cursor-pointer items-center rounded px-0.5 hover:bg-neutral-800/70"
                >
                    {values.length === 0 ? (
                        <span className="text-neutral-600">—</span>
                    ) : (
                        <ValueText field={field} value={values[0]} sites={sites} />
                    )}
                </span>
                {values.length > 0 && (
                    <button
                        type="button"
                        onClick={toggle}
                        title={values.join("\n")}
                        className="shrink-0 rounded px-1 leading-none text-neutral-500 hover:bg-neutral-800 hover:text-neutral-100"
                    >
                        +
                    </button>
                )}
            </div>
            {open &&
                createPortal(
                    <div
                        ref={popRef}
                        style={{
                            left: Math.min(open.left, window.innerWidth - 300),
                            top: Math.min(open.bottom + 2, window.innerHeight - 260),
                        }}
                        className="fixed z-50 max-h-64 w-72 overflow-y-auto rounded-md border border-neutral-700 bg-neutral-900 p-2 text-xs shadow-xl"
                    >
                        <p className="mb-1 text-[11px] text-neutral-500">{field.name}</p>
                        <ValueList field={field} values={values} onCommit={onCommit} makeSite />
                    </div>,
                    document.body,
                )}
        </>
    );
}
