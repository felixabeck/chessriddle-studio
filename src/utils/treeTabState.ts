import type { FileMetadata } from "@/components/files/file";
import { documentStamp, type RepertoireDocument } from "@/state/repertoireDocument";
import { defaultTree, type TreeState } from "./treeReducer";

/**
 * The tree a tree tab shows for `document` (f-20261212-08): the merge of the file's games, named
 * after the file, in the repertoire's colour, stamped with the document's stamp. Without a tree
 * (a bound, differing starts) it is an empty tree at the standard position with no stamp; the
 * tab's gate then shows why.
 */
export async function treeTabState(
    document: Extract<RepertoireDocument, { status: "ready" }>,
    file: FileMetadata,
): Promise<TreeState> {
    const base = document.tree ? structuredClone(document.tree) : defaultTree();
    return {
        ...base,
        position: [],
        dirty: false,
        headers: {
            ...base.headers,
            event: file.name.replace(/\.pgn$/i, ""),
            orientation: document.color,
        },
        sourceStamp: document.tree ? await documentStamp(document) : null,
    };
}
