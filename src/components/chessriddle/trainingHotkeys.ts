import { openDocuments } from "@/secondWindow/realm";
import {
    isEngineLinePreviewOpen,
    isHotkeySuppressed,
    pressesFocusedControl,
} from "@/utils/keyboardOwnership";

/** A dialog is open anywhere: it stops the training's keys wherever the focus is. */
export const isDialogOpen = () =>
    openDocuments().some((page) => page.querySelector('[aria-modal="true"]') !== null);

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
