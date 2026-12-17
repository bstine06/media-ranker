// The Model's result for a tag (main/modelLearner.ts), in words: Tag
// Manager's eye on each row and the Model line in a tag's panel.

import type { TagSkill } from "@renderer/shared/types/types";

export const pct = (a: number): string => `${Math.round(a * 100)}%`;

/** What a tag without a result yet is short of. */
export function needs(k: TagSkill): string {
    const yes = Math.max(0, 5 - k.yes);
    const no = Math.max(0, 5 - k.no);
    if (yes || no) return [yes && `${yes} more yes`, no && `${no} more no`].filter(Boolean).join(", ");
    return "not sure yet";
}

/** The verdict word, as the row's eye and the panel say it. */
export const verdictText = (k: TagSkill): string =>
    k.verdict === "sees" ? "Can see it" : k.verdict === "cant" ? "Can't see it" : "Needs more answers";

/** The full result on one line (the eye's hover). */
export function skillSummary(k: TagSkill): string {
    const rest = k.verdict === "more" ? needs(k) : k.auc != null ? `${pct(k.auc)} right` : null;
    return rest ? `${verdictText(k)} · ${rest}` : verdictText(k);
}

export const RIGHT_HINT =
    "Shown a file with the tag and one without (from answers it wasn't learning from), how often it picks the one with the tag. 50% is a coin flip.";

export const CHECK_HINT =
    "Only an assessment: nothing waits for it. Learned from the tag's answers (tags and noes), then tested on answers it wasn't learning from. Tags with full coverage off are left out. A tag is checked again after 10 new answers (or a fifth more), or a new description. A description gives a tag a head start: with few answers the Model leans on the words, and less as answers come in. Files the Model hasn't read yet aren't counted.";
