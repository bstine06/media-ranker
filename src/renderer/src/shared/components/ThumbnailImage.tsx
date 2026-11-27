// ─── ThumbnailImage ───────────────────────────────────────────────────────────
// A thumbnail known only by its content hash (folder pictures). Drawn turned
// with the edits (turn, crop) of the file it belongs to, kept up to date
// when they change (or are undone).

import { toThumbnailUrl } from "@renderer/lib/media";
import { TurnedImg } from "@renderer/lib/turn";
import { useEffect, useState } from "react";

export default function ThumbnailImage({
    contentHash,
    className,
}: {
    contentHash: string;
    className?: string;
}) {
    const [thumbUrl, setThumbUrl] = useState<string | null>(null);
    const [edits, setEdits] = useState<{ rotation: number; crop: string | null }>({ rotation: 0, crop: null });

    useEffect(() => {
        let live = true;
        window.api.getThumbnailPath(contentHash).then((absPath) => {
            if (live && absPath) setThumbUrl(toThumbnailUrl(absPath));
        });
        window.api.fileEditsByHash(contentHash).then((e) => {
            if (live) setEdits(e);
        });
        const off = window.api.onMediaUpdated(({ file }) => {
            if (file?.content_hash === contentHash) setEdits({ rotation: file.rotation, crop: file.crop });
        });
        return () => {
            live = false;
            off();
        };
    }, [contentHash]);

    if (!thumbUrl) {
        return (
            <div
                className={`flex items-center justify-center bg-neutral-800 text-neutral-600 text-xs ${className}`}
            >
                ?
            </div>
        );
    }
    return (
        <TurnedImg rotation={edits.rotation} crop={edits.crop} src={thumbUrl} alt="" className={`object-cover ${className}`} />
    );
}
