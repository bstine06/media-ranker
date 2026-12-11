// Pass's multi cards: where "sure it's a no" starts for a tag (used by
// modelLearner's group job; apart so it can be tested without a process).

/** The highest score below which a file is a yes about `wrong` of the
 *  time, from tested scores (see group). -Infinity: nowhere is that sure. */
export function noCutoff(yesScores: number[], noScores: number[], wrong: number): number {
    const share = yesScores.length / (yesScores.length + noScores.length);
    const ys = [...yesScores].sort((a, b) => a - b);
    const ns = [...noScores].sort((a, b) => a - b);
    let cut = -Infinity;
    for (let i = 0; i < ns.length; i++) {
        const t = ns[i];
        // Below t (and t itself): tested noes and yeses.
        const noBelow = i + 1;
        let yesBelow = 0;
        while (yesBelow < ys.length && ys[yesBelow] <= t) yesBelow++;
        const fy = (yesBelow + 0.5) / (ys.length + 1);
        const fn = noBelow / ns.length;
        const err = (share * fy) / (share * fy + (1 - share) * fn);
        if (err <= wrong) cut = (t + (ns[i + 1] ?? t)) / 2;
    }
    return cut;
}
