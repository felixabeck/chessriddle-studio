import { useCallback, useEffect } from "react";
// oxlint-disable-next-line no-restricted-imports -- the one wrapper around this hook
import { useHotkeys as useEveryKey, type Options } from "react-hotkeys-hook";
import { matchesHotkey } from "@/utils/hotkeys";

type HotkeyHandler = (event: KeyboardEvent) => void;

/**
 * Runs `callback` on one of the comma-separated shortcuts in `keys`. The library supplies the
 * listener and its options; which press is the shortcut is decided by `matchesHotkey`.
 */
export function useHotkeys<T extends HTMLElement>(
    keys: string,
    callback: HotkeyHandler,
    options: Pick<
        Options,
        | "enabled"
        | "enableOnContentEditable"
        | "enableOnFormTags"
        | "ignoreEventWhen"
        | "ignoreModifiers"
        | "preventDefault"
    > = {},
) {
    const { ignoreEventWhen, ignoreModifiers, ...rest } = options;
    // One identity while its inputs stay, so the library keeps its listener.
    const ignore = useCallback(
        (event: KeyboardEvent) =>
            !matchesHotkey(keys, event, ignoreModifiers) || (ignoreEventWhen?.(event) ?? false),
        [keys, ignoreEventWhen, ignoreModifiers],
    );
    return useEveryKey<T>("*", callback, { ...rest, ignoreEventWhen: ignore });
}

/** A shortcut, its handler, and whether to prevent the press's default action (true if unset). */
export type HotkeyItem = [
    keys: string,
    handler: HotkeyHandler,
    options?: { preventDefault?: boolean },
];

/** Every input counts, a checkbox or slider too, as in `useHotkeys`; `isTextField` is narrower. */
const FIELD_TAGS = ["INPUT", "TEXTAREA", "SELECT"];

/**
 * A list of shortcuts that may grow and shrink between renders. It listens on the root element, so
 * it runs before the document listeners of `useHotkeys`, and leaves fields and editors their keys.
 */
export function useHotkeyList(hotkeys: HotkeyItem[]): void {
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            const { target } = event;
            if (
                target instanceof HTMLElement &&
                (target.isContentEditable || FIELD_TAGS.includes(target.tagName))
            )
                return;
            for (const [keys, handler, { preventDefault = true } = {}] of hotkeys) {
                if (!matchesHotkey(keys, event)) continue;
                if (preventDefault) event.preventDefault();
                handler(event);
            }
        };
        const page = document.documentElement;
        page.addEventListener("keydown", onKeyDown);
        return () => page.removeEventListener("keydown", onKeyDown);
    }, [hotkeys]);
}
