import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { focusedDocument } from "@/secondWindow/realm";

const COMMIT_EVENT = "studio-commit-field";

/**
 * Makes the field under the cursor store what is typed in it so far, and leaves the cursor there.
 * For a command that reads the game but may not leave it: Save, Save a copy, Print, and the end of
 * a tab, whose question about unsaved changes can be cancelled.
 */
export function commitFocusedField(): void {
    focusedDocument().activeElement?.dispatchEvent(new Event(COMMIT_EVENT));
}

/** For a field that stores its text only on exit: `commit` answers `commitFocusedField`. */
export function useFocusedFieldCommit(
    field: RefObject<HTMLElement | null>,
    commit: () => void,
): void {
    const latest = useRef(commit);
    useLayoutEffect(() => {
        latest.current = commit;
    });
    useEffect(() => {
        const element = field.current;
        if (!element) return;
        const listener = () => latest.current();
        element.addEventListener(COMMIT_EVENT, listener);
        return () => element.removeEventListener(COMMIT_EVENT, listener);
    }, [field]);
}
