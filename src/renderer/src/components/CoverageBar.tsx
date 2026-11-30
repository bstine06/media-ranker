/** A tag's answers as one bar: yes white, no a muted red, unanswered dark
 *  (always at the end, so a full bar is 100%). `noFirst`: red on the left
 *  (a list sorted by no, so its red parts compare). */
export function CoverageBar({
    yes,
    no,
    total,
    noFirst = false,
    title,
    className = "",
}: {
    yes: number;
    no: number;
    total: number;
    noFirst?: boolean;
    /** On hover; by default the numbers. */
    title?: string;
    className?: string;
}): JSX.Element {
    const share = (n: number) => (total > 0 ? Math.min(100, Math.max(0, (n / total) * 100)) : 0);
    // Any yes at all shows (a rare tag never looks like it has none).
    const yesW = yes > 0 ? `max(2px, ${share(yes)}%)` : "0px";
    const noW = `${share(no)}%`;
    const glide = { transition: "left 250ms ease-out, width 250ms ease-out" };
    const n = (x: number) => x.toLocaleString();
    return (
        <div
            className={`relative h-1.5 overflow-hidden rounded bg-neutral-800 ${className}`}
            title={
                title ??
                `${n(yes)} ${yes === 1 ? "has" : "have"} it · ${n(no)} ${no === 1 ? "doesn't" : "don't"} · ${n(Math.max(0, total - yes - no))} unanswered`
            }
        >
            <div className="absolute inset-y-0" style={{ left: noFirst ? "0px" : yesW, width: noW, background: "#8a4040", ...glide }} />
            <div className="absolute inset-y-0 bg-neutral-200" style={{ left: noFirst ? noW : "0px", width: yesW, ...glide }} />
        </div>
    );
}
