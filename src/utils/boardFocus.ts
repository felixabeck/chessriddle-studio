import { BOARD_TAB_PANEL_SELECTOR } from "@/components/tabs/boardTabDom";
import { BOARD_FOCUS_TARGET_SELECTOR } from "@/utils/keyboardOwnership";
import { isTextField } from "@/utils/textField";
import { focusedDocument } from "@/secondWindow/realm";

/**
 * Keyboard focus belongs to the shown workspace board unless the user navigates by the Tab key.
 *
 * A pointer click focuses the clicked control, and a focused Mantine tab, slider or workspace tab
 * then swallows the arrow keys. After every pointer gesture, every focus change and every board
 * mount, focus that sits on such a control moves to the board, whose keys reach the document's
 * hotkeys. Text fields, dialogs, open popups and marked text keep their focus; a select whose
 * list is closed does not.
 */

/** Focus inside these keeps its keyboard: menus, lists, dialogs and Mantine dropdowns. */
const OPEN_POPUP_SELECTOR = [
    '[aria-modal="true"]',
    '[role="menu"]',
    '[role="listbox"]',
    '[role="dialog"]',
    ".mantine-Popover-dropdown",
    ".mantine-Menu-dropdown",
    ".mantine-Combobox-dropdown",
].join(", ");
/** A trigger whose popup is open keeps focus; an expanded accordion control does not. */
const EXPANDED_POPUP_TRIGGER_SELECTOR =
    '[aria-haspopup]:not([aria-haspopup="false"])[aria-expanded="true"]';

/** A Mantine `Select`: a text field nobody types into, with a list that opens from it. */
const SELECT_SELECTOR = 'input[readonly][aria-haspopup="listbox"]';
/**
 * Mantine sets no `aria-expanded` here, and `aria-controls` only once the list has mounted, which
 * may be after the check. `data-expanded` comes with the click.
 */
const CLOSED_SELECT_SELECTOR = `${SELECT_SELECTOR}:not([data-expanded="true"])`;

let focusNavigation = false;
let pointerDown = false;
let pendingCheck: number | null = null;

/** True after a Tab or keyboard activation, until the next pointer press. */
export function isFocusNavigationMode(): boolean {
    return focusNavigation;
}

/** The board container of the shown workspace tab, if that tab has one. */
export function shownBoardFocusTarget(): HTMLElement | null {
    return document.querySelector<HTMLElement>(
        `${BOARD_TAB_PANEL_SELECTOR} ${BOARD_FOCUS_TARGET_SELECTOR}`,
    );
}

function isPageRoot(element: Element): boolean {
    const page = element.ownerDocument;
    return element === page.body || element === page.documentElement;
}

/**
 * Whether the user has marked text that focus on `active` belongs to: focus on the page root, on
 * an element containing the marked range, or on one the range covers (a drag that began on an
 * inline button in the marked text). Focusing the board would collapse the range, so the marked
 * text could not be copied.
 */
function holdsMarkedText(active: Element | null): boolean {
    const selection = (active?.ownerDocument ?? document).getSelection();
    if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return false;
    if (active === null || isPageRoot(active)) return true;
    const range = selection.getRangeAt(0);
    return active.contains(range.commonAncestorContainer) || range.intersectsNode(active);
}

/** Whether focus on `active` should move to `board`. */
export function shouldReturnFocusToBoard(active: Element | null, board: Element): boolean {
    if (holdsMarkedText(active)) return false;
    if (active === null || isPageRoot(active)) {
        // Focus on the page root while a modal dialog is shown fell out of it (a click on its
        // non-focusable content); the dialog keeps the keyboard. A dialog that is closing and
        // leaves focus on the body needs no move: keys on the body reach the move hotkeys.
        return document.querySelector('[aria-modal="true"]') === null;
    }
    if (board.contains(active)) return false;
    if (active.closest(OPEN_POPUP_SELECTOR)) return false;
    // A choice was made, or the list was closed without one: nothing is left to type or walk.
    if (active.matches(CLOSED_SELECT_SELECTOR)) return true;
    if (isTextField(active)) return false;
    return !active.matches(EXPANDED_POPUP_TRIGGER_SELECTOR);
}

/** The check itself. Returns what holds the keyboard after a move, null if the focus stayed. */
function returnFocusToBoard(): Element | null {
    pendingCheck = null;
    if (focusNavigation || pointerDown) return null;
    const board = shownBoardFocusTarget();
    const page = focusedDocument();
    const active = page.activeElement;
    if (!board || !shouldReturnFocusToBoard(active, board)) return null;
    // The second window has no board to take the focus. Keys on its page root reach the same
    // hotkeys, and a focused control there would swallow them.
    if (page === board.ownerDocument) board.focus({ preventScroll: true });
    else if (active && !isPageRoot(active)) (active as HTMLElement).blur();
    return page.activeElement === active ? null : page.activeElement;
}

/**
 * Checks focus after the current task, so a click's handlers, React's commit and Mantine's own
 * focus moves have run. A check while a pointer is pressed waits for that pointer's release.
 */
export function scheduleBoardFocusCheck(): void {
    if (pendingCheck !== null) return;
    pendingCheck = window.setTimeout(returnFocusToBoard, 0);
}

/**
 * A key can arrive before the pending check has run, with the clicked control as its target. The
 * check then runs first, and the rest of the dispatch (React and the hotkeys) reads the element
 * that now has the focus as the key's target, as if the key had come after the check. The one
 * browser default that would still act on the clicked control is prevented.
 */
function runPendingCheckAndRetarget(event: KeyboardEvent): void {
    if (pendingCheck === null) return;
    window.clearTimeout(pendingCheck);
    const clicked = event.target;
    const focused = returnFocusToBoard();
    if (!focused) return;
    Object.defineProperty(event, "target", { configurable: true, value: focused });
    // Enter and Space act on the focused element, but the browser walks a radio group from the
    // radio that got the arrow key, wherever the focus is by then.
    const isRadio = clicked instanceof HTMLInputElement && clicked.type === "radio";
    if (isRadio && event.key.startsWith("Arrow")) event.preventDefault();
}

function isKeyboardActivation(event: KeyboardEvent): boolean {
    if (event.key !== "Enter" && event.key !== " ") return false;
    const target = event.target;
    if (!(target instanceof Element) || isPageRoot(target)) return false;
    if (target.closest(BOARD_FOCUS_TARGET_SELECTOR)) return false;
    return !isTextField(target);
}

/**
 * Installs the window listeners for the app's lifetime. Capture phase, so a widget's
 * stopPropagation cannot hide a pointer press or a Tab. Returns the cleanup.
 */
export function installBoardFocusReturn(): () => void {
    const onKeyDown = (event: KeyboardEvent) => {
        // Tab walks on from the clicked control.
        if (event.key !== "Tab") runPendingCheckAndRetarget(event);
        if (event.key === "Tab" || isKeyboardActivation(event)) focusNavigation = true;
        // A key may close the list that a click opened, and the focus does not move then.
        else if (event.target instanceof Element && event.target.matches(SELECT_SELECTOR))
            scheduleBoardFocusCheck();
    };
    const onPointerDown = () => {
        focusNavigation = false;
        pointerDown = true;
    };
    const onPointerEnd = () => {
        pointerDown = false;
        scheduleBoardFocusCheck();
    };
    // A titlebar drag or a lost window can end a press without pointerup. Element blurs reach
    // this capture listener too; only the window's own blur has no node as its target.
    const onWindowBlur = (event: FocusEvent) => {
        if (!(event.target instanceof Node)) onPointerEnd();
    };
    const listeners = [
        ["keydown", onKeyDown],
        ["pointerdown", onPointerDown],
        ["pointerup", onPointerEnd],
        ["pointercancel", onPointerEnd],
        ["focusin", scheduleBoardFocusCheck],
        ["blur", onWindowBlur],
    ] as const;
    for (const [type, listener] of listeners) {
        window.addEventListener(type, listener as EventListener, true);
    }
    return () => {
        for (const [type, listener] of listeners) {
            window.removeEventListener(type, listener as EventListener, true);
        }
        if (pendingCheck !== null) window.clearTimeout(pendingCheck);
        pendingCheck = null;
        focusNavigation = false;
        pointerDown = false;
    };
}
