import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { LinkSite, LinkSiteInput } from "@renderer/shared/types/types";
import { useCollections } from "@renderer/contexts/CollectionsContext";
import { linkLabel, patternError } from "@renderer/lib/collectionValues";
import { sanitizeSvg } from "@renderer/lib/svgIcon";
import { SiteIcon } from "./LinkValue";

// The Sites window: the one list of sites, shared by every link field. A
// site shows the links its pattern matches its own way ("instagram.com/
// {handle}" shown as "@{handle}"), with an optional icon. The first site in
// the list that matches a link wins: drag to reorder. Opened from the
// Collections tab, or from a link's "Make a site" (a new site filled in).

export default function SitesWindow(): JSX.Element | null {
    const { sitesWindow, closeSites, sites, byField, fields } = useCollections();
    if (!sitesWindow) return null;
    return <Window key={JSON.stringify(sitesWindow.prefill)} prefill={sitesWindow.prefill} onClose={closeSites} sites={sites} links={allLinks(byField, fields)} />;
}

function allLinks(byField: Map<number, Map<string, string[]>>, fields: { id: number; type: string }[]): string[] {
    const out: string[] = [];
    for (const f of fields) {
        if (f.type !== "link") continue;
        for (const vs of byField.get(f.id)?.values() ?? []) out.push(...vs);
    }
    return out;
}

const EMPTY: LinkSiteInput = { name: "", pattern: "", display: "", icon: null };

function Window({
    prefill,
    onClose,
    sites,
    links,
}: {
    prefill: LinkSiteInput | null;
    onClose: () => void;
    sites: LinkSite[];
    links: string[];
}): JSX.Element {
    const { refresh } = useCollections();
    const [adding, setAdding] = useState<LinkSiteInput | null>(prefill);
    const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) {
                (document.activeElement as HTMLElement).blur();
                return;
            }
            onClose();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [onClose]);

    // How many of the library's links each site shows (first match wins).
    const shown = useMemo(() => {
        const m = new Map<number, number>();
        for (const url of links) {
            const s = linkLabel(url, sites).site;
            if (s) m.set(s.id, (m.get(s.id) ?? 0) + 1);
        }
        return m;
    }, [links, sites]);
    const unmatched = links.length - [...shown.values()].reduce((a, b) => a + b, 0);

    const reorder = async (from: number, to: number) => {
        const ids = sites.map((s) => s.id);
        const [moved] = ids.splice(from, 1);
        ids.splice(to, 0, moved);
        await window.api.reorderLinkSites(ids);
        await refresh();
    };

    return createPortal(
        <div data-modal className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <div className="flex max-h-[85vh] w-[46rem] max-w-[95vw] flex-col rounded-xl border border-neutral-700 bg-neutral-900 shadow-2xl">
                <div className="flex items-start justify-between gap-4 border-b border-neutral-800 px-5 py-3">
                    <div>
                        <h2 className="text-sm font-semibold text-neutral-100">Sites</h2>
                        <p className="mt-0.5 text-xs text-neutral-500">
                            How links show in every link field. A pattern is a link with {"{name}"} for the parts to
                            keep, like <span className="text-neutral-300">instagram.com/{"{handle}"}</span>; the display
                            uses them, like <span className="text-neutral-300">@{"{handle}"}</span>. The first site that
                            matches a link wins.
                        </p>
                    </div>
                    <button onClick={onClose} className="rounded px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100">
                        Done
                    </button>
                </div>
                <div className="flex-1 overflow-y-auto px-5 py-3">
                    {sites.length === 0 && !adding && <p className="py-2 text-xs text-neutral-500">No sites yet.</p>}
                    <div className="flex flex-col gap-1.5">
                        {sites.map((s, i) => (
                            <div
                                key={s.id}
                                onDragOver={(e) => {
                                    if (!drag) return;
                                    e.preventDefault();
                                    if (drag.over !== i) setDrag({ ...drag, over: i });
                                }}
                                onDrop={(e) => {
                                    e.preventDefault();
                                    if (drag && drag.from !== drag.over) void reorder(drag.from, drag.over);
                                    setDrag(null);
                                }}
                                className={`rounded-lg ${drag && drag.over === i && drag.from !== i ? "ring-1 ring-neutral-400" : ""} ${
                                    drag?.from === i ? "opacity-40" : ""
                                }`}
                            >
                                <SiteRow
                                    site={s}
                                    count={shown.get(s.id) ?? 0}
                                    dragHandle={{
                                        draggable: true,
                                        onDragStart: (e) => {
                                            e.dataTransfer.effectAllowed = "move";
                                            setDrag({ from: i, over: i });
                                        },
                                        onDragEnd: () => setDrag(null),
                                    }}
                                />
                            </div>
                        ))}
                    </div>
                    {adding ? (
                        <div className="mt-3">
                            <p className="mb-1 text-[11px] text-neutral-500">New site</p>
                            <SiteRow fresh={adding} onCreated={() => setAdding(null)} onCancel={() => setAdding(null)} />
                        </div>
                    ) : (
                        <button
                            onClick={() => setAdding(EMPTY)}
                            className="mt-3 rounded-md px-2 py-1 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
                        >
                            + Site
                        </button>
                    )}
                    {links.length > 0 && (
                        <p className="mt-3 text-[11px] text-neutral-600">
                            {unmatched === 0
                                ? "Every link in the library matches a site."
                                : `${unmatched} of ${links.length} link${links.length === 1 ? "" : "s"} match no site (they show their domain).`}
                        </p>
                    )}
                </div>
            </div>
        </div>,
        document.body,
    );
}

/** One site, edited in place (each change saved when you leave the box or
 *  press Enter), or a new one (saved with Add). */
function SiteRow({
    site,
    fresh,
    count,
    dragHandle,
    onCreated,
    onCancel,
}: {
    site?: LinkSite;
    fresh?: LinkSiteInput;
    count?: number;
    dragHandle?: React.HTMLAttributes<HTMLSpanElement> & { draggable: boolean };
    onCreated?: () => void;
    onCancel?: () => void;
}): JSX.Element {
    const { refresh } = useCollections();
    const start = site ?? fresh ?? EMPTY;
    const [draft, setDraft] = useState<LinkSiteInput>({ name: start.name, pattern: start.pattern, display: start.display, icon: start.icon });
    const [error, setError] = useState<string | null>(null);
    const [iconBox, setIconBox] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    // A saved site that changed elsewhere (an undo) shows as it is now.
    useEffect(() => {
        if (site) setDraft({ name: site.name, pattern: site.pattern, display: site.display, icon: site.icon });
    }, [site]);

    // The window closed before a box lost focus: a saved site's edits still
    // go in (if its pattern reads).
    const latestDraft = useRef(draft);
    latestDraft.current = draft;
    useEffect(
        () => () => {
            const d = latestDraft.current;
            if (!site || patternError(d.pattern)) return;
            if (d.name === site.name && d.pattern === site.pattern && d.display === site.display && d.icon === site.icon) return;
            void window.api.updateLinkSite(site.id, d).then(() => refresh());
        },
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [],
    );
    const save = async (next: LinkSiteInput) => {
        setDraft(next);
        if (!site) return;
        if (next.name === site.name && next.pattern === site.pattern && next.display === site.display && next.icon === site.icon) return;
        const bad = patternError(next.pattern);
        if (bad) return setError(bad);
        const r = await window.api.updateLinkSite(site.id, next);
        setError(r.ok ? null : r.error);
        await refresh();
    };
    const add = async () => {
        const bad = patternError(draft.pattern);
        if (bad) return setError(bad);
        const r = await window.api.createLinkSite(draft);
        if (!r.ok) return setError(r.error);
        await refresh();
        onCreated?.();
    };
    const setIcon = (markup: string) => {
        const clean = markup.trim() ? sanitizeSvg(markup) : null;
        if (markup.trim() && !clean) return setError("That isn't SVG markup");
        setError(null);
        setIconBox(false);
        void save({ ...draft, icon: clean });
    };

    const box = (key: "name" | "pattern" | "display", placeholder: string, width: string) => (
        <input
            value={draft[key]}
            placeholder={placeholder}
            onChange={(e) => {
                setDraft({ ...draft, [key]: e.target.value });
                setError(null);
            }}
            onBlur={() => void save(draft)}
            onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") {
                    e.preventDefault();
                    if (site) void save(draft);
                    else void add();
                }
            }}
            className={`${width} min-w-0 rounded bg-neutral-800 px-2 py-1 text-xs text-neutral-100 placeholder-neutral-600 outline-none focus:ring-1 focus:ring-neutral-600`}
        />
    );

    return (
        <div className="flex flex-col gap-1 rounded-lg bg-neutral-950/60 px-2 py-1.5">
            <div className="flex items-center gap-1.5">
                {site ? (
                    <span {...dragHandle} title="Drag to reorder (the first match wins)" className="cursor-grab px-0.5 text-[10px] text-neutral-600">
                        ⋮⋮
                    </span>
                ) : (
                    <span className="w-3" />
                )}
                <button
                    onClick={() => setIconBox(!iconBox)}
                    title="Icon: paste SVG markup or choose a .svg file"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded bg-neutral-800 text-neutral-300 hover:bg-neutral-700"
                >
                    {draft.icon ? <SiteIcon site={draft} className="h-3.5 w-3.5" /> : <span className="text-[10px] text-neutral-500">+</span>}
                </button>
                {box("name", "Name", "w-28")}
                {box("pattern", "instagram.com/{handle}", "flex-1")}
                {box("display", "@{handle}", "w-28")}
                {site ? (
                    <>
                        <span className="w-14 shrink-0 text-right text-[10px] tabular-nums text-neutral-600" title="Links in the library it shows">
                            {count ? `${count} link${count === 1 ? "" : "s"}` : ""}
                        </span>
                        <button
                            onClick={() => setConfirmDelete(true)}
                            title="Delete the site (its links show their domain again)"
                            className="shrink-0 rounded px-1.5 py-1 text-xs text-neutral-600 hover:bg-red-950/40 hover:text-red-300"
                        >
                            ×
                        </button>
                    </>
                ) : (
                    <>
                        <button onClick={() => void add()} className="shrink-0 rounded bg-neutral-200 px-2 py-1 text-xs font-medium text-neutral-900 hover:bg-white">
                            Add
                        </button>
                        <button onClick={onCancel} className="shrink-0 rounded px-1.5 py-1 text-xs text-neutral-500 hover:text-neutral-200">
                            Cancel
                        </button>
                    </>
                )}
            </div>
            {iconBox && (
                <div className="ml-5 flex flex-col gap-1">
                    <textarea
                        autoFocus
                        placeholder="Paste SVG markup, then click away"
                        defaultValue={draft.icon ?? ""}
                        onBlur={(e) => setIcon(e.target.value)}
                        onKeyDown={(e) => e.stopPropagation()}
                        rows={3}
                        className="w-full rounded bg-neutral-800 px-2 py-1 font-mono text-[10px] text-neutral-300 outline-none focus:ring-1 focus:ring-neutral-600"
                    />
                    <div className="flex items-center gap-2">
                        <button
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => fileRef.current?.click()}
                            className="rounded px-2 py-0.5 text-[11px] text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
                        >
                            Choose a .svg file…
                        </button>
                        {draft.icon && (
                            <button
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => setIcon("")}
                                className="rounded px-2 py-0.5 text-[11px] text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
                            >
                                Remove icon
                            </button>
                        )}
                        <input
                            ref={fileRef}
                            type="file"
                            accept=".svg,image/svg+xml"
                            className="hidden"
                            onChange={async (e) => {
                                const file = e.target.files?.[0];
                                e.target.value = "";
                                if (file) setIcon(await file.text());
                            }}
                        />
                    </div>
                </div>
            )}
            {error && <p className="ml-5 text-[11px] text-red-300">{error}</p>}
            {confirmDelete && site && (
                <div className="ml-5 flex items-center gap-2 text-[11px] text-neutral-300">
                    Delete {site.name}? Its links show their domain again.
                    <button
                        onClick={async () => {
                            setConfirmDelete(false);
                            await window.api.deleteLinkSite(site.id);
                            await refresh();
                        }}
                        className="rounded bg-red-800 px-2 py-0.5 text-red-50 hover:bg-red-700"
                    >
                        Delete
                    </button>
                    <button onClick={() => setConfirmDelete(false)} className="rounded px-2 py-0.5 text-neutral-500 hover:text-neutral-200">
                        Cancel
                    </button>
                </div>
            )}
        </div>
    );
}
