import type { RepertoireDocument } from "@/state/repertoireDocument";
import type { GameHeaders } from "@/utils/treeReducer";

/**
 * PGN tag that pauses a repertoire chapter's training: `[Training "paused"]`. Native writes it
 * (`set_training_paused` in pgn.rs) and reads it by the same rule.
 */
const TRAINING_TAG = "Training";
const TRAINING_PAUSED = "paused";

/** Whether a chapter's headers pause its training: the value trimmed, ignoring case. */
export function isTrainingPaused(headers: Pick<GameHeaders, "other">): boolean {
    return headers.other?.[TRAINING_TAG]?.trim().toLowerCase() === TRAINING_PAUSED;
}

/**
 * Whether a repertoire file's training is paused: `all` when it has chapters and every one is
 * paused, `none` when no chapter is, `unknown` when a chapter's tag could not be read (the
 * document is not ready, stopped at a bound, or holds a game it could not read).
 */
export type FilePauseState = "none" | "partly" | "all" | "unknown";

export function filePauseState(document: RepertoireDocument | null | undefined): FilePauseState {
    if (document?.status !== "ready" || !document.complete) return "unknown";
    let paused = 0;
    for (const game of document.games) {
        if (!game.tree) return "unknown";
        if (game.trainingPaused) paused++;
    }
    if (paused === 0) return "none";
    return paused === document.games.length ? "all" : "partly";
}
