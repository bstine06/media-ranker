// Pass's multicards: how many of a round's files go on them (used by
// modelLearner's group job; apart so it can be tested without a process).

/** Of `files` unanswered files, how many of the least likely to have the
 *  tag go on multicards: half the share of noes among its answers (half
 *  noes: a quarter of the files; a tenth noes: a twentieth). A tag mostly
 *  answered yes gets few, one mostly answered no gets many. */
export function groupCount(files: number, yesAnswers: number, noAnswers: number): number {
    const answers = yesAnswers + noAnswers;
    if (files <= 0 || answers <= 0) return 0;
    return Math.floor((files * noAnswers) / answers / 2);
}
