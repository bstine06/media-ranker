import { describe, expect, it } from "vitest";
import { getDb, setTagDescription, setTagDescriptionOff, tagDescription, upsertTag } from "../src/main/db";
import type { DbTag } from "../src/main/db";
import { tagDescription as rendererRule } from "../src/renderer/src/lib/tagDescription";
import { newLibrary } from "./helpers";

// A tag's description for the Model: its own words, else its name; off:
// nothing, with the words kept.

const row = (id: number) => getDb().prepare(`SELECT * FROM tags WHERE id = ?`).get(id) as DbTag;

describe("a tag's description", () => {
    it("defaults to the name; written words win; off gives nothing and keeps the words", () => {
        newLibrary();
        const tag = upsertTag("beach");
        expect(tagDescription(row(tag.id))).toBe("beach");
        setTagDescription(tag.id, "a sandy beach with waves");
        expect(tagDescription(row(tag.id))).toBe("a sandy beach with waves");
        setTagDescriptionOff(tag.id, true);
        expect(tagDescription(row(tag.id))).toBeNull();
        expect(row(tag.id).description).toBe("a sandy beach with waves");
        setTagDescriptionOff(tag.id, false);
        expect(tagDescription(row(tag.id))).toBe("a sandy beach with waves");
        setTagDescription(tag.id, "   ");
        expect(tagDescription(row(tag.id))).toBe("beach");
    });

    it("the renderer reads it the same way", () => {
        for (const t of [
            { name: "beach" },
            { name: "beach", description: "waves" },
            { name: "beach", description: "  " },
            { name: "beach", description: "waves", description_off: 1 },
        ]) {
            expect(rendererRule(t)).toBe(tagDescription(t));
        }
    });
});
