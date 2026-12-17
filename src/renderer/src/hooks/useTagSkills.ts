import { useEffect, useMemo, useState } from "react";
import type { SkillsState, TagSkill } from "@renderer/shared/types/types";
import { useTags } from "@renderer/contexts/TagsContext";
import { fullCoverage } from "@renderer/lib/fullCoverage";

/** The Model's results by tag, kept up to date. While `active`, asks for
 *  the tags that need it to be checked (again when a description or full
 *  coverage changes, as those count in the checks). */
export function useTagSkills(active: boolean): {
    skills: SkillsState | null;
    byTag: Map<number, TagSkill>;
    checkAgain: (tagId: number) => void;
} {
    const { allTags } = useTags();
    const [skills, setSkills] = useState<SkillsState | null>(null);
    const inputs = allTags
        .map((t) => `${t.id}:${fullCoverage(t)}:${t.description ?? ""}:${t.description_off ?? 0}`)
        .join("|");
    useEffect(() => window.api.onModelSkills((s) => setSkills({ ...s, list: [...s.list] })), []);
    useEffect(() => {
        if (!active) return;
        let live = true;
        window.api
            .modelLearn()
            .then((s) => live && setSkills(s))
            .catch(() => {});
        return () => {
            live = false;
        };
    }, [active, inputs]);
    const byTag = useMemo(() => new Map((skills?.list ?? []).map((k) => [k.id, k])), [skills]);
    const checkAgain = (tagId: number) =>
        void window.api
            .modelLearn(true, tagId)
            .then((s) => setSkills({ ...s, list: [...s.list] }))
            .catch(() => {});
    return { skills, byTag, checkAgain };
}
