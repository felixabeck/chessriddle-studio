import type { FocusEvent } from "react";

/**
 * A focus handler that opens a preview when the keyboard brought the focus. A click focuses too,
 * and a window that becomes active again returns the focus; neither may open a board by itself.
 */
export function onKeyboardFocus(open: () => void) {
    return (event: FocusEvent<HTMLElement>) => {
        if (event.target.matches(":focus-visible")) open();
    };
}
