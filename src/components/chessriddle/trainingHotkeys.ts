import { isEngineLinePreviewOpen, isHotkeySuppressed } from "@/utils/keyboardOwnership";

/**
 * Enter on a button or link, or Space on a button, reached with the keyboard is that control's own
 * press. A control that was only clicked keeps the focus too, and there the key still belongs to the
 * training.
 */
function pressesFocusedControl({ key, target }: KeyboardEvent): boolean {
    const pressed = key === "Enter" ? "a, button" : key === " " ? "button" : null;
    return (
        pressed !== null &&
        target instanceof Element &&
        (target.closest(pressed)?.matches(":focus-visible") ?? false)
    );
}

const isDialogOpen = () => document.querySelector('[aria-modal="true"]') !== null;

/** The press belongs to a control reached with the keyboard, or a dialog is open anywhere. */
export function belongsToControlOrDialog(event: KeyboardEvent): boolean {
    return pressesFocusedControl(event) || isDialogOpen();
}

/**
 * `useHotkeys` options shared by the trainings: a key is left
 * alone while it repeats or carries a modifier, while a dialog is open or owns it, while the
 * engine panel's line preview (and its sliders) has it, or while a focused widget handles it.
 * `alsoIgnore` adds the training's own reasons, such as its open settings. `ownsEnter` is true
 * while Enter belongs to the training whatever control has the focus, as in an open variation
 * chooser.
 */
export function trainingHotkeyOptions(
    alsoIgnore?: (event: KeyboardEvent) => boolean,
    ownsEnter = false,
) {
    return {
        preventDefault: true,
        ignoreEventWhen: (event: KeyboardEvent) =>
            event.repeat ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            (!(ownsEnter && event.key === "Enter") && pressesFocusedControl(event)) ||
            (alsoIgnore?.(event) ?? false) ||
            isDialogOpen() ||
            isHotkeySuppressed(event, null) ||
            isEngineLinePreviewOpen(),
    };
}
