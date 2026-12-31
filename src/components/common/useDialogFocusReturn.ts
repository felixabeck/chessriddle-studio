import { setFocusDocument } from "@mantine/hooks";
import { type RefCallback, type RefObject, useCallback, useEffect, useRef } from "react";
import { focusedDocument } from "@/secondWindow/realm";

// Mantine's menus note and return the focus themselves, in the window the player works in.
setFocusDocument(focusedDocument);

/** One opening of a dialog. */
type DialogOpening = {
    open: boolean;
    /** What had the keyboard before; null when that was the page itself. */
    opener: { element: HTMLElement; dialog: DialogOpening | null } | null;
};

/**
 * The delay of Mantine's own focus return. The key press that closes a dialog ends first: with the
 * focus back at once, an Enter in a field would also press the button that opened the dialog.
 */
const FOCUS_RETURN_DELAY_MS = 10;

const openingOfRoot = new WeakMap<Element, RefObject<DialogOpening | null>>();

function enclosingDialog(element: Element): DialogOpening | null {
    for (let node: Element | null = element; node; node = node.parentElement) {
        const opening = openingOfRoot.get(node)?.current;
        if (opening) return opening;
    }
    return null;
}

/** A menu closes with the choice: its button stands for an entry, through every submenu. */
function outsideMenus(element: Element): Element {
    let result = element;
    for (
        let menu = element.closest('[role="menu"]');
        menu;
        menu = result.closest('[role="menu"]')
    ) {
        const button = menu.ownerDocument.getElementById(
            menu.getAttribute("aria-labelledby") ?? "",
        );
        if (!button || menu.contains(button)) break;
        result = button;
    }
    return result;
}

function isPageRoot(element: Element): boolean {
    const page = element.ownerDocument;
    return element === page.body || element === page.documentElement;
}

function currentOpener(): DialogOpening["opener"] {
    const active = focusedDocument().activeElement;
    if (!(active instanceof HTMLElement) || isPageRoot(active)) return null;
    const element = outsideMenus(active) as HTMLElement;
    return { element, dialog: enclosingDialog(element) };
}

function returnFocus(closed: DialogOpening): void {
    if (closed.open) return;
    let { opener } = closed;
    // The dialog this one was opened from can have closed with it or before it.
    while (opener?.dialog && !opener.dialog.open) opener = opener.dialog.opener;
    if (!opener?.element.isConnected) return;
    const active = opener.element.ownerDocument.activeElement;
    // Whatever took the focus since, such as the next dialog, keeps it. A closed dialog still
    // holds it while it fades out.
    const free = !active || isPageRoot(active) || enclosingDialog(active)?.open === false;
    if (free) opener.element.focus({ preventScroll: true });
}

/**
 * Gives the keyboard back to where it was before a dialog opened, also when the dialog is mounted
 * already open or unmounted while open. Returns the ref for the dialog's root element.
 */
export function useDialogFocusReturn(opened: boolean): RefCallback<HTMLElement> {
    const opening = useRef<DialogOpening | null>(null);
    // Noted while rendering: in the commit, a field with `autoFocus` takes the focus and a menu
    // the dialog was chosen from goes away.
    if (opened && !opening.current?.open) {
        opening.current = { open: true, opener: currentOpener() };
    }

    useEffect(() => {
        const current = opening.current;
        if (!opened || !current) return;
        current.open = true;
        return () => {
            current.open = false;
            window.setTimeout(() => returnFocus(current), FOCUS_RETURN_DELAY_MS);
        };
    }, [opened]);

    return useCallback((root) => {
        if (root) openingOfRoot.set(root, opening);
    }, []);
}
