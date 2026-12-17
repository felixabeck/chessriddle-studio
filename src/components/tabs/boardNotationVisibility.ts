import { createContext, useContext, useEffect } from "react";

/**
 * Hides or shows the notation area of a board that uses the shared `windowsState` layout. The
 * stored layout keeps the area and its size, and a resize while it is hidden is written back
 * around it. The analysis board's own arrangement ignores it. Outside a board layout it does
 * nothing.
 */
export const BoardNotationVisibilityContext = createContext<(hidden: boolean) => void>(
    () => undefined,
);

/** Hides the notation area while `hidden`, and shows it again when the board's view unmounts. */
export function useHiddenNotationArea(hidden: boolean) {
    const setNotationHidden = useContext(BoardNotationVisibilityContext);
    useEffect(() => {
        setNotationHidden(hidden);
    }, [hidden, setNotationHidden]);
    useEffect(() => () => setNotationHidden(false), [setNotationHidden]);
}
