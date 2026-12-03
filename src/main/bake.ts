// Baking a file's edits into the file itself. Edits (the rotation setting,
// the crop, the format: see edit.ts) live in the library and are only drawn
// by the app; Bake writes them into the file, so other programs see them
// too, then resets them (the file now carries them).
//
// A turn alone is written losslessly where the format allows it: see
// turn.ts.
//
// The original goes to the undo holding folder (one undo puts it and the
// edits back); it reaches the Trash when its entry leaves the history.

import { unlink, rename, stat } from "fs/promises";
import { existsSync } from "fs";
import { basename, dirname, extname, join, relative } from "path";
import { getDb, type DbFile } from "./db";
import { holdingPath } from "./undo";
import { ensureDir, hashFile, generateSizedImage } from "./scanner";
import { replaceTrackedFile } from "./replaceFile";
import { keepPreviousVersion } from "./previousVersion";
import { editPlan, writeEdited, outputExt, sameFormat } from "./edit";

/** What a bake did, for its undo step. */
export type BakeResult =
    | { kind: "swap"; held: string }
    | { kind: "reformat"; held: string; oldAbs: string; newAbs: string };

/**
 * Bakes `file`'s edits (turn, crop, format: see edit.ts) into it: writes the
 * edited file, puts it in place (the original to the holding folder), and
 * resets the edits in the same database update (`runDb`, recorded by the
 * undo history). A new format puts it under the new extension.
 */
export async function bakeFile(
    rootPath: string,
    file: DbFile,
    ignoredPaths: Set<string>,
    runDb: (fn: () => void) => void,
): Promise<BakeResult> {
    const src = join(rootPath, file.path);
    const ext = extname(file.path).toLowerCase();
    const outExt = outputExt(file);
    const plan = await editPlan(file, src);
    if (!plan.ok) throw new Error(plan.reason);
    const tmpDir = join(rootPath, "_thumbnails");
    ensureDir(tmpDir);
    const same = sameFormat(ext, outExt);
    const tmp = join(tmpDir, `.baking-${file.id}-${Date.now()}${same ? ext : outExt}`);
    try {
        await writeEdited(file, src, tmp);
        if (file.media_type === "video") {
            await keepPreviousVersion(rootPath, src, file.content_hash);
        }
        const held = await holdingPath(basename(file.path));
        if (same) {
            // replaceTrackedFile resets the edits with the new content.
            await replaceTrackedFile(rootPath, file.path, tmp, ignoredPaths, { hold: held }, runDb);
            return { kind: "swap", held };
        }
        // A new format: the new file under the new extension, beside it.
        const dir = dirname(src);
        const stem = basename(file.path, extname(file.path));
        let newAbs = join(dir, stem + outExt);
        for (let n = 2; existsSync(newAbs); n++) newAbs = join(dir, `${stem} ${n}${outExt}`);
        const [hash, st] = await Promise.all([hashFile(tmp), stat(tmp)]);
        ignoredPaths.add(src);
        ignoredPaths.add(newAbs);
        try {
            await rename(src, held);
            await rename(tmp, newAbs);
        } finally {
            setTimeout(() => {
                ignoredPaths.delete(src);
                ignoredPaths.delete(newAbs);
            }, 1500);
        }
        const newRel = relative(rootPath, newAbs);
        await generateSizedImage(newAbs, join(tmpDir, `${hash}.jpg`), 400, file.media_type).catch(() => {});
        runDb(() => {
            getDb()
                .prepare(
                    `UPDATE files SET path = ?, filename = ?, content_hash = ?, mtime = ?, size = ?,
                     rotation = 0, crop = NULL, format = NULL WHERE id = ?`,
                )
                .run(newRel, basename(newAbs), hash, st.mtimeMs, st.size, file.id);
        });
        return { kind: "reformat", held, oldAbs: src, newAbs };
    } finally {
        await unlink(tmp).catch(() => {});
    }
}
