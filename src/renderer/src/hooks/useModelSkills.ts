import { useEffect, useState } from "react";
import type { SkillsState } from "@renderer/shared/types/types";

/** The Model's tag checks as they stand (main/model.ts), kept up to date;
 *  reading them starts none. */
export function useModelSkills(): SkillsState | null {
    const [skills, setSkills] = useState<SkillsState | null>(null);
    useEffect(() => {
        let live = true;
        window.api
            .modelSkillsState()
            .then((s) => live && setSkills(s))
            .catch(() => {});
        const off = window.api.onModelSkills((s) => live && setSkills(s));
        return () => {
            live = false;
            off();
        };
    }, []);
    return skills;
}
