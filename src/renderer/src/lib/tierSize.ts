import type { TierSize } from "@renderer/shared/types/types";

// The top / bottom size rows in Settings (Compare's Top / Bottom): a % of
// the library or a number of files, whichever was typed last; the other one
// follows. Each at most half the library (main/tiers.ts holds the same cap).

/** Both ways of saying a size, for a library of `n` files (null: unknown
 *  yet). The kept one as typed; files at most half the library. */
export function tierView(size: TierSize, n: number | null): { percent: number | null; files: number | null } {
    const half = n == null ? null : Math.floor(n / 2);
    if (size.unit === "percent") {
        return { percent: size.value, files: n == null ? null : Math.min(half!, Math.round((n * size.value) / 100)) };
    }
    return { percent: n ? (Math.min(size.value, half!) / n) * 100 : null, files: size.value };
}

/** What typing `text` into the % or files box makes it (null: not a size
 *  yet, e.g. empty or "0"). Held at 50% / half the library. */
export function typedTier(unit: TierSize["unit"], text: string, n: number | null): TierSize | null {
    const v = Number(text);
    if (text.trim() === "" || !Number.isFinite(v)) return null;
    if (unit === "percent") return v > 0 ? { unit, value: Math.min(50, v) } : null;
    if (v < 1) return null;
    const half = n == null ? null : Math.floor(n / 2);
    const whole = Math.round(v);
    return { unit, value: half != null && half >= 1 ? Math.min(half, whole) : whole };
}

/** A % for the box: one decimal at most. */
export const fmtPercent = (p: number): string => String(Math.round(p * 10) / 10);
