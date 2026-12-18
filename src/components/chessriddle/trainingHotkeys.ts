import { isEngineLinePreviewOpen, isHotkeySuppressed } from "@/utils/keyboardOwnership";

/**
 * Enter on a button or link reached with the keyboard is that control's own press. A control that
 * was only clicked keeps the focus too, and there Enter still belongs to the training.
 */
function pressesFocusedControl({ key, target }: KeyboardEvent): boolean {
    return (
        key === "Enter" &&
        target instanceof Element &&
        (target.closest("a, button")?.matches(":focus-visible") ?? false)
    );
}

/**
 * react-hotkeys-hook options shared by the trainings: a key is left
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
            (!ownsEnter && pressesFocusedControl(event)) ||
            (alsoIgnore?.(event) ?? false) ||
            document.querySelector('[aria-modal="true"]') !== null ||
            isHotkeySuppressed(event, null) ||
            isEngineLinePreviewOpen(),
    };
}
