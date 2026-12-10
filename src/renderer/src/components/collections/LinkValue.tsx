import { useMemo } from "react";
import type { LinkSite } from "@renderer/shared/types/types";
import { linkLabel } from "@renderer/lib/collectionValues";
import { sanitizeSvg } from "@renderer/lib/svgIcon";

// A link as its site shows it (or its domain and a short path): the full
// link on hover, a click opens it.

/** A site's icon in the text color (nothing when it has none). */
export function SiteIcon({ site, className = "h-3.5 w-3.5" }: { site: Pick<LinkSite, "icon"> | null; className?: string }) {
    const html = useMemo(() => (site?.icon ? sanitizeSvg(site.icon) : null), [site?.icon]);
    if (!html) return null;
    return (
        <span
            aria-hidden
            className={`inline-flex shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full ${className}`}
            dangerouslySetInnerHTML={{ __html: html }}
        />
    );
}

/** A link glyph, for links no site has an icon for. */
export function LinkGlyph({ className = "h-3.5 w-3.5" }: { className?: string }) {
    return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" className={`shrink-0 ${className}`}>
            <path d="M8.5 11.5a3.5 3.5 0 0 0 5 0l2.5-2.5a3.5 3.5 0 0 0-5-5l-1 1" />
            <path d="M11.5 8.5a3.5 3.5 0 0 0-5 0L4 11a3.5 3.5 0 0 0 5 5l1-1" />
        </svg>
    );
}

export function LinkValue({
    url,
    sites,
    iconOnly = false,
}: {
    url: string;
    sites: LinkSite[];
    /** Only the site's icon (a crowded table cell); text when it has none. */
    iconOnly?: boolean;
}): JSX.Element {
    const { text, site } = linkLabel(url, sites);
    return (
        <button
            type="button"
            title={url}
            onClick={(e) => {
                e.stopPropagation();
                void window.api.openExternal(url);
            }}
            className="inline-flex min-w-0 max-w-full items-center gap-1 rounded text-left text-sky-300 hover:text-sky-200 hover:underline"
        >
            {site?.icon ? <SiteIcon site={site} /> : !iconOnly && null}
            {(!iconOnly || !site?.icon) && <span className="truncate">{text}</span>}
        </button>
    );
}
