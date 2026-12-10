import type { CollectionFacts } from "@renderer/shared/types/types";
import { formatFileSize } from "./media";

// The facts worked out from a collection's files, as the panel and the
// Collections table show them. Read-only; some lead somewhere (unseen files
// to Compare, the answered share to Pass).

export type FactAction = "compare" | "pass";

export interface FactDef {
    id: string;
    label: string;
    /** For sorting (null: none, sorts last). */
    value: (f: CollectionFacts) => number | null;
    text: (f: CollectionFacts) => string;
    action?: FactAction;
    title?: string;
}

const n = (x: number) => x.toLocaleString();
const ordinal = (k: number) => {
    const s = ["th", "st", "nd", "rd"];
    const v = k % 100;
    return `${k}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
};

export const FACTS: FactDef[] = [
    { id: "files", label: "Files", value: (f) => f.files, text: (f) => n(f.files) },
    { id: "photos", label: "Photos", value: (f) => f.photos, text: (f) => n(f.photos) },
    { id: "videos", label: "Videos", value: (f) => f.videos, text: (f) => n(f.videos) },
    { id: "gifs", label: "GIFs", value: (f) => f.gifs, text: (f) => n(f.gifs) },
    { id: "size", label: "Size", value: (f) => f.size, text: (f) => formatFileSize(f.size) },
    {
        id: "rank",
        label: "Average rank",
        value: (f) => f.averageRank,
        text: (f) => (f.averageRank == null ? "—" : `#${n(Math.round(f.averageRank))}`),
        title: "The average place of its compared files in the whole library",
    },
    {
        id: "place",
        label: "Place",
        value: (f) => f.place,
        text: (f) => (f.place == null ? "—" : `${ordinal(f.place)} of ${f.places}`),
        title: "Its place among collections, by average rank",
    },
    {
        id: "unseen",
        label: "Unseen",
        value: (f) => f.unseen,
        text: (f) => n(f.unseen),
        action: "compare",
        title: "Never compared · click: Compare with this collection selected",
    },
    { id: "rough", label: "Rough", value: (f) => f.rough, text: (f) => n(f.rough), title: "Compared, not settled yet" },
    { id: "settled", label: "Settled", value: (f) => f.settled, text: (f) => n(f.settled) },
    {
        id: "stamped",
        label: "Stamped",
        value: (f) => f.stamped,
        text: (f) => n(f.stamped),
        action: "compare",
        title: "Stamped and waiting for Compare · click: Compare with this collection selected",
    },
    {
        id: "answered",
        label: "Answered",
        value: (f) => f.answered,
        text: (f) => (f.answered == null ? "—" : `${Math.floor(f.answered * 100)}%`),
        action: "pass",
        title: "Of the full-coverage tags on its files, the share answered (yes or no) · click: Pass on this collection",
    },
];

export const factById = (id: string): FactDef | undefined => FACTS.find((f) => f.id === id);
