import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import { logFailureSafely, safeFailureContext } from "@/platform/errors";
import { tauri, type NativeReadOptions } from "@/platform/tauri";
import { decodePgnTagValue, fideNamesOf, parsePGN } from "./chess";
import { databaseHandleKey } from "./db";
import { parseScoresheetPhotosTag, SCORESHEET_PHOTOS_TAG } from "./scoresheet";
import { applyGameEndLoadDefault, type FideNames, type TreeState } from "./treeReducer";

/** Seed only the initial view. A remembered choice always wins and no edit is made. */
export async function seedDatabaseOrientation(
    tree: TreeState,
    database: DatabaseHandle,
    gameId: number,
    options?: NativeReadOptions,
) {
    if (tree.headers.orientation || options?.signal?.aborted) return tree;
    try {
        const orientation = await tauri.inferGameOrientation(database, gameId);
        if (orientation && !options?.signal?.aborted) tree.headers.orientation = orientation;
    } catch (cause) {
        const primaryFailure = safeFailureContext(cause);
        const item = `database ${databaseHandleKey(database)}, game ${gameId}`;
        await logFailureSafely(
            `Database orientation inference failed for ${item}: ${primaryFailure.message}`,
            { operation: "inferGameOrientation", item, primaryFailure },
            "Database orientation inference logging failed",
        );
    }
    return tree;
}

export function databaseGameHeaders(game: NormalizedGame) {
    // Event and Site retain PGN escapes in the database. Tree headers contain decoded text.
    const { scoresheet_photos, annotator, white_fide_id, black_fide_id, ...rest } = game;
    const headers: typeof rest & { other?: Record<string, string>; fide_names?: FideNames } = {
        ...rest,
        event: decodePgnTagValue(game.event),
        site: decodePgnTagValue(game.site),
    };
    // The tree keeps tags it does not model in `other`, which a save writes back.
    if (annotator) headers.other = { Annotator: annotator };
    if (white_fide_id) headers.other = { ...headers.other, WhiteFideId: String(white_fide_id) };
    if (black_fide_id) headers.other = { ...headers.other, BlackFideId: String(black_fide_id) };
    const fideNames = fideNamesOf(rest, headers.other ?? {});
    if (fideNames) headers.fide_names = fideNames;
    if (
        typeof scoresheet_photos === "string" &&
        parseScoresheetPhotosTag(scoresheet_photos) !== null
    ) {
        headers.other = { ...headers.other, [SCORESHEET_PHOTOS_TAG]: scoresheet_photos };
    }
    return headers;
}

/** Convert a row using its own starting position, headers and row stamp. */
export async function databaseGameToTree(
    game: NormalizedGame,
    database?: DatabaseHandle,
    options?: NativeReadOptions,
) {
    const tree = await parsePGN(game.moves, game.fen, options);
    tree.headers = databaseGameHeaders(game);
    applyGameEndLoadDefault(tree);
    tree.sourceStamp = game.stamp ?? null;
    return database ? seedDatabaseOrientation(tree, database, game.id, options) : tree;
}
