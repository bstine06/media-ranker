import { useEffect, useRef, useState } from "react";
import type { CollectionField, CollectionFieldType } from "@renderer/shared/types/types";
import ConfirmDialog from "@renderer/components/ConfirmDialog";
import { useCollections } from "@renderer/contexts/CollectionsContext";

// Making a field (name, type, several values, show on every collection),
// and a field's menu: rename, type and flags, hide its column, delete.

export const TYPE_WORDS: Record<CollectionFieldType, string> = { date: "Date", link: "Link", text: "Text" };
const TYPES: CollectionFieldType[] = ["date", "link", "text"];

function TypeButtons({ value, onChange }: { value: CollectionFieldType; onChange: (t: CollectionFieldType) => void }) {
    return (
        <div className="flex items-center gap-0.5 rounded-md bg-neutral-950 p-0.5">
            {TYPES.map((t) => (
                <button
                    key={t}
                    type="button"
                    onClick={() => onChange(t)}
                    className={`flex-1 rounded px-2 py-0.5 text-xs transition-colors ${
                        value === t ? "bg-neutral-700 text-neutral-100" : "text-neutral-500 hover:text-neutral-300"
                    }`}
                >
                    {TYPE_WORDS[t]}
                </button>
            ))}
        </div>
    );
}

function Check({ on, onChange, children, title }: { on: boolean; onChange: (on: boolean) => void; children: React.ReactNode; title?: string }) {
    return (
        <label title={title} className="flex cursor-pointer items-center gap-2 text-xs text-neutral-300">
            <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="accent-neutral-300" />
            {children}
        </label>
    );
}

/** A new field. `name`: filled in (the panel's "Create field '…'"). */
export function NewFieldForm({
    name: startName = "",
    onDone,
}: {
    name?: string;
    /** The field made (null: cancelled). */
    onDone: (field: CollectionField | null) => void;
}): JSX.Element {
    const { refresh } = useCollections();
    const [name, setName] = useState(startName);
    const [type, setType] = useState<CollectionFieldType>("text");
    const [multi, setMulti] = useState(false);
    const [everywhere, setEverywhere] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const create = async () => {
        const r = await window.api.createCollectionField({ name, type, multi, everywhere });
        if (!r.ok) return setError(r.error);
        await refresh();
        onDone(r.field);
    };
    return (
        <div className="flex w-64 flex-col gap-2" onKeyDown={(e) => e.stopPropagation()}>
            <input
                autoFocus={!startName}
                value={name}
                placeholder="Field name"
                onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                }}
                onKeyDown={(e) => {
                    if (e.key === "Enter") void create();
                    if (e.key === "Escape") onDone(null);
                }}
                className="rounded bg-neutral-800 px-2 py-1 text-xs text-neutral-100 placeholder-neutral-600 outline-none focus:ring-1 focus:ring-neutral-600"
            />
            <TypeButtons value={type} onChange={setType} />
            <Check on={multi} onChange={setMulti} title="Each collection holds a list, in the order you give it">
                Several values
            </Check>
            <Check on={everywhere} onChange={setEverywhere} title="An empty slot in every collection's panel (off: only where it has a value)">
                Show on every collection
            </Check>
            {error && <p className="text-[11px] text-red-300">{error}</p>}
            <div className="flex items-center gap-2">
                <button
                    autoFocus={!!startName}
                    onClick={() => void create()}
                    className="rounded bg-neutral-200 px-2.5 py-1 text-xs font-medium text-neutral-900 hover:bg-white"
                >
                    Create field
                </button>
                <button onClick={() => onDone(null)} className="rounded px-2 py-1 text-xs text-neutral-500 hover:text-neutral-200">
                    Cancel
                </button>
            </div>
        </div>
    );
}

type Pending =
    | { kind: "change"; type: CollectionFieldType; multi: boolean; dropped: { collection: string; value: string }[] }
    | { kind: "delete"; used: number };

/** A field's menu (the Collections table's column header). */
export function FieldMenu({
    field,
    onHide,
    onClose,
}: {
    field: CollectionField;
    /** Hides the column (this table only). */
    onHide: () => void;
    onClose: () => void;
}): JSX.Element {
    const { refresh } = useCollections();
    const [name, setName] = useState(field.name);
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState<Pending | null>(null);

    // Closed by a click elsewhere before the box lost focus: the new name
    // still goes in.
    const latestName = useRef(name);
    latestName.current = name;
    useEffect(
        () => () => {
            const n = latestName.current;
            if (n.trim() && n.trim() !== field.name) void window.api.renameCollectionField(field.id, n).then(() => refresh());
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
    );
    const rename = async () => {
        if (name.trim() === field.name) return;
        const r = await window.api.renameCollectionField(field.id, name);
        setError(r.ok ? null : r.error);
        await refresh();
    };
    // Type or several values: what doesn't convert is listed and confirmed.
    const change = async (type: CollectionFieldType, multi: boolean) => {
        const { dropped } = await window.api.collectionFieldChangePreview(field.id, type, multi);
        if (dropped.length > 0) return setPending({ kind: "change", type, multi, dropped });
        await apply(type, multi);
    };
    const apply = async (type: CollectionFieldType, multi: boolean) => {
        setPending(null);
        const r = await window.api.changeCollectionField(field.id, type, multi);
        setError(r.ok ? null : r.error);
        await refresh();
    };
    const askDelete = async () => setPending({ kind: "delete", used: await window.api.collectionFieldUsage(field.id) });

    return (
        <div className="flex w-64 flex-col gap-2" onKeyDown={(e) => e.stopPropagation()}>
            <input
                value={name}
                onChange={(e) => {
                    setName(e.target.value);
                    setError(null);
                }}
                onBlur={() => void rename()}
                onKeyDown={(e) => {
                    if (e.key === "Enter") void rename();
                    if (e.key === "Escape") onClose();
                }}
                className="rounded bg-neutral-800 px-2 py-1 text-xs text-neutral-100 outline-none focus:ring-1 focus:ring-neutral-600"
            />
            <TypeButtons value={field.type} onChange={(t) => t !== field.type && void change(t, !!field.multi)} />
            <Check on={!!field.multi} onChange={(on) => void change(field.type, on)} title="Each collection holds a list, in the order you give it">
                Several values
            </Check>
            <Check
                on={!!field.everywhere}
                onChange={async (on) => {
                    await window.api.setCollectionFieldEverywhere(field.id, on);
                    await refresh();
                }}
                title="An empty slot in every collection's panel (off: only where it has a value)"
            >
                Show on every collection
            </Check>
            {error && <p className="text-[11px] text-red-300">{error}</p>}
            <div className="my-0.5 border-t border-neutral-800" />
            <button onClick={onHide} className="rounded px-1 py-1 text-left text-xs text-neutral-300 hover:bg-neutral-800">
                Hide column
                <span className="block text-[10px] text-neutral-500">In this table only; panels still show it</span>
            </button>
            <button onClick={() => void askDelete()} className="rounded px-1 py-1 text-left text-xs text-red-300 hover:bg-red-950/40">
                Delete field…
            </button>

            {pending?.kind === "change" && (
                <ConfirmDialog
                    title={`Change ${field.name}?`}
                    message={
                        <div className="flex flex-col gap-1.5">
                            <p>
                                {pending.dropped.length === 1 ? "This value doesn't" : `These ${pending.dropped.length} values don't`}{" "}
                                {pending.type !== field.type ? `convert to ${TYPE_WORDS[pending.type].toLowerCase()}` : "fit one value"} and will be
                                dropped:
                            </p>
                            <ul className="max-h-48 overflow-y-auto rounded bg-neutral-950 px-2 py-1 text-xs">
                                {pending.dropped.map((d, i) => (
                                    <li key={i} className="flex gap-2 py-0.5">
                                        <span className="w-28 shrink-0 truncate text-neutral-500">{d.collection}</span>
                                        <span className="truncate text-neutral-200">{d.value}</span>
                                    </li>
                                ))}
                            </ul>
                            <p className="text-neutral-500">⌘Z brings them back.</p>
                        </div>
                    }
                    confirmText={`Drop ${pending.dropped.length} and change`}
                    onConfirm={() => void apply(pending.type, pending.multi)}
                    onCancel={() => setPending(null)}
                />
            )}
            {pending?.kind === "delete" && (
                <ConfirmDialog
                    title={`Delete the field ${field.name}?`}
                    message={
                        pending.used === 0
                            ? "No collection has a value for it. ⌘Z brings it back."
                            : `${pending.used} collection${pending.used === 1 ? "" : "s"} will lose ${pending.used === 1 ? "its value" : "their values"}. ⌘Z brings it all back.`
                    }
                    confirmText="Delete field"
                    onConfirm={async () => {
                        setPending(null);
                        await window.api.deleteCollectionField(field.id);
                        await refresh();
                        onClose();
                    }}
                    onCancel={() => setPending(null)}
                />
            )}
        </div>
    );
}
