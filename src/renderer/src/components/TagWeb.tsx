import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useDataVersion } from "@renderer/hooks/useHistoryVersion";
import { useFolders } from "@renderer/contexts/FolderContext";
import { useTags } from "@renderer/contexts/TagsContext";
import { filterKey } from "@renderer/lib/tagFilters";
import { fullCoverage } from "@renderer/lib/fullCoverage";
import {
    fillBox,
    fitView,
    relation,
    seedSpot,
    settleLayout,
    strengths,
    venn,
    type LayoutLink,
    type LayoutNode,
} from "@renderer/lib/tagWebLayout";
import type { DbTagWithCategory, TagWebData } from "@renderer/shared/types/types";
import { TagInput } from "./TagInput";

// Stats → Tags: which tags turn up together in the selection. A line = two
// tags together more often than if they were unrelated (brighter and thicker
// = more related). Every such link is drawn and pulls by its strength, so
// how close two tags sit says how related they are;
// bubble size = files with the tag, in its category's colour; paler = fewer
// files answered for it
// (dashed: not meant for full coverage). Implications are arrows, kept out of
// the lines (a rule makes them always together). Hover a tag or a line for
// its numbers; click a tag (or find one) to see just its neighbourhood;
// drag to pan or move a bubble, wheel to zoom.

type Pair = TagWebData["pairs"][number];

const SIZES = [20, 30, 50, 80];
const HEIGHT = 600;
/** Neighbours (tag links and lines) around a pinned tag, and from each of those. */
const FIRST_RING = 12;
const SECOND_RING = 3;
const MAX_PINNED = 30;

const pct = (x: number): string => `${Math.round(x * 100)}%`;
const count = (n: number): string => Math.round(n).toLocaleString();
const pairKey = (a: number, b: number): string => (a < b ? `${a}-${b}` : `${b}-${a}`);
/** Fainter lines than this (of 0–1) can't be hovered: they'd be in the way
 *  everywhere. */
const HOVER_FROM = 0.35;
/** A tag link (an arrow) pulls about as hard as a strong line. */
const ARROW_STRENGTH = 0.7;

/** How many tags show, kept while the app is open. */
let sizeRemembered = 30;

export default function TagWeb({ active }: { active: boolean }): JSX.Element {
    const { folderPrefixes } = useFolders();
    const { activeFilter, tagMap } = useTags();
    const dataVersion = useDataVersion();
    const [data, setData] = useState<TagWebData | null>(null);
    const [size, setSizeState] = useState(sizeRemembered);
    const setSize = (n: number) => {
        sizeRemembered = n;
        setSizeState(n);
    };
    const [pinned, setPinned] = useState<number | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const scope = JSON.stringify([folderPrefixes, filterKey(activeFilter)]);
    const inSelection = folderPrefixes || activeFilter;

    useEffect(() => {
        if (!active) return;
        let live = true;
        window.api
            .getTagWeb(folderPrefixes, activeFilter)
            .then((d) => live && setData(d))
            .catch(() => {});
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, scope, dataVersion]);
    useEffect(() => setPinned(null), [scope]);
    useEffect(() => {
        if (!note) return;
        const t = setTimeout(() => setNote(null), 4000);
        return () => clearTimeout(t);
    }, [note]);

    // What the numbers need, looked up by tag and by pair.
    const model = useMemo(() => {
        if (!data) return null;
        const tags = new Map(data.tags.map((t) => [t.tagId, t]));
        const pairs = new Map(data.pairs.map((p) => [pairKey(p.a, p.b), p]));
        const ruled = new Set(data.ruled.map((r) => pairKey(r.from, r.to)));
        // Lines: above-chance pairs, rules left out, most related first.
        const lines = data.pairs
            .filter((p) => !ruled.has(pairKey(p.a, p.b)))
            .map((p) => ({ p, r: relation(p) }))
            .filter((x) => x.r > 0)
            .sort((x, y) => y.r - x.r)
            .map((x) => x.p);
        const linesOf = new Map<number, Pair[]>();
        for (const p of lines) {
            for (const id of [p.a, p.b]) {
                const l = linesOf.get(id);
                if (l) l.push(p);
                else linesOf.set(id, [p]);
            }
        }
        // Neighbours, for a pinned tag's view: tag links (either way) first,
        // then lines, most related first.
        const nearOf = new Map<number, number[]>();
        const near = (id: number, other: number) => {
            const l = nearOf.get(id);
            if (!l) nearOf.set(id, [other]);
            else if (!l.includes(other)) l.push(other);
        };
        for (const i of data.implications) {
            if (!tags.has(i.from) || !tags.has(i.to)) continue;
            near(i.from, i.to);
            near(i.to, i.from);
        }
        for (const [id, ls] of linesOf) for (const p of ls) near(id, p.a === id ? p.b : p.a);
        return { tags, pairs, lines, linesOf, nearOf };
    }, [data]);

    const shownTag = (id: number): DbTagWithCategory | undefined => tagMap.get(id);
    const isOff = (id: number): boolean => {
        const t = tagMap.get(id);
        return !!t && !fullCoverage(t);
    };

    // The tags on screen: the most used (meant for full coverage), or a
    // pinned tag's neighbourhood, two steps out.
    const visible = useMemo<number[]>(() => {
        if (!data || !model) return [];
        if (pinned != null) {
            const out = new Set<number>([pinned]);
            const ring = (model.nearOf.get(pinned) ?? []).filter((id) => !isOff(id)).slice(0, FIRST_RING);
            ring.forEach((id) => out.add(id));
            for (const id of ring) {
                for (const n of (model.nearOf.get(id) ?? []).filter((n) => !isOff(n) && !out.has(n)).slice(0, SECOND_RING)) {
                    if (out.size >= MAX_PINNED) break;
                    out.add(n);
                }
            }
            return [...out];
        }
        return data.tags
            .filter((t) => tagMap.has(t.tagId) && !isOff(t.tagId))
            .sort((a, b) => b.yes - a.yes)
            .slice(0, size)
            .map((t) => t.tagId);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [data, model, pinned, size, tagMap]);

    // Layout: tags keep their spots across changes; new ones start at a
    // fixed seed spot; the pinned one sits in the middle.
    const spots = useRef(new Map<number, { x: number; y: number }>());
    const maxYes = useMemo(
        () => Math.max(1, ...visible.map((id) => model?.tags.get(id)?.yes ?? 0)),
        [visible, model],
    );
    const radius = (id: number): number => 7 + 24 * Math.sqrt((model?.tags.get(id)?.yes ?? 0) / maxYes);
    const visibleSet = useMemo(() => new Set(visible), [visible]);
    // The lines between tags on screen and their strengths, strong ones last
    // (drawn on top).
    const shownLines = useMemo(() => {
        const ps = model ? model.lines.filter((p) => visibleSet.has(p.a) && visibleSet.has(p.b)) : [];
        const ss = strengths(ps.map(relation));
        return ps.map((p, i) => ({ p, strength: ss[i] })).reverse();
    }, [model, visibleSet]);
    const arrows = useMemo(
        () => (data ? data.implications.filter((i) => visibleSet.has(i.from) && visibleSet.has(i.to)) : []),
        [data, visibleSet],
    );
    // Laid out for the box's width (in steps, so resizing doesn't keep
    // rearranging it).
    const [width, setWidth] = useState(800);
    const layoutWidth = Math.max(200, Math.round(width / 100) * 100);
    const nodes = useMemo<LayoutNode[]>(() => {
        const ns: LayoutNode[] = visible.map((id) => {
            const at = id === pinned ? { x: 0, y: 0 } : spots.current.get(id) ?? seedSpot(id);
            return { id, r: radius(id), x: at.x, y: at.y, fixed: id === pinned };
        });
        const links: LayoutLink[] = [
            ...shownLines.map(({ p, strength }) => ({ a: p.a, b: p.b, strength })),
            ...arrows.map((i) => ({ a: i.from, b: i.to, strength: ARROW_STRENGTH })),
        ];
        settleLayout(ns, links, layoutWidth / HEIGHT);
        fillBox(ns, layoutWidth, HEIGHT);
        for (const n of ns) spots.current.set(n.id, { x: n.x, y: n.y });
        return ns;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visible, shownLines, arrows, pinned, layoutWidth]);
    const nodeAt = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

    // Pan and zoom, and the bubble being dragged.
    const boxRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const el = boxRef.current;
        if (!el) return;
        // Hidden (another tab open), it has no width: the last one stays.
        const measure = () => el.clientWidth > 0 && setWidth(el.clientWidth);
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        measure();
        return () => ro.disconnect();
    }, [data]);
    const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
    // Other tags on screen (or another width): everything in view again.
    const fitKey = `${width}:${pinned}:${[...visible].sort((a, b) => a - b).join()}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => setView(fitView(nodes, width, HEIGHT)), [fitKey]);
    const drag = useRef<
        | { kind: "pan"; sx: number; sy: number; vx: number; vy: number; moved: boolean }
        | { kind: "node"; id: number; sx: number; sy: number; nx: number; ny: number; moved: boolean }
        | null
    >(null);
    const [, setDragSeq] = useState(0);
    const toWorld = (clientX: number, clientY: number): { x: number; y: number } => {
        const r = boxRef.current!.getBoundingClientRect();
        return {
            x: (clientX - r.left - width / 2 - view.x) / view.zoom,
            y: (clientY - r.top - HEIGHT / 2 - view.y) / view.zoom,
        };
    };
    const toScreen = (x: number, y: number): { x: number; y: number } => ({
        x: width / 2 + view.x + x * view.zoom,
        y: HEIGHT / 2 + view.y + y * view.zoom,
    });

    // What the mouse is over.
    const [hoverTag, setHoverTag] = useState<number | null>(null);
    const [hoverLine, setHoverLine] = useState<{ key: string; x: number; y: number } | null>(null);

    useEffect(() => {
        const el = boxRef.current;
        if (!el) return;
        // Zoom toward the mouse.
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const r = el.getBoundingClientRect();
            const mx = e.clientX - r.left - width / 2;
            const my = e.clientY - r.top - HEIGHT / 2;
            setView((v) => {
                const zoom = Math.max(0.3, Math.min(4, v.zoom * Math.exp(-e.deltaY * 0.0015)));
                const k = zoom / v.zoom;
                return { zoom, x: mx - (mx - v.x) * k, y: my - (my - v.y) * k };
            });
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
    }, [width, data]);

    useEffect(() => {
        const onMove = (e: MouseEvent) => {
            const d = drag.current;
            if (!d) return;
            const dx = e.clientX - d.sx;
            const dy = e.clientY - d.sy;
            if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
            if (!d.moved) return;
            if (d.kind === "pan") setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
            else {
                const n = nodeAt.get(d.id);
                if (!n) return;
                n.x = d.nx + dx / view.zoom;
                n.y = d.ny + dy / view.zoom;
                spots.current.set(n.id, { x: n.x, y: n.y });
                setDragSeq((s) => s + 1);
            }
        };
        const onUp = () => {
            const d = drag.current;
            drag.current = null;
            if (!d || d.moved) return;
            // A click: a tag pins it, empty space goes back to the full web.
            if (d.kind === "node") setPinned(d.id === pinned ? null : d.id);
            else setPinned(null);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        return () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
        };
    }, [nodeAt, view.zoom, pinned]);

    if (!data || !model) return <div />;

    // How much of the selection is answered for a tag (1 for an off tag).
    const coverage = (id: number): number => {
        if (isOff(id)) return 1;
        const t = model.tags.get(id);
        return t && data.files ? t.answered / data.files : 0;
    };
    const name = (id: number): string => shownTag(id)?.name ?? "?";
    // Partner on X% of this tag's files (Y% of all files).
    const share = (p: Pair, of: number): { on: number; overall: number } => {
        const partner = p.a === of ? p.b : p.a;
        const withOf = p.a === of ? p.withA : p.withB;
        const t = model.tags.get(partner)!;
        return { on: withOf ? p.both / withOf : 0, overall: t.answered ? t.yes / t.answered : 0 };
    };

    const hoverNeighbours = new Set<number>();
    if (hoverTag != null) {
        for (const { p } of shownLines) {
            if (p.a === hoverTag) hoverNeighbours.add(p.b);
            if (p.b === hoverTag) hoverNeighbours.add(p.a);
        }
        for (const i of arrows) {
            if (i.from === hoverTag) hoverNeighbours.add(i.to);
            if (i.to === hoverTag) hoverNeighbours.add(i.from);
        }
    }
    const touches = (a: number, b: number): boolean => hoverTag == null || a === hoverTag || b === hoverTag;
    const lit = (id: number): boolean => hoverTag == null || id === hoverTag || hoverNeighbours.has(id);

    const edgePoints = (a: number, b: number, gapB = 0) => {
        const na = nodeAt.get(a)!;
        const nb = nodeAt.get(b)!;
        const dx = nb.x - na.x;
        const dy = nb.y - na.y;
        const d = Math.hypot(dx, dy) || 1;
        return {
            x1: na.x + (dx / d) * na.r,
            y1: na.y + (dy / d) * na.r,
            x2: nb.x - (dx / d) * (nb.r + gapB),
            y2: nb.y - (dy / d) * (nb.r + gapB),
        };
    };

    const card = (() => {
        if (hoverTag != null && !drag.current?.moved) {
            const t = model.tags.get(hoverTag);
            const n = nodeAt.get(hoverTag);
            if (!t || !n) return null;
            const ties = (model.linesOf.get(hoverTag) ?? []).slice(0, 5);
            const never = data.pairs
                .filter((p) => (p.a === hoverTag || p.b === hoverTag) && p.both === 0)
                .map((p) => (p.a === hoverTag ? p.b : p.a))
                .filter((id) => tagMap.has(id))
                .slice(0, 6);
            const at = toScreen(n.x, n.y + n.r);
            return (
                <Card x={at.x} y={at.y + 8}>
                    <div className="font-medium text-neutral-100">
                        {name(hoverTag)} <span className="font-normal text-neutral-500">· {count(t.yes)} files</span>
                    </div>
                    {isOff(hoverTag) ? (
                        <div className="text-neutral-500">Not meant for full coverage: files without it count as no</div>
                    ) : (
                        t.answered < data.files && (
                            <div className="text-neutral-500">
                                Checked on {count(t.answered)} of {count(data.files)}
                            </div>
                        )
                    )}
                    {ties.length > 0 && (
                        <div className="mt-1.5 space-y-0.5">
                            {ties.map((p) => {
                                const other = p.a === hoverTag ? p.b : p.a;
                                const s = share(p, hoverTag);
                                return (
                                    <div key={other} className="text-neutral-300">
                                        {name(other)} on {pct(s.on)} of {name(hoverTag)} files{" "}
                                        <span className="text-neutral-500">({pct(s.overall)} of all files)</span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                    {never.length > 0 && (
                        <div className="mt-1.5 text-neutral-500">Never with: {never.map(name).join(", ")}</div>
                    )}
                </Card>
            );
        }
        if (hoverLine) {
            const p = model.pairs.get(hoverLine.key);
            if (!p) return null;
            const v = venn(p.withA, p.withB, p.both, 56);
            const ta = model.tags.get(p.a)!;
            const tb = model.tags.get(p.b)!;
            const sa = share(p, p.a);
            const sb = share(p, p.b);
            const partial = p.over < data.files;
            const cx = 70;
            return (
                <Card x={hoverLine.x} y={hoverLine.y + 14}>
                    <svg width={140} height={64} className="mx-auto block">
                        <circle cx={cx - v.d / 2} cy={32} r={v.ra} className="fill-neutral-200/25 stroke-neutral-300" />
                        <circle cx={cx + v.d / 2} cy={32} r={v.rb} className="fill-neutral-200/25 stroke-neutral-300" />
                    </svg>
                    <div className="font-medium text-neutral-100">
                        {name(p.a)} + {name(p.b)} <span className="font-normal text-neutral-500">· {count(p.both)} files</span>
                    </div>
                    <div className="text-neutral-300">
                        {name(p.b)} on {pct(sa.on)} of {name(p.a)} files{" "}
                        <span className="text-neutral-500">({pct(sa.overall)} of all files)</span>
                    </div>
                    <div className="text-neutral-300">
                        {name(p.a)} on {pct(sb.on)} of {name(p.b)} files{" "}
                        <span className="text-neutral-500">({pct(sb.overall)} of all files)</span>
                    </div>
                    {partial && (
                        <div className="text-neutral-500">
                            {[
                                !isOff(p.a) && ta.answered < data.files
                                    ? `${name(p.a)} checked on ${count(ta.answered)} of ${count(data.files)}`
                                    : null,
                                !isOff(p.b) && tb.answered < data.files
                                    ? `${name(p.b)} checked on ${count(tb.answered)} of ${count(data.files)}`
                                    : null,
                            ]
                                .filter(Boolean)
                                .join(" · ")}
                        </div>
                    )}
                </Card>
            );
        }
        return null;
    })();

    return (
        <div className="space-y-3">
            <div className="flex items-center gap-3">
                <span className="text-sm text-neutral-300">
                    {inSelection ? "The selection" : "The whole library"}{" "}
                    <span className="text-neutral-500">· {count(data.files)} files</span>
                </span>
                <div className="flex-1" />
                {pinned == null && (
                    <label className="flex items-center gap-1.5 text-xs text-neutral-500">
                        Show
                        <select
                            value={size}
                            onChange={(e) => setSize(Number(e.target.value))}
                            className="rounded bg-neutral-800 px-1 py-0.5 text-neutral-200 outline-none"
                        >
                            {SIZES.map((n) => (
                                <option key={n} value={n}>
                                    {n} tags
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                <TagInput
                    exclude={[]}
                    onPick={(picked) => {
                        const t = [...tagMap.values()].find((x) => x.name === picked);
                        if (!t) return;
                        if (!model.tags.has(t.id)) setNote(`No files in ${inSelection ? "the selection" : "the library"} have "${t.name}"`);
                        else setPinned(t.id);
                    }}
                    onCreate={() => {}}
                    placeholder="Find a tag…"
                    className="w-48"
                />
            </div>
            {note && <p className="text-xs text-red-300/90">{note}</p>}

            {visible.length === 0 ? (
                <p className="text-sm text-neutral-500">No tags on files {inSelection ? "in the selection" : "yet"}.</p>
            ) : (
                <div
                    ref={boxRef}
                    className="relative overflow-hidden rounded-lg border border-neutral-800 bg-neutral-950"
                    style={{ height: HEIGHT }}
                    onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        drag.current = { kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
                    }}
                    onMouseLeave={() => {
                        setHoverTag(null);
                        setHoverLine(null);
                    }}
                >
                    <svg width={width} height={HEIGHT} className="block select-none">
                        <defs>
                            <marker id="tagweb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
                                <path d="M0 0 L10 5 L0 10 z" fill="#a78bfa" />
                            </marker>
                        </defs>
                        <g transform={`translate(${width / 2 + view.x} ${HEIGHT / 2 + view.y}) scale(${view.zoom})`}>
                            {shownLines.map(({ p, strength }) => {
                                const key = pairKey(p.a, p.b);
                                const pts = edgePoints(p.a, p.b);
                                const faded = Math.min(coverage(p.a), coverage(p.b));
                                const on = touches(p.a, p.b);
                                const hovered = hoverLine?.key === key;
                                // Squared, so weak ones stay a faint haze;
                                // a hovered tag's are all easy to see.
                                const s = strength * strength;
                                const opacity =
                                    hoverTag == null ? 0.05 + 0.8 * s : on ? 0.45 + 0.5 * s : 0.03 + 0.05 * s;
                                return (
                                    <g key={key}>
                                        <line
                                            {...pts}
                                            stroke={hovered ? "#fafafa" : "#a3a3a3"}
                                            strokeWidth={0.75 + 3.25 * s}
                                            strokeOpacity={hovered ? 1 : opacity * (0.3 + 0.7 * faded)}
                                            strokeLinecap="round"
                                        />
                                        {/* A wider see-through line, so thin ones are easy to hover. */}
                                        {(strength >= HOVER_FROM || p.a === pinned || p.b === pinned) && (
                                            <line
                                                {...pts}
                                                stroke="transparent"
                                                strokeWidth={12 / view.zoom}
                                                onMouseMove={(e) => {
                                                    if (drag.current?.moved) return;
                                                    const r = boxRef.current!.getBoundingClientRect();
                                                    setHoverLine({ key, x: e.clientX - r.left, y: e.clientY - r.top });
                                                }}
                                                onMouseLeave={() => setHoverLine(null)}
                                            />
                                        )}
                                    </g>
                                );
                            })}
                            {arrows.map((i) => (
                                <line
                                    key={`i${i.from}-${i.to}`}
                                    {...edgePoints(i.from, i.to, 2)}
                                    stroke="#a78bfa"
                                    strokeWidth={1.5}
                                    strokeOpacity={touches(i.from, i.to) ? 0.8 : 0.08}
                                    markerEnd="url(#tagweb-arrow)"
                                />
                            ))}
                            {nodes.map((n) => {
                                const tag = shownTag(n.id);
                                const off = isOff(n.id);
                                const cov = coverage(n.id);
                                // The tag's category colour (grey without one).
                                const color = tag?.category?.color ?? "#d4d4d4";
                                return (
                                    <g
                                        key={n.id}
                                        transform={`translate(${n.x} ${n.y})`}
                                        opacity={lit(n.id) ? 1 : 0.2}
                                        className="cursor-pointer"
                                        onMouseEnter={() => !drag.current && setHoverTag(n.id)}
                                        onMouseLeave={() => setHoverTag(null)}
                                        onMouseDown={(e) => {
                                            if (e.button !== 0) return;
                                            e.stopPropagation();
                                            drag.current = { kind: "node", id: n.id, sx: e.clientX, sy: e.clientY, nx: n.x, ny: n.y, moved: false };
                                        }}
                                    >
                                        <circle
                                            r={n.r}
                                            fill={color}
                                            fillOpacity={off ? 0.12 : 0.06 + 0.84 * cov}
                                            stroke={n.id === pinned ? "#fafafa" : color}
                                            strokeOpacity={0.8}
                                            strokeWidth={n.id === pinned ? 2.5 : 1.2}
                                            strokeDasharray={off ? "3 3" : undefined}
                                        />
                                        <text
                                            y={n.r + 13}
                                            textAnchor="middle"
                                            className="pointer-events-none fill-neutral-300 text-[11px]"
                                            style={{ paintOrder: "stroke", stroke: "#0a0a0a", strokeWidth: 3 }}
                                        >
                                            {tag?.category?.icon && (
                                                <tspan style={{ fill: tag.category.color }}>{tag.category.icon} </tspan>
                                            )}
                                            {tag?.name ?? "?"}
                                        </text>
                                    </g>
                                );
                            })}
                        </g>
                    </svg>
                    {card}
                </div>
            )}
            <p className="text-xs text-neutral-500">
                Lines: tags that turn up together more than if they were unrelated (brighter and thicker = stronger).
                Closer = more related. Bigger = more files; paler = fewer files answered; dashed = not meant for full
                coverage.{" "}
                <span className="text-violet-400">Arrows</span>: tag links (kitten → cat).
            </p>
        </div>
    );
}

/** A hover card, placed in the web's box. */
function Card({ x, y, children }: { x: number; y: number; children: ReactNode }): JSX.Element {
    return (
        <div
            className="pointer-events-none absolute z-10 w-max max-w-xs -translate-x-1/2 space-y-0.5 rounded-md border border-neutral-700 bg-neutral-950/95 px-3 py-2 text-xs shadow-xl backdrop-blur"
            style={{ left: x, top: y }}
        >
            {children}
        </div>
    );
}
