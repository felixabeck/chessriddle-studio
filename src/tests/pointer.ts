import { act } from "react";

/**
 * Dispatches a pointer event in jsdom, which has no `PointerEvent`: a mouse event with the primary
 * pointer's id, as a mouse produces it.
 */
export function pointer(
    target: EventTarget,
    type: string,
    x: number,
    y: number,
    extra: Record<string, unknown> = {},
) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperties(event, {
        pointerId: { value: 1 },
        isPrimary: { value: true, configurable: true },
    });
    for (const [key, value] of Object.entries(extra)) Object.defineProperty(event, key, { value });
    target.dispatchEvent(event);
    return event;
}

/**
 * Presses on `source`, moves past the activation distance to `x`, lets `observe` look at the drag
 * (or act during it), then releases there.
 */
export async function drag<T>(source: Element, observe: () => T, x = 30): Promise<Awaited<T>> {
    await act(async () => {
        pointer(source, "pointerdown", 10, 10);
        pointer(window, "pointermove", x, 10);
    });
    const seen = await observe();
    await act(async () => void pointer(window, "pointerup", x, 10));
    return seen;
}

/**
 * Drags `source` and releases it over `target`, which the stubbed hit test reports. `observe` runs
 * before the release.
 */
export async function dragOnto<T = void>(
    source: Element,
    target: Element | null,
    observe: () => T = () => undefined as T,
): Promise<Awaited<T>> {
    const restore = stubElementFromPoint(() => target);
    try {
        return await drag(source, observe);
    } finally {
        restore();
    }
}

/** jsdom lays nothing out, so a test names the element under the pointer. Returns the undo. */
export function stubElementFromPoint(at: (x: number, y: number) => Element | null): () => void {
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: at });
    return () => void Reflect.deleteProperty(document, "elementFromPoint");
}

/**
 * A mouse click on `element`, which takes the focus as in a browser. `runTimers` runs the focus
 * check of `boardFocus.ts`, one task later, when React has rendered the click.
 */
export async function clickAndFocus(element: HTMLElement, runTimers: () => void): Promise<void> {
    await act(async () => {
        pointer(element, "pointerdown", 0, 0);
        element.focus();
        pointer(element, "pointerup", 0, 0);
        element.click();
    });
    await act(async () => runTimers());
}

/** Clicks `target` with the mouse wheel; returns the press, whose default starts autoscroll. */
export async function wheelClick(target: Element): Promise<MouseEvent> {
    const init = { bubbles: true, cancelable: true, button: 1 };
    const press = new MouseEvent("mousedown", init);
    await act(async () => {
        target.dispatchEvent(press);
        target.dispatchEvent(new MouseEvent("auxclick", init));
    });
    return press;
}

/** Clicks `target` with Ctrl held. */
export async function ctrlClick(target: Element): Promise<void> {
    await act(async () => {
        const init = { bubbles: true, cancelable: true, ctrlKey: true, detail: 1 };
        target.dispatchEvent(new MouseEvent("click", init));
    });
}
