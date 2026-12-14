import { isEngineLinePreviewOpen, isHotkeySuppressed } from "@/utils/keyboardOwnership";

/**
 * react-hotkeys-hook options shared by ChessRiddle training and lesson training: a key is left
 * alone while it repeats or carries a modifier, while a dialog is open or owns it, while the
 * engine panel's line preview (and its sliders) has it, or while a focused widget handles it.
 * `alsoIgnore` adds the training's own reasons, such as its open settings.
 */
export function trainingHotkeyOptions(alsoIgnore?: (event: KeyboardEvent) => boolean) {
    return {
        preventDefault: true,
        ignoreEventWhen: (event: KeyboardEvent) =>
            event.repeat ||
            event.ctrlKey ||
            event.metaKey ||
            event.altKey ||
            (alsoIgnore?.(event) ?? false) ||
            document.querySelector('[aria-modal="true"]') !== null ||
            isHotkeySuppressed(event, null) ||
            isEngineLinePreviewOpen(),
    };
}
