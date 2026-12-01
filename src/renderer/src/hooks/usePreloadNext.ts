import { useEffect, useRef } from "react";
import type { DbFile } from "@renderer/shared/types/types";
import { dropPreload, isImageReady, preloadImage } from "@renderer/lib/imageCache";
import { toMediaUrl } from "@renderer/lib/media";

/** After a step, the file on screen goes first. */
const WAIT_MS = 250;

/** The file view's next picture, the way it's being stepped through, loaded
 *  ahead. `index`: the one on screen (null: closed). */
export function usePreloadNext(files: DbFile[], index: number | null, rootPath: string | null): void {
    const last = useRef<{ index: number | null; dir: 1 | -1 }>({ index: null, dir: 1 });
    if (last.current.index !== index) {
        const was = last.current.index;
        last.current = { index, dir: was !== null && index !== null && index < was ? -1 : 1 };
    }
    const file = index === null ? undefined : files[index + last.current.dir];
    const url = file && rootPath && file.media_type !== "video" ? toMediaUrl(rootPath, file.path, file.content_hash) : null;
    useEffect(() => {
        if (!url || isImageReady(url)) return;
        const t = setTimeout(() => void preloadImage(url), WAIT_MS);
        return () => {
            clearTimeout(t);
            dropPreload(url);
        };
    }, [url]);
}
