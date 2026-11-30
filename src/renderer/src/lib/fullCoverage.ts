import type { DbTagWithCategory } from "@renderer/shared/types/types";

/** Meant for full coverage (every file should get an answer): on itself, and
 *  its category (if any) too. Other tags never come up on their own (random,
 *  a pass's suggestions) and don't count in coverage; they can always be
 *  picked. (Stored as `sweep`.) */
export function fullCoverage(t: DbTagWithCategory): boolean {
    return !!t.sweep && (!t.category || !!t.category.sweep);
}
