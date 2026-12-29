import type { MouseEvent } from "react";

const MIDDLE_MOUSE_BUTTON = 1;

type MiddleMouseEvent = {
    button: number;
    preventDefault: () => void;
};

/** Cancel the autoscroll or paste a middle-mouse press would start. */
export function preventMiddleMouseAutoscroll(event: MiddleMouseEvent): void {
    if (event.button === MIDDLE_MOUSE_BUTTON) event.preventDefault();
}

/** Runs `run` on a middle click, which then reaches no element around this one. */
export function runOnMiddleClick(
    event: MiddleMouseEvent & { stopPropagation: () => void },
    run: () => void,
): void {
    if (event.button !== MIDDLE_MOUSE_BUTTON) return;
    event.preventDefault();
    event.stopPropagation();
    run();
}

/** Whether a click asks for a background tab: Ctrl, or Cmd on a Mac, as in a browser. */
export function isBackgroundClick(event: { ctrlKey: boolean; metaKey: boolean }): boolean {
    return event.ctrlKey || event.metaKey;
}

/** A wheel click on the element opens in the background. */
export function wheelOpenProps(openInBackground: () => void) {
    return {
        onMouseDown: preventMiddleMouseAutoscroll,
        onAuxClick: (event: MouseEvent) => runOnMiddleClick(event, openInBackground),
    };
}

/**
 * The gestures of a control that opens a tab: a click shows the tab, a wheel click or Ctrl/Cmd+click
 * opens it in the background. Without `openInBackground` every click shows the tab.
 */
export function openControlProps(open: () => void, openInBackground?: () => void) {
    if (!openInBackground) return { onClick: () => open() };
    return {
        onClick: (event: MouseEvent) => (isBackgroundClick(event) ? openInBackground() : open()),
        ...wheelOpenProps(openInBackground),
    };
}
