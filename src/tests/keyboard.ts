import { act } from "react";

export function focusedDialogButton(host: Element = document.body): {
    dialog: HTMLElement;
    button: HTMLButtonElement;
} {
    const dialog = document.createElement("section");
    dialog.setAttribute("aria-modal", "true");
    const button = document.createElement("button");
    dialog.append(button);
    host.append(dialog);
    act(() => button.focus());
    return { dialog, button };
}

export function dispatchEscape(
    target: EventTarget,
    init: Partial<KeyboardEventInit> = {},
): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
        ...init,
    });
    act(() => {
        target.dispatchEvent(event);
    });
    return event;
}

export function press(
    key: string,
    {
        shiftKey = false,
        ctrlKey = false,
        target = document,
    }: { shiftKey?: boolean; ctrlKey?: boolean; target?: EventTarget } = {},
) {
    const code = key.length === 1 ? `Key${key.toUpperCase()}` : key;
    const keydown = new KeyboardEvent("keydown", {
        key,
        code,
        shiftKey,
        ctrlKey,
        bubbles: true,
        cancelable: true,
    });
    act(() => {
        target.dispatchEvent(keydown);
        target.dispatchEvent(
            new KeyboardEvent("keyup", { key, code, shiftKey, ctrlKey, bubbles: true }),
        );
    });
    return keydown;
}

/** Presses a binding as the keymap stores it, e.g. "mod+shift+tab" or "ctrl+9". */
export function pressShortcut(keys: string, target: EventTarget = document.body): KeyboardEvent {
    const parts = keys.toLowerCase().split("+");
    const key = parts[parts.length - 1];
    const event = new KeyboardEvent("keydown", {
        key: key.length === 1 ? key : `${key[0].toUpperCase()}${key.slice(1)}`,
        ctrlKey: parts.includes("ctrl") || parts.includes("mod"),
        altKey: parts.includes("alt"),
        shiftKey: parts.includes("shift"),
        metaKey: parts.includes("meta"),
        bubbles: true,
        cancelable: true,
    });
    act(() => {
        target.dispatchEvent(event);
    });
    return event;
}
