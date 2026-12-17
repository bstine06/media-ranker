import type { DbTag, FileNo } from "@renderer/shared/types/types";
import { useEffect, useState } from "react";
import { useHistoryVersion } from "./useHistoryVersion";

// A file's firm noes (own and from its folder), for marking them in tag
// lists. Reread when the file's tags change (adding a tag settles a no,
// taking one off can make one) and after every undo/redo.

export function useFileNoes(fileId: number | null, tags: DbTag[]): FileNo[] {
    const [noes, setNoes] = useState<FileNo[]>([]);
    const historyVersion = useHistoryVersion();
    useEffect(() => {
        if (fileId == null) {
            setNoes([]);
            return;
        }
        let live = true;
        window.api
            .getFileNoes(fileId)
            .then((n) => {
                if (live) setNoes(n);
            })
            .catch(() => {});
        return () => {
            live = false;
        };
    }, [fileId, tags, historyVersion]);
    return noes;
}
