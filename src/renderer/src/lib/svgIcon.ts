// A site's icon: SVG markup pasted or read from a file, made safe and drawn
// in currentColor (so it takes the text color around it).

const DROP_TAGS = new Set(["script", "foreignobject", "iframe", "object", "embed", "audio", "video", "style", "image"]);
const KEEP_PAINT = new Set(["none", "currentcolor", "transparent"]);

/** Clean SVG markup, or null when it isn't an SVG. Scripts, event
 *  handlers, outside links and embedded content are dropped; every fill
 *  and stroke color becomes currentColor; the size comes from the page. */
export function sanitizeSvg(markup: string): string | null {
    const doc = new DOMParser().parseFromString(markup.trim(), "image/svg+xml");
    const svg = doc.documentElement;
    if (!svg || svg.nodeName.toLowerCase() !== "svg" || doc.getElementsByTagName("parsererror").length > 0) return null;
    const walk = (el: Element) => {
        for (const child of [...el.children]) {
            if (DROP_TAGS.has(child.nodeName.toLowerCase())) child.remove();
            else walk(child);
        }
        for (const attr of [...el.attributes]) {
            const name = attr.name.toLowerCase();
            const value = attr.value.trim();
            if (name.startsWith("on") || name === "style") el.removeAttribute(attr.name);
            else if ((name === "href" || name === "xlink:href") && !value.startsWith("#")) el.removeAttribute(attr.name);
            else if ((name === "fill" || name === "stroke") && !KEEP_PAINT.has(value.toLowerCase()) && !value.startsWith("url(#")) {
                el.setAttribute(attr.name, "currentColor");
            } else if (name === "color" || name === "class") el.removeAttribute(attr.name);
        }
    };
    walk(svg);
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    if (!svg.hasAttribute("fill")) svg.setAttribute("fill", "currentColor");
    return new XMLSerializer().serializeToString(svg);
}
