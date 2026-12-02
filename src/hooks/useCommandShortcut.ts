import { useRef } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { hasCommandModifier } from "@/state/keybinds";
import { isHotkeySuppressed } from "@/utils/keyboardOwnership";

/**
 * A configurable shortcut that runs a command once per press. A binding with Ctrl, Cmd or Alt
 * also acts from a text field or rich-text editor, where it cannot be typing; a plain key never
 * does. Keys an open dialog owns, and presses another handler already took, are left alone.
 */
export function useCommandShortcut(keys: string, run: () => void, enabled: boolean): void {
    const runRef = useRef(run);
    runRef.current = run;
    const keysAreCommand = hasCommandModifier(keys);
    useHotkeys(
        keys,
        (event) => {
            if (event.repeat) return;
            runRef.current();
        },
        {
            enabled,
            enableOnFormTags: keysAreCommand,
            enableOnContentEditable: keysAreCommand,
            ignoreEventWhen: (event) => event.defaultPrevented || isHotkeySuppressed(event, null),
            preventDefault: true,
        },
    );
}
