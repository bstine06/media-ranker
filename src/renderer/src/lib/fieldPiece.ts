import type { CollectionField, FieldNode, LinkSite } from "@renderer/shared/types/types";
import { describeDateRange, linkLabel } from "./collectionValues";

/** A field piece in words: the field's name and what it matches ("Broke
 *  ground 2015–2018", "Source @someone", "Place has tokyo"). `site`: a
 *  site to draw the icon of. `broken`: the field (or site) is gone. */
export function describeFieldPiece(
    node: FieldNode,
    fields: CollectionField[],
    sites: LinkSite[],
): { field: string; text: string; site: LinkSite | null; broken: boolean } {
    const field = fields.find((f) => f.id === node.field);
    const name = field?.name ?? "deleted field";
    if (node.by === "date") return { field: name, text: describeDateRange(node.min ?? null, node.max ?? null), site: null, broken: !field };
    if (node.by === "site") {
        const site = sites.find((s) => s.id === node.site) ?? null;
        return { field: name, text: site?.name ?? "deleted site", site, broken: !field || !site };
    }
    if (node.by === "value") {
        const { text, site } = field?.type === "link" ? linkLabel(node.text ?? "", sites) : { text: node.text ?? "", site: null };
        return { field: name, text, site, broken: !field };
    }
    return { field: name, text: `has "${node.text ?? ""}"`, site: null, broken: !field };
}
