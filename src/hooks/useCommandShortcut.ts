import { useRef } from "react";
import { useHotkeys } from "@/hooks/useHotkeys";
import { hasCommandModifier } from "@/state/keybinds";
import { isHotkeySuppressed } from "@/utils/keyboardOwnership";

/**
 * A shortcut that runs a command once per press, or again while the key is held with `repeat`. A
 * binding that cannot be typing (`hasCommandModifier`) also acts from a text field or rich-text
 * editor; a plain key never does. Keys an open dialog owns, and presses another handler already
 * took, are left alone.
 */
export function useCommandShortcut(
    keys: string,
    run: (event: KeyboardEvent) => void,
    enabled = true,
    { repeat = false }: { repeat?: boolean } = {},
): void {
    const runRef = useRef(run);
    runRef.current = run;
    const keysAreCommand = hasCommandModifier(keys);
    useHotkeys(
        keys,
        (event) => {
            if (event.repeat && !repeat) return;
            runRef.current(event);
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
