import type { DbTagWithCategory, FilterNode, TagCoverageRaw } from "@renderer/shared/types/types";
import { fullCoverage } from "./fullCoverage";

// What a pass suggests: the kinds of tag to work on (the lobby's
// cards, and what comes next in a suggested run), and a second tag to answer
// along with one. Always about unanswered files: the aim is every tag at 100%.

export type PassKind = "unanswered" | "almost" | "rare" | ModelKind;
/** The Model's runs: its doubts, or its suggestions (tags with the most to
 *  look at first, at the doubtLevel setting). */
export type ModelKind = "doubts" | "suggested";
export const isModelKind = (k: PassKind | null): k is ModelKind => k === "doubts" || k === "suggested";

const NAMES: Record<PassKind, string> = {
    unanswered: "Most unanswered",
    almost: "Almost done",
    rare: "Rare",
    doubts: "Doubts",
    suggested: "Suggestions",
};
/** The lobby's cards. (Rare isn't offered any more: a run saved from it
 *  still resumes.) */
export const KINDS: [PassKind, string][] = [
    ["unanswered", NAMES.unanswered],
    ["almost", NAMES.almost],
];
export const kindName = (k: PassKind): string => NAMES[k];

/** A tag's answers in a scope (and the library). */
export interface TagLeft {
    id: number;
    name: string;
    yes: number;
    no: number;
    /** Files in the scope. */
    files: number;
    left: number;
    libraryLeft: number;
    libraryYes: number;
    /** A Model run's next tag: its files to look at. */
    count?: number;
}

/** A tag's answers in a scope (and the library), any tag. */
export function leftOf(tag: { id: number; name: string }, here: TagCoverageRaw, library: TagCoverageRaw): TagLeft {
    const h = here.tags.find((t) => t.tagId === tag.id);
    const l = library.tags.find((t) => t.tagId === tag.id);
    return {
        id: tag.id,
        name: tag.name,
        yes: h?.yes ?? 0,
        no: h?.firmNo ?? 0,
        files: here.files,
        left: here.files - (h ? h.yes + h.firmNo : 0),
        libraryLeft: library.files - (l ? l.yes + l.firmNo : 0),
        libraryYes: l?.yes ?? 0,
    };
}

/** A Model kind's tags here with something at this level, most first. */
export async function modelTags(
    kind: ModelKind,
    scope: { folderPrefixes: string[] | null; filter: FilterNode | null },
    level: "strict" | "normal" | "loose",
): Promise<{ tagId: number; count: number }[]> {
    const rows = await (kind === "doubts" ? window.api.getDoubtTags : window.api.getSuggestTags)(
        scope.folderPrefixes,
        scope.filter,
    );
    return rows
        .map((r) => ({ tagId: r.tagId, count: r[level] }))
        .filter((r) => r.count > 0)
        .sort((a, b) => b.count - a.count);
}

/** (Only the tags meant for full coverage.) */
export function tagLefts(tags: Iterable<DbTagWithCategory>, here: TagCoverageRaw, library: TagCoverageRaw): TagLeft[] {
    const hereBy = new Map(here.tags.map((t) => [t.tagId, t]));
    const libraryBy = new Map(library.tags.map((t) => [t.tagId, t]));
    return [...tags].filter(fullCoverage).map((tag) => {
        const h = hereBy.get(tag.id);
        const l = libraryBy.get(tag.id);
        return {
            id: tag.id,
            name: tag.name,
            yes: h?.yes ?? 0,
            no: h?.firmNo ?? 0,
            files: here.files,
            left: here.files - (h ? h.yes + h.firmNo : 0),
            libraryLeft: library.files - (l ? l.yes + l.firmNo : 0),
            libraryYes: l?.yes ?? 0,
        };
    });
}

/** The kind's tags, the first one first. */
export function suggest(kind: PassKind, lefts: TagLeft[]): TagLeft[] {
    // (The Model's kinds come from modelTags.)
    if (isModelKind(kind)) return [];
    const open = lefts.filter((x) => x.left > 0);
    const by = (f: (a: TagLeft, b: TagLeft) => number) => (a: TagLeft, b: TagLeft) =>
        f(a, b) || a.name.localeCompare(b.name);
    if (kind === "unanswered") return open.sort(by((a, b) => b.left - a.left || b.libraryLeft - a.libraryLeft));
    // (Something's answered here: not a tag that's all to do.)
    if (kind === "almost") return open.filter((x) => x.left < x.files).sort(by((a, b) => a.left - b.left));
    // From one file: a new tag has none, and isn't rare.
    return open.filter((x) => x.libraryYes > 0).sort(by((a, b) => a.libraryYes - b.libraryYes || b.left - a.left));
}

/** Tags tried for a suggested pair, of each sort. */
const TRIES = 25;

/** A second tag worth answering along with this one: related (often on the
 *  same files), else of its category, when at least half the files it needs
 *  are ones this tag needs too (main: findPassPartner). */
export async function findPartner(
    scope: { folderPrefixes: string[] | null; filter: FilterNode | null },
    tagId: number,
    tagMap: Map<number, DbTagWithCategory>,
): Promise<{ tagId: number; shared: number } | null> {
    const meant = (id: number) => {
        const t = tagMap.get(id);
        return !!t && fullCoverage(t);
    };
    const related = (await window.api.getRelatedTags(tagId))
        .map((r) => r.id)
        .filter(meant)
        .slice(0, TRIES);
    const category = tagMap.get(tagId)?.category_id;
    const same =
        category == null
            ? []
            : [...tagMap.values()].filter((t) => t.category_id === category && meant(t.id) && !related.includes(t.id)).map((t) => t.id);
    return window.api.findPassPartner(scope.folderPrefixes, scope.filter, tagId, [...related, ...same.slice(0, TRIES)]);
}
