import { useEffect } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { platform } from "@/platform/native";
import { backgroundHotkeyOptions, BOARD_FOCUS_TARGET_SELECTOR } from "@/utils/keyboardOwnership";
import { isTextField } from "@/utils/textField";
import { focusedDocument } from "@/secondWindow/realm";

/** Ignores held keys and keys meant for a text field, on top of the background ownership rules. */
function ignoreClipboardKey(event: KeyboardEvent): boolean {
    return (
        event.repeat ||
        isTextField(event.target) ||
        isTextField(focusedDocument().activeElement) ||
        backgroundHotkeyOptions.ignoreEventWhen(event)
    );
}

/**
 * The Copy PGN shortcut. `isShown`, read when the key is pressed, lets a surface that stays
 * mounted while hidden (a game preview in an inactive panel) stay silent.
 */
export function useCopyPgnShortcut({
    keys,
    onCopy,
    isShown,
}: {
    keys: string;
    onCopy: () => void;
    isShown?: () => boolean;
}) {
    useHotkeys(
        keys,
        () => {
            if (isShown && !isShown()) return;
            onCopy();
        },
        { ignoreEventWhen: ignoreClipboardKey, preventDefault: true },
    );
}

/**
 * Copy PGN and Paste PGN or FEN shortcuts of a shown board. Text fields keep their own copy and
 * paste. On macOS the native Edit → Paste item consumes Cmd+V before any key event reaches the
 * page, so a `paste` event on the focused board triggers the paste there instead.
 */
export function useBoardClipboardShortcuts({
    copyKeys,
    pasteKeys,
    onCopy,
    onPaste,
    pasteEnabled,
}: {
    copyKeys: string;
    pasteKeys: string;
    onCopy: () => void;
    onPaste: () => void;
    pasteEnabled: boolean;
}) {
    useCopyPgnShortcut({ keys: copyKeys, onCopy });
    useHotkeys(pasteKeys, () => onPaste(), {
        ignoreEventWhen: ignoreClipboardKey,
        enabled: pasteEnabled,
        preventDefault: true,
    });

    useEffect(() => {
        if (platform() !== "macos" || !pasteEnabled) return;
        const handler = (event: ClipboardEvent) => {
            const page = focusedDocument();
            const focused = page.activeElement;
            if (isTextField(event.target) || isTextField(focused)) return;
            if (!(focused instanceof Element)) return;
            // The second window has no board to focus; its page stands for the one in the main window.
            if (page === document && !focused.closest(BOARD_FOCUS_TARGET_SELECTOR)) return;
            if (focused.closest('[aria-modal="true"]')) return;
            event.preventDefault();
            onPaste();
        };
        document.addEventListener("paste", handler);
        return () => document.removeEventListener("paste", handler);
    }, [onPaste, pasteEnabled]);
}
