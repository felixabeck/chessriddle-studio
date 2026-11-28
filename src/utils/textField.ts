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
 * count too, so a Mantine `Select`'s read-only input keeps its focus.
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
