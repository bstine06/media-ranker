import { useCallback } from "react";
import type { View } from "@renderer/shared/types/types";
import { UNSORTED, useFolders } from "@renderer/contexts/FolderContext";
import { usePass } from "@renderer/contexts/PassContext";
import type { FactAction } from "@renderer/lib/collectionFacts";

/** A fact's click: the collection (null: Unsorted) becomes the selection,
 *  then Compare, or Pass's lobby. */
export function useFactAction(setView: (v: View) => void): (action: FactAction, path: string | null) => void {
    const { setAllChecked } = useFolders();
    const { enterPass } = usePass();
    return useCallback(
        (action, path) => {
            setAllChecked([path ?? UNSORTED]);
            if (action === "compare") setView("compare");
            else {
                setView("pass");
                enterPass();
            }
        },
        [setAllChecked, enterPass, setView],
    );
}
