import type { CollectionField } from "@renderer/shared/types/types";
import { linkLabel, type SiteRule } from "./collectionValues";

/** What a collection sorts by for a field: its value, or for several
 *  values the earliest date / the first value. null: none (sorts last).
 *  Links sort as they show when sites are given. */
export function sortValue(field: Pick<CollectionField, "type" | "multi">, values: string[], sites?: SiteRule[]): string | null {
    if (values.length === 0) return null;
    if (field.type === "date") return field.multi ? [...values].sort()[0] : values[0];
    if (field.type === "link" && sites) return linkLabel(values[0], sites).text.toLowerCase();
    return values[0].toLowerCase();
}
