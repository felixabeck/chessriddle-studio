/** One playable continuation in a moves table: the table's section and the move's SAN. */
export type OpeningCandidate = { section: string; san: string };

/** A keyboard highlight on one candidate row, bound to the position it was shown at. */
export type OpeningHighlight = OpeningCandidate & { fen: string };

/** The card's keyboard state: the highlighted row and the move the user last went back from. */
export type OpeningKeyState = {
    highlight: OpeningHighlight | null;
    returnMove: string | null;
};

export const EMPTY_OPENING_KEY_STATE: OpeningKeyState = { highlight: null, returnMove: null };

/** The keys the Openings card navigates with. */
export const OPENING_NAVIGATION_KEYS = new Set([
    "ArrowLeft",
    "ArrowRight",
    "ArrowUp",
    "ArrowDown",
    "Enter",
    "Escape",
]);

/**
 * What a key press does. `ignore` leaves the key to the rest of the page; `none` takes the key
 * without changing anything (an arrow key that has nothing to do).
 */
export type OpeningKeyAction =
    | { kind: "ignore" }
    | { kind: "none" }
    | { kind: "back" }
    | { kind: "play"; san: string }
    | { kind: "highlight"; highlight: OpeningHighlight }
    | { kind: "clear" };

/**
 * The highlight that is shown: only while its position is the shown one and its row is among the
 * current candidates. `candidates` is null while a table is still loading.
 */
export function shownOpeningHighlight(
    state: OpeningKeyState,
    fen: string,
    candidates: readonly OpeningCandidate[] | null,
): OpeningHighlight | null {
    const { highlight } = state;
    if (highlight === null || highlight.fen !== fen || candidates === null) return null;
    return candidates.some(
        (candidate) => candidate.section === highlight.section && candidate.san === highlight.san,
    )
        ? highlight
        : null;
}

function startHighlight(
    state: OpeningKeyState,
    fen: string,
    candidates: readonly OpeningCandidate[],
): OpeningKeyAction {
    const start =
        candidates.find((candidate) => candidate.san === state.returnMove) ?? candidates[0];
    return { kind: "highlight", highlight: { ...start, fen } };
}

/**
 * The action for one key press on the Openings card. ← goes back (or clears a highlight), → plays
 * the only continuation or highlights a row, ↑/↓ move the highlight, Enter plays it and Esc clears
 * it. Arrow keys never return `ignore`, so a key pressed in the card never reaches the page.
 */
export function openingKeyAction(
    key: string,
    state: OpeningKeyState,
    fen: string,
    candidates: readonly OpeningCandidate[] | null,
    atStart: boolean,
): OpeningKeyAction {
    const highlight = shownOpeningHighlight(state, fen, candidates);
    switch (key) {
        case "ArrowLeft":
            if (highlight) return { kind: "clear" };
            return atStart ? { kind: "none" } : { kind: "back" };
        case "ArrowRight": {
            if (highlight) return { kind: "play", san: highlight.san };
            if (candidates === null) return { kind: "none" };
            const distinct = new Set(candidates.map((candidate) => candidate.san));
            if (distinct.size === 0) return { kind: "none" };
            if (distinct.size === 1) return { kind: "play", san: candidates[0].san };
            return startHighlight(state, fen, candidates);
        }
        case "ArrowUp":
        case "ArrowDown": {
            if (candidates === null || candidates.length === 0) return { kind: "none" };
            if (!highlight) return startHighlight(state, fen, candidates);
            const index = candidates.findIndex(
                (candidate) =>
                    candidate.section === highlight.section && candidate.san === highlight.san,
            );
            const next = Math.min(
                candidates.length - 1,
                Math.max(0, index + (key === "ArrowDown" ? 1 : -1)),
            );
            if (next === index) return { kind: "none" };
            return { kind: "highlight", highlight: { ...candidates[next], fen } };
        }
        case "Enter":
            return highlight ? { kind: "play", san: highlight.san } : { kind: "ignore" };
        case "Escape":
            return highlight ? { kind: "clear" } : { kind: "ignore" };
        default:
            return { kind: "ignore" };
    }
}
