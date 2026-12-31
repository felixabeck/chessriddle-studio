import type { HotkeyItem } from "@/hooks/useHotkeys";
import { openDocuments } from "@/secondWindow/realm";
import { pressedKey } from "@/utils/hotkeys";

/**
 * The event target decides keyboard ownership: a target inside an aria-modal dialog
 * belongs to that dialog, while a focused element outside every dialog keeps its keyboard.
 * A document/body/html target (focus outside every surface) belongs to the topmost open dialog.
 * Shortcuts outside the owner are suspended, while a surface inside it keeps working.
 */
export function keyboardOwner(event: KeyboardEvent): Element | null {
    const target = event.target;
    if (target instanceof Element) {
        const dialog = target.closest('[aria-modal="true"]');
        if (dialog) return dialog;
        const page = target.ownerDocument;
        if (target !== page.body && target !== page.documentElement) return null;
    }

    // An open dialog keeps the keyboard from both windows, its own window's dialog first.
    const pages = openDocuments();
    if (target instanceof Element) {
        const own = target.ownerDocument;
        pages.sort((a, b) => Number(b === own) - Number(a === own));
    }
    for (const page of pages) {
        const dialogs = page.querySelectorAll('[aria-modal="true"]');
        if (dialogs.length > 0) return dialogs.item(dialogs.length - 1);
    }
    return null;
}

export function isKeyboardOwnedElsewhere(event: KeyboardEvent, surface: Element | null): boolean {
    const owner = keyboardOwner(event);
    return owner !== null && (surface === null || !owner.contains(surface));
}

/** keyCode an IME reports while a composition is active. */
const IME_PROCESS_KEY_CODE = 229;

/** True for an Escape press that is not part of an IME composition. */
export function isPlainEscape(event: KeyboardEvent): boolean {
    return event.key === "Escape" && !event.isComposing && event.keyCode !== IME_PROCESS_KEY_CODE;
}

const ARROW_KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const;
/** Widgets that act on these keys themselves when the event target is inside them, so a document hotkey must not act on the same press. role="listbox" is deliberately omitted because VariationChooserCard's listbox is driven by MoveControls' arrow hotkeys. */
const KEY_HANDLING_WIDGETS: {
    selector: string;
    keys: readonly string[];
    /** The widget leaves these keys to the app while Ctrl, Alt or Meta is held, but not Shift. */
    unmodifiedOnly?: boolean;
}[] = [
    // Mantine Slider / RangeSlider thumbs
    { selector: '[role="slider"]', keys: [...ARROW_KEYS, "Home", "End"] },
    // an evaluation puzzle's answer bar (EvaluationBar.tsx) also moves by a whole pawn
    { selector: "[data-evaluation-slider]", keys: ["PageUp", "PageDown"] },
    // the Coach dock's width handle (CoachDock.tsx)
    { selector: '[role="separator"]', keys: ["ArrowLeft", "ArrowRight"] },
    // a named position's drag grip (NamedPositionList.tsx): Space lifts and drops, the arrows
    // move, Escape cancels
    { selector: "[data-named-position-grip]", keys: [...ARROW_KEYS, " ", "Escape"] },
    // a radio card (Mantine Radio.Card, e.g. the Endgames family cards): the arrows move the choice
    { selector: '[role="radio"]', keys: ARROW_KEYS },
    // an open menu (Mantine Menu): the arrows, Home and End walk its rows, Enter and Space choose one
    { selector: '[role="menu"]', keys: [...ARROW_KEYS, "Home", "End", "Enter", " "] },
    // a Library row (DirectoryTree.tsx): the arrows, Home and End walk the tree, Enter and Space
    // open or select, M moves the entry
    {
        selector: '[role="treeitem"]',
        keys: [...ARROW_KEYS, "Home", "End", "Enter", " ", "m"],
        unmodifiedOnly: true,
    },
];

/** True when the event target is inside a widget that handles this key itself (keydown targets the focused element). */
export function isKeyHandledByFocusedWidget(event: KeyboardEvent): boolean {
    const target = event.target;
    if (!(target instanceof Element)) return false;
    const modified = event.ctrlKey || event.altKey || event.metaKey;
    // Letters are listed under the name a shortcut gives them, the other keys under `event.key`.
    const pressed = pressedKey(event);
    return KEY_HANDLING_WIDGETS.some(
        (widget) =>
            target.closest(widget.selector) !== null &&
            (widget.keys.includes(event.key) ||
                (pressed !== null && widget.keys.includes(pressed))) &&
            !(modified && widget.unmodifiedOnly),
    );
}

/**
 * Enter on a button or link, or Space on a button, reached with the keyboard is that control's own
 * press. A control that was only clicked can keep the focus too, and there the key still belongs to
 * the board. With Ctrl, Alt or Meta held the press is a shortcut.
 */
export function pressesFocusedControl(event: KeyboardEvent): boolean {
    const { key, target } = event;
    if (event.ctrlKey || event.altKey || event.metaKey) return false;
    const selector = key === "Enter" ? "a, button" : key === " " ? "button" : null;
    return (
        selector !== null &&
        target instanceof Element &&
        (target.closest(selector)?.matches(":focus-visible") ?? false)
    );
}

/** Hotkey filter: true when an open dialog owns the key (relative to `surface`) or when the event target is inside a widget that handles this key itself (independent of `surface`). */
export function isHotkeySuppressed(event: KeyboardEvent, surface: Element | null): boolean {
    return isKeyboardOwnedElsewhere(event, surface) || isKeyHandledByFocusedWidget(event);
}

/** `useHotkeys` options for a surface that is never rendered inside a dialog: keys owned by an open dialog and keys a focused widget handles itself are ignored (not fired, not prevented, not stopped). */
export const backgroundHotkeyOptions = {
    ignoreEventWhen: (event: KeyboardEvent) => isHotkeySuppressed(event, null),
};

/** Wraps each `useHotkeyList` handler so keys suppressed by isHotkeySuppressed are ignored (not fired, not prevented); otherwise the handler runs and preventDefault is applied as its options request. */
export function withKeyboardOwnership(hotkeys: HotkeyItem[]): HotkeyItem[] {
    return hotkeys.map(([keys, handler, { preventDefault = true } = {}]) => [
        keys,
        (event) => {
            if (isHotkeySuppressed(event, null)) return;
            if (preventDefault) event.preventDefault();
            handler(event);
        },
        { preventDefault: false },
    ]);
}

const BOARD_FOCUS_TARGET_ATTRIBUTE = "data-board-focus-target";

/** Marks the workspace board's container, the element that holds keyboard focus while a board is shown. */
export const boardFocusTarget = { [BOARD_FOCUS_TARGET_ATTRIBUTE]: true };

/** The selector matching an element marked with `boardFocusTarget`. */
export const BOARD_FOCUS_TARGET_SELECTOR = `[${BOARD_FOCUS_TARGET_ATTRIBUTE}]`;

/** Marks an open engine-line preview board, which owns the next/previous move keys. */
export const ENGINE_LINE_PREVIEW_ATTRIBUTE = "data-engine-line-preview";

/** True while an engine-line preview board is open: the move keys step it, not the game. */
export function isEngineLinePreviewOpen(): boolean {
    return openDocuments().some(
        (page) => page.querySelector(`[${ENGINE_LINE_PREVIEW_ATTRIBUTE}]`) !== null,
    );
}
