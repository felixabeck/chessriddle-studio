import type { Chess, NormalMove, Role } from "chessops";
import { parseSquare } from "chessops";
import { makeFen } from "chessops/fen";
import { useState } from "react";

/**
 * Chessground drop → promotion modal when a pawn reaches the last rank → `play`. Pending is
 * scoped to `positionFen` so a new position discards the picker.
 */
export function usePromotionDrop({
    position,
    positionFen,
    canPlay,
    play,
    reset,
}: {
    position: Chess | null;
    positionFen: string | undefined;
    canPlay: boolean;
    play: (move: NormalMove) => void;
    reset: () => void;
}): {
    after: (orig: string, dest: string) => void;
    pendingMove: NormalMove | null;
    cancelMove: () => void;
    confirmMove: (promotion: Role) => void;
    clearPending: () => void;
} {
    const [pending, setPending] = useState<{ move: NormalMove; fen: string } | null>(null);
    if (pending && pending.fen !== positionFen) setPending(null);

    function after(orig: string, dest: string) {
        const from = parseSquare(orig);
        const to = parseSquare(dest);
        if (from === undefined || to === undefined || !canPlay || !position) {
            reset();
            return;
        }
        const move: NormalMove = { from, to };
        const turn = position.turn;
        if (
            position.board.get(from)?.role === "pawn" &&
            ((dest[1] === "8" && turn === "white") || (dest[1] === "1" && turn === "black"))
        ) {
            setPending({ move, fen: positionFen ?? makeFen(position.toSetup()) });
            return;
        }
        play(move);
    }

    return {
        after,
        pendingMove: pending && pending.fen === positionFen && canPlay ? pending.move : null,
        cancelMove: () => {
            setPending(null);
            reset();
        },
        confirmMove: (promotion) => {
            if (pending && pending.fen === positionFen) play({ ...pending.move, promotion });
        },
        clearPending: () => setPending(null),
    };
}
