import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { SubfolderReport } from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { useSubfolders } from "@renderer/contexts/SubfolderContext";
import { searchTags } from "@renderer/lib/tagSearch";
import { TagPill } from "./TagPill";

// The offer to flatten a collection (main/flatten.ts): its subfolders'
// names, each ticked to become a tag (or matched to one there is), what
// moving up would do, and Flatten / Not now / Keep subfolders.

type Row = { on: boolean; tag: string };

const clean = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

export function FlattenPrompt(): JSX.Element | null {
    const { open, close } = useSubfolders();
    return open ? <FlattenDialog key={open.folder} report={open} onClose={close} /> : null;
}

function FlattenDialog({ report, onClose }: { report: SubfolderReport; onClose: () => void }): JSX.Element {
    const { allTags, refreshTags } = useTags();
    const { refresh, flattened } = useSubfolders();
    const [rows, setRows] = useState<Record<string, Row>>(() =>
        Object.fromEntries(report.names.map((n) => [n.key, { on: !n.vague, tag: n.key }])),
    );
    const [busy, setBusy] = useState(false);
    const [errors, setErrors] = useState<string[]>([]);
    const tagsByName = useMemo(() => new Map(allTags.map((t) => [t.name, t])), [allTags]);

    // Esc: not now. Keys stay here meanwhile.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.target as HTMLElement)?.tagName === "INPUT" && e.key !== "Escape") return;
            e.stopPropagation();
            if (e.key === "Escape" && !busy) {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [onClose, busy]);

    const set = (key: string, change: Partial<Row>) => setRows((r) => ({ ...r, [key]: { ...r[key], ...change } }));
    const tagging = report.names.filter((n) => rows[n.key]?.on && clean(rows[n.key].tag));

    const flatten = async () => {
        setBusy(true);
        const tags: Record<string, string | null> = {};
        for (const n of report.names) tags[n.key] = rows[n.key]?.on ? clean(rows[n.key].tag) || null : null;
        const res = await window.api.flattenCollection(report.folder, tags).catch((err) => ({
            moved: 0,
            renamed: 0,
            tagged: 0,
            errors: [String(err)],
        }));
        refreshTags();
        if (res.moved > 0) flattened(report.folder);
        await refresh();
        setBusy(false);
        if (res.errors.length > 0) setErrors(res.errors);
        else onClose();
    };
    const keep = async () => {
        await window.api.keepSubfolders(report.folder, true);
        await refresh();
        onClose();
    };

    const n = report.files;
    return createPortal(
        <div
            data-modal
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget && !busy) onClose();
            }}
        >
            <div
                role="dialog"
                aria-modal="true"
                className="flex max-h-[85vh] w-[34rem] max-w-[calc(100vw-2rem)] flex-col rounded-lg border border-neutral-700 bg-neutral-900 p-5 shadow-2xl"
            >
                <h2 className="text-sm font-semibold text-neutral-200">
                    “{report.folder}” has files in subfolders
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-neutral-400">
                    Collections here are flat: tags do what subfolders did. Flattening moves the {n} file
                    {n === 1 ? "" : "s"} in its subfolders up into “{report.folder}”, and each subfolder's name can
                    become a tag on the files that were in it.
                </p>

                <div className="mt-4 flex items-center px-1 text-[10px] font-semibold uppercase tracking-widest text-neutral-500">
                    <span className="w-6" />
                    <span className="flex-1">Subfolder</span>
                    <span className="w-48">Tag</span>
                    <span className="w-14 text-right">Files</span>
                </div>
                <div className="mt-1 min-h-0 flex-1 overflow-y-auto rounded border border-neutral-800">
                    {report.names.map((name) => {
                        const row = rows[name.key];
                        const tag = clean(row.tag);
                        const existing = tag !== "" ? tagsByName.get(tag) : undefined;
                        const exists = !!existing;
                        // A tag there is that it's probably meant to be.
                        const near = !exists && tag ? searchTags(tag, allTags, 1)[0] : undefined;
                        return (
                            <div
                                key={name.key}
                                className="flex items-start gap-0 border-b border-neutral-800 px-1 py-1.5 last:border-b-0"
                            >
                                <input
                                    type="checkbox"
                                    checked={row.on}
                                    onChange={(e) => set(name.key, { on: e.target.checked })}
                                    className="mt-1 w-6 accent-neutral-300"
                                    title={row.on ? "Tag these files" : "No tag from this name"}
                                />
                                <span
                                    className={`min-w-0 flex-1 truncate pt-0.5 text-xs ${row.on ? "text-neutral-200" : "text-neutral-500"}`}
                                    title={name.name}
                                >
                                    {name.name}
                                </span>
                                <div className="w-48">
                                    <input
                                        value={row.tag}
                                        disabled={!row.on}
                                        onChange={(e) => set(name.key, { tag: e.target.value })}
                                        className="w-full rounded border border-neutral-700 bg-neutral-950 px-1.5 py-0.5 text-xs text-neutral-200 outline-none focus:border-neutral-500 disabled:opacity-40"
                                    />
                                    {row.on && (
                                        <div className="mt-0.5 text-[10px] text-neutral-500">
                                            {existing ? (
                                                <span className="inline-flex items-center gap-1">
                                                    adds your tag
                                                    <TagPill tag={existing} applied={false} className="scale-90" />
                                                </span>
                                            ) : near && tag ? (
                                                <>
                                                    makes a new tag · use{" "}
                                                    <button
                                                        onClick={() => set(name.key, { tag: near.name })}
                                                        title={`Use your tag “${near.name}” instead of a new one`}
                                                        className="inline-flex rounded-full hover:ring-1 hover:ring-neutral-400"
                                                    >
                                                        <TagPill tag={near} applied={false} className="scale-90 cursor-pointer" />
                                                    </button>{" "}
                                                    instead?
                                                </>
                                            ) : tag ? (
                                                "makes a new tag"
                                            ) : (
                                                "no tag"
                                            )}
                                        </div>
                                    )}
                                </div>
                                <span className="w-14 pt-0.5 text-right text-xs tabular-nums text-neutral-500">
                                    {name.files}
                                </span>
                            </div>
                        );
                    })}
                </div>

                <ul className="mt-3 space-y-0.5 text-xs text-neutral-400">
                    <li>
                        {n} file{n === 1 ? "" : "s"} move up into “{report.folder}”
                        {tagging.length > 0
                            ? `, tagged from ${tagging.length} subfolder name${tagging.length === 1 ? "" : "s"}`
                            : ", no tags"}
                    </li>
                    {report.renames > 0 && (
                        <li>
                            {report.renames} get{report.renames === 1 ? "s" : ""} a new name, like “photo (2).jpg”
                            (one of that name is already there)
                        </li>
                    )}
                    <li>Sidecar files (.xmp, .aae…) go with their files; other files stay where they are</li>
                    <li>⌘Z puts it all back</li>
                </ul>
                {errors.length > 0 && (
                    <div className="mt-2 max-h-20 overflow-y-auto text-xs text-red-300">
                        {errors.map((e) => (
                            <div key={e}>{e}</div>
                        ))}
                    </div>
                )}

                <div className="mt-5 flex items-center gap-2">
                    <button
                        onClick={() => void flatten()}
                        disabled={busy}
                        className="rounded bg-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-900 hover:bg-white disabled:opacity-50"
                    >
                        {busy ? "Flattening…" : "Flatten"}
                    </button>
                    <button
                        onClick={onClose}
                        disabled={busy}
                        className="rounded px-3 py-1.5 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
                    >
                        Not now
                    </button>
                    {!report.kept && (
                        <button
                            onClick={() => void keep()}
                            disabled={busy}
                            title="Don't ask about this collection again (Flatten stays on its marker in the sidebar)"
                            className="ml-auto rounded px-3 py-1.5 text-xs text-neutral-500 hover:bg-neutral-800 hover:text-neutral-300"
                        >
                            Keep subfolders
                        </button>
                    )}
                </div>
            </div>
        </div>,
        document.body,
    );
}
