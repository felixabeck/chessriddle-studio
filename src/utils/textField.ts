import { focusedDocument } from "@/secondWindow/realm";
import { pressedKey } from "@/utils/hotkeys";

/** Input types the user types text into. */
const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel", "password", "number"]);
/** Roles of custom widgets that take typed text or open a list from the keyboard. */
const TEXT_FIELD_ROLES = new Set(["textbox", "combobox", "searchbox"]);

function elementOf(target: EventTarget | null): Element | null {
    if (target instanceof Element) return target;
    return target instanceof Node ? target.parentElement : null;
}

/**
 * True when `target` sits in editable content: the nearest `contenteditable` ancestor with a
 * recognised value decides ("false" ends the search as not editable).
 */
export function isEditableContent(target: EventTarget | null): boolean {
    for (
        let editable = elementOf(target)?.closest("[contenteditable]");
        editable;
        editable = editable.parentElement?.closest("[contenteditable]")
    ) {
        const value = editable.getAttribute("contenteditable")?.toLowerCase();
        if (value === "false") return false;
        if (value === "" || value === "true" || value === "plaintext-only") return true;
    }
    return false;
}

/**
 * True for an element that keeps the keyboard for itself: a text-like `input`, a `textarea`, a
 * `select`, editable content, or a textbox/combobox/searchbox widget. Read-only and disabled fields
 * count too: their text can be marked. `boardFocus.ts` treats a Mantine `Select` apart.
 */
export function isTextField(target: EventTarget | null): boolean {
    const element = elementOf(target);
    if (!element) return false;
    if (element instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(element.type);
    if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
    if (isEditableContent(element)) return true;
    const role = element.getAttribute("role");
    return role !== null && TEXT_FIELD_ROLES.has(role);
}

/**
 * Takes the cursor out of a text field or editor of `target`, by default the document the user works
 * in. The field then stores its text as on any exit.
 */
export function leaveFocusedField(target: Document = focusedDocument()): void {
    const focused = target.activeElement;
    if (focused instanceof HTMLElement && isTextField(focused)) focused.blur();
}

/**
 * True for Ctrl/Cmd+V (without Alt) while focus and the event are outside a text field: the key
 * that pastes a picture into a picture intake, leaving a text paste into a field alone.
 */
export function isPictureShortcut(event: KeyboardEvent): boolean {
    if (event.altKey || !(event.ctrlKey || event.metaKey)) return false;
    if (pressedKey(event) !== "v") return false;
    return !isTextField(focusedDocument().activeElement) && !isTextField(event.target);
}
