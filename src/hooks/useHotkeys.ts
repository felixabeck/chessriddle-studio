import { useEffect, useLayoutEffect, useRef } from "react";
import { matchesHotkey } from "@/utils/hotkeys";

type HotkeyHandler = (event: KeyboardEvent) => void;

/** Every input counts, a checkbox or slider too; `isTextField` is narrower. */
const FORM_FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const isFormField = (target: EventTarget | null) =>
    target instanceof HTMLElement && FORM_FIELD_TAGS.has(target.tagName);
const isEditor = (target: EventTarget | null) =>
    target instanceof HTMLElement && target.isContentEditable;

/**
 * Runs `callback` on one of the comma-separated shortcuts in `keys`. Give the returned ref to an
 * element to listen inside it only, else the whole page counts. Fields and editors keep their keys
 * unless an option says otherwise.
 */
export function useHotkeys<T extends HTMLElement>(
    keys: string,
    callback: HotkeyHandler,
    {
        enabled = true,
        enableOnFormTags = false,
        enableOnContentEditable = false,
        ignoreEventWhen,
        ignoreModifiers = false,
        preventDefault = false,
    }: {
        enabled?: boolean;
        enableOnFormTags?: boolean;
        enableOnContentEditable?: boolean;
        /** An ignored press neither runs the callback nor is prevented. */
        ignoreEventWhen?: (event: KeyboardEvent) => boolean;
        ignoreModifiers?: boolean;
        preventDefault?: boolean;
    } = {},
) {
    const ref = useRef<T>(null);
    const onKeyDown = (event: KeyboardEvent) => {
        if (!matchesHotkey(keys, event, ignoreModifiers)) return;
        if (!enableOnFormTags && isFormField(event.target)) return;
        if (!enableOnContentEditable && isEditor(event.target)) return;
        if (ignoreEventWhen?.(event)) return;
        if (preventDefault) event.preventDefault();
        callback(event);
    };
    // The listener stays while `enabled` does and runs the latest render's handler. Not
    // `useEffectEvent`: in a `memo` component React 19.2.4 keeps the first render's values.
    const latest = useRef(onKeyDown);
    useLayoutEffect(() => {
        latest.current = onKeyDown;
    });
    // A layout effect, so a key pressed right after the render already finds the shortcut.
    useLayoutEffect(() => {
        if (!enabled) return;
        const area = ref.current ?? document;
        const listener = (event: Event) => latest.current(event as KeyboardEvent);
        area.addEventListener("keydown", listener);
        return () => area.removeEventListener("keydown", listener);
    }, [enabled]);
    return ref;
}

/** A shortcut, its handler, and whether to prevent the press's default action (true if unset). */
export type HotkeyItem = [
    keys: string,
    handler: HotkeyHandler,
    options?: { preventDefault?: boolean },
];

/**
 * A list of shortcuts that may grow and shrink between renders. It listens on the root element, so
 * it runs before the document listeners of `useHotkeys`, and leaves fields and editors their keys.
 */
export function useHotkeyList(hotkeys: HotkeyItem[]): void {
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (isFormField(event.target) || isEditor(event.target)) return;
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
