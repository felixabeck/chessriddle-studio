import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { attachRealm } from "./attach";
import { focusedDocument, installRealmBridge, openDocuments } from "./realm";

/** jsdom gives every frame its own window with its own DOM classes, as a linked window has. */
let frame: HTMLIFrameElement;
let second: Window & typeof globalThis;
let detach: (() => void) | undefined;

const observed: { view: string; target: Element }[] = [];
function observerClass(view: string) {
    return class {
        root = null;
        rootMargin = "0px";
        scrollMargin = "0px";
        thresholds = [0];
        observe(target: Element) {
            observed.push({ view, target });
        }
        unobserve() {}
        disconnect() {}
        takeRecords() {
            return [];
        }
    };
}

beforeAll(() => {
    vi.stubGlobal("ResizeObserver", observerClass("main"));
    vi.stubGlobal("IntersectionObserver", observerClass("main"));
    installRealmBridge();
});

beforeEach(() => {
    frame = document.createElement("iframe");
    document.body.append(frame);
    second = frame.contentWindow as Window & typeof globalThis;
    Object.assign(second, {
        ResizeObserver: observerClass("second"),
        IntersectionObserver: observerClass("second"),
    });
    observed.length = 0;
});

afterEach(() => {
    detach?.();
    detach = undefined;
    frame.remove();
});

function press(target: EventTarget, key = "a") {
    const event = new second.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
}

test.each([
    ["window", () => window],
    ["document", () => document],
    ["document element", () => document.documentElement],
] as const)("a listener on the main %s gets the second window's input", (_name, target) => {
    const seen: EventTarget[] = [];
    const listener = (event: Event) => {
        seen.push(event.target!);
        event.preventDefault();
    };
    target().addEventListener("keydown", listener);
    press(second.document.body);
    expect(seen).toEqual([]);

    detach = attachRealm(second);
    expect(press(second.document.body).defaultPrevented).toBe(true);
    expect(seen).toEqual([second.document.body]);

    target().removeEventListener("keydown", listener);
    press(second.document.body);
    expect(seen).toHaveLength(1);
});

test("a listener added while the window is open works there, and none stays after it", () => {
    detach = attachRealm(second);
    const listener = vi.fn();
    document.addEventListener("keydown", listener, true);
    press(second.document.body);
    expect(listener).toHaveBeenCalledTimes(1);
    detach();
    detach = undefined;
    press(second.document.body);
    expect(listener).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new KeyboardEvent("keydown"));
    expect(listener).toHaveBeenCalledTimes(2);
    document.removeEventListener("keydown", listener, true);
});

test("once and signal end a listener in both windows", () => {
    detach = attachRealm(second);
    const once = vi.fn();
    window.addEventListener("keydown", once, { once: true });
    press(second.document.body);
    press(second.document.body);
    window.dispatchEvent(new KeyboardEvent("keydown"));
    expect(once).toHaveBeenCalledTimes(1);

    const aborted = vi.fn();
    const controller = new AbortController();
    window.addEventListener("keydown", aborted, { signal: controller.signal });
    press(second.document.body);
    controller.abort();
    press(second.document.body);
    window.dispatchEvent(new KeyboardEvent("keydown"));
    expect(aborted).toHaveBeenCalledTimes(1);
});

test("the same listener is registered once, and capture and bubble are two", () => {
    detach = attachRealm(second);
    const listener = vi.fn();
    document.addEventListener("click", listener);
    document.addEventListener("click", listener, false);
    document.addEventListener("click", listener, { capture: true });
    second.document.body.dispatchEvent(new second.MouseEvent("click", { bubbles: true }));
    expect(listener).toHaveBeenCalledTimes(2);
    document.removeEventListener("click", listener);
    document.removeEventListener("click", listener, true);
    second.document.body.dispatchEvent(new second.MouseEvent("click", { bubbles: true }));
    expect(listener).toHaveBeenCalledTimes(2);
});

test("lifecycle events of the second window stay its own", () => {
    detach = attachRealm(second);
    const listener = vi.fn();
    window.addEventListener("pagehide", listener);
    second.dispatchEvent(new second.Event("pagehide"));
    expect(listener).not.toHaveBeenCalled();
    window.removeEventListener("pagehide", listener);
});

test("observers are built from the window of the element they watch", () => {
    detach = attachRealm(second);
    const own = document.body;
    const foreign = second.document.body;
    for (const observer of [
        new ResizeObserver(() => undefined),
        new IntersectionObserver(() => undefined),
    ]) {
        observer.observe(own);
        observer.observe(foreign);
    }
    expect(observed).toEqual([
        { view: "main", target: own },
        { view: "second", target: foreign },
        { view: "main", target: own },
        { view: "second", target: foreign },
    ]);
});

test("instanceof accepts the second window's elements only while it is attached", () => {
    const input = second.document.createElement("input");
    expect(input instanceof HTMLInputElement).toBe(false);
    detach = attachRealm(second);
    expect(input instanceof HTMLInputElement).toBe(true);
    expect(input instanceof Element).toBe(true);
    expect(input instanceof HTMLTextAreaElement).toBe(false);
    expect(document.body instanceof HTMLElement).toBe(true);
    expect({} instanceof Element).toBe(false);
    expect(openDocuments()).toEqual([document, second.document]);
    detach();
    detach = undefined;
    expect(input instanceof HTMLInputElement).toBe(false);
    expect(openDocuments()).toEqual([document]);
});

test("the focused document is the second window's only while that window has the focus", () => {
    detach = attachRealm(second);
    const hasFocus = vi.spyOn(second.document, "hasFocus").mockReturnValue(true);
    expect(focusedDocument()).toBe(second.document);
    hasFocus.mockReturnValue(false);
    expect(focusedDocument()).toBe(document);
});
