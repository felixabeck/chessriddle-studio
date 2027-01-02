import type { Api } from "@lichess-org/chessground/api";

/** The part of a board that says whether one of its pieces is on its way. */
type MovingBoard = { state: { animation: Pick<Api["state"]["animation"], "current"> } };

/**
 * How long work may wait for a landing. A window that draws no frames never finishes a movement,
 * and what waits must still be shown. It exceeds the slowest movement of a busy window.
 */
export const MAX_LANDING_WAIT_MS = 1_000;

const boards = new Set<MovingBoard>();

/** Lets `afterLanding` see this board's movements until the returned function is called. */
export function trackPieceMovement(board: MovingBoard): () => void {
    boards.add(board);
    return () => void boards.delete(board);
}

/** Whether a piece is moving on any board. */
export function pieceIsMoving(): boolean {
    for (const board of boards) if (board.state.animation.current) return true;
    return false;
}

/**
 * Runs `work` once no piece is moving and the landing itself has been drawn, so that heavy work
 * cannot hold a piece up on its way. A movement's length says nothing about when it ends: its
 * clock starts with the first frame the window draws, which a busy window draws late. Returns the
 * cancellation.
 */
export function afterLanding(work: () => void): () => void {
    let frame = 0;
    let painted = 0;
    const cancel = () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(painted);
        window.clearTimeout(limit);
    };
    const run = () => {
        cancel();
        work();
    };
    const look = () => {
        // A frame draws after its callbacks, so the work waits for the task behind the landing frame.
        if (pieceIsMoving()) frame = requestAnimationFrame(look);
        else painted = window.setTimeout(run, 0);
    };
    const limit = window.setTimeout(run, MAX_LANDING_WAIT_MS);
    frame = requestAnimationFrame(look);
    return cancel;
}
