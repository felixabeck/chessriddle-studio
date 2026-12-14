import { createContext } from "react";

/**
 * Hides or shows the notation area of a board that uses the shared `windowsState` layout. The
 * stored layout keeps the area and its size, and a resize while it is hidden is written back
 * around it. The analysis board's own arrangement ignores it. Outside a board layout it does
 * nothing.
 */
export const BoardNotationVisibilityContext = createContext<(hidden: boolean) => void>(
    () => undefined,
);
