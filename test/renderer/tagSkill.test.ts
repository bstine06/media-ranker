import { describe, expect, it } from "vitest";
import type { TagSkill } from "@renderer/shared/types/types";
import { needs, skillSummary } from "@renderer/lib/tagSkill";

// Tag Manager's eye hover and Model line: the Model's result in words.

const skill = (k: Partial<TagSkill>): TagSkill => ({ id: 1, yes: 10, no: 10, verdict: "sees", auc: 0.87, ...k });

describe("tag skill words", () => {
    it("says the verdict and how often it's right", () => {
        expect(skillSummary(skill({}))).toBe("Can see it · 87% right");
        expect(skillSummary(skill({ verdict: "cant", auc: 0.52 }))).toBe("Can't see it · 52% right");
    });

    it("says what a tag without a result is short of", () => {
        expect(needs(skill({ yes: 2, no: 5 }))).toBe("3 more yes");
        expect(needs(skill({ yes: 0, no: 3 }))).toBe("5 more yes, 2 more no");
        expect(skillSummary(skill({ verdict: "more", yes: 5, no: 5, auc: null }))).toBe("Needs more answers · not sure yet");
    });
});
