import { useHotkeyList, type HotkeyItem } from "@/hooks/useHotkeys";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { focusedDialogButton, press } from "@/tests/keyboard";
import { openSecondDocument } from "@/tests/secondDocument";
import {
    ENGINE_LINE_PREVIEW_ATTRIBUTE,
    isEngineLinePreviewOpen,
    isKeyHandledByFocusedWidget,
    isKeyboardOwnedElsewhere,
    keyboardOwner,
    withKeyboardOwnership,
} from "./keyboardOwnership";

let host: HTMLDivElement;
let root: Root | undefined;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
});

afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    host.remove();
});

function keyAt(target: EventTarget) {
    const event = new KeyboardEvent("keydown", { key: "Delete", bubbles: true });
    target.dispatchEvent(event);
    return event;
}

test("a target inside a blocking dialog belongs to that dialog", () => {
    const { dialog, button } = focusedDialogButton(host);
    focusedDialogButton(host);

    expect(keyboardOwner(keyAt(button))).toBe(dialog);
});

test("an unrelated focused element keeps its own keyboard even with an open dialog", () => {
    focusedDialogButton(host);
    const button = document.createElement("button");
    host.append(button);
    button.focus();

    expect(document.activeElement).toBe(button);
    expect(keyboardOwner(keyAt(button))).toBeNull();
});

test.each([
    ["document", () => document],
    ["body", () => document.body],
    ["html", () => document.documentElement],
    ["non-element", () => host.appendChild(document.createTextNode("text"))],
] as const)("a %s target falls back to the last blocking dialog", (_name, target) => {
    focusedDialogButton(host);
    const { dialog: topmost } = focusedDialogButton(host);

    expect(keyboardOwner(keyAt(target()))).toBe(topmost);
});

test("an event without a target falls back to the last blocking dialog", () => {
    focusedDialogButton(host);
    const { dialog: topmost } = focusedDialogButton(host);

    expect(keyboardOwner(new KeyboardEvent("keydown"))).toBe(topmost);
});

test("without a blocking dialog there is no keyboard owner", () => {
    expect(keyboardOwner(keyAt(document))).toBeNull();
    expect(keyboardOwner(keyAt(document.body))).toBeNull();
    expect(isKeyboardOwnedElsewhere(keyAt(document), null)).toBe(false);
});

test("only surfaces inside the owner keep their shortcuts", () => {
    const { dialog: element, button } = focusedDialogButton(host);
    const event = keyAt(button);

    expect(isKeyboardOwnedElsewhere(event, host)).toBe(true);
    expect(isKeyboardOwnedElsewhere(event, null)).toBe(true);
    expect(isKeyboardOwnedElsewhere(event, button)).toBe(false);
    expect(isKeyboardOwnedElsewhere(event, element)).toBe(false);
});

function Shortcuts({ hotkeys }: { hotkeys: HotkeyItem[] }) {
    useHotkeyList(withKeyboardOwnership(hotkeys));
    return null;
}

function renderShortcut(options?: HotkeyItem[2]) {
    const handler = vi.fn();
    root = createRoot(host);
    act(() => root!.render(createElement(Shortcuts, { hotkeys: [["k", handler, options]] })));
    return handler;
}

test("a hotkey list leaves a focused dialog button's key and default untouched", () => {
    const handler = renderShortcut();
    const { button } = focusedDialogButton(host);
    expect(document.activeElement).toBe(button);

    const event = press("k", { target: button });

    expect(handler).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
});

test.each([
    { options: undefined, prevented: true },
    { options: { preventDefault: true }, prevented: true },
    { options: { preventDefault: false }, prevented: false },
    { options: {}, prevented: true },
])("a hotkey list preserves outside-key options $options", ({ options, prevented }) => {
    const handler = renderShortcut(options);
    focusedDialogButton(host);
    const button = document.createElement("button");
    host.append(button);
    button.focus();
    expect(document.activeElement).toBe(button);

    const event = press("k", { target: button });

    expect(handler).toHaveBeenCalledExactlyOnceWith(event);
    expect(event.defaultPrevented).toBe(prevented);
});

test.each([
    { role: "slider", key: "ArrowLeft", nested: true, handled: true },
    { role: "slider", key: "Home", nested: true, handled: true },
    // The board container (role="group") handles no key itself: arrows reach the move hotkeys.
    { role: "group", key: "ArrowLeft", nested: false, handled: false },
    { role: "grid", key: "ArrowLeft", nested: false, handled: false },
    { role: "slider", key: "Delete", nested: true, handled: false },
    { role: "separator", key: "ArrowLeft", nested: false, handled: true },
    { role: "separator", key: "ArrowRight", nested: false, handled: true },
    { role: "separator", key: "ArrowUp", nested: false, handled: false },
    { role: "separator", key: "ArrowDown", nested: false, handled: false },
    { role: "separator", key: "Delete", nested: false, handled: false },
    { role: "button", key: "ArrowLeft", nested: false, handled: false },
    // A radio card moves its group's choice with the arrows, so the move hotkeys stay out.
    { role: "radio", key: "ArrowRight", nested: true, handled: true },
    { role: "radio", key: "ArrowUp", nested: false, handled: true },
    { role: "radio", key: "Home", nested: false, handled: false },
    // An open menu walks and chooses its rows itself, so the board's hotkeys stay out.
    { role: "menu", key: "ArrowDown", nested: true, handled: true },
    { role: "menu", key: " ", nested: true, handled: true },
    { role: "menu", key: "End", nested: false, handled: true },
    { role: "menu", key: "Escape", nested: true, handled: false },
    // VariationChooserCard's focusable listbox is driven by MoveControls' arrow hotkeys.
    { role: "listbox", key: "ArrowDown", nested: false, handled: false },
    // An evaluation puzzle's bar alone also moves by a page.
    { role: "slider", key: "PageUp", nested: true, handled: false },
])("$key on $role is handled=$handled", ({ role, key, nested, handled }) => {
    const widget = document.createElement(role === "button" ? "button" : "div");
    if (role !== "button") widget.setAttribute("role", role);
    const target = nested ? document.createElement("span") : widget;
    if (nested) widget.append(target);
    host.append(widget);
    const event = new KeyboardEvent("keydown", { key, bubbles: true });
    target.dispatchEvent(event);

    expect(isKeyHandledByFocusedWidget(event)).toBe(handled);
});

test.each([
    { key: " ", handled: true },
    { key: "ArrowUp", handled: true },
    { key: "ArrowDown", handled: true },
    { key: "Escape", handled: true },
    { key: "Enter", handled: false },
])("$key on a named position's drag grip is handled=$handled", ({ key, handled }) => {
    const grip = document.createElement("span");
    grip.setAttribute("data-named-position-grip", "");
    grip.setAttribute("role", "button");
    host.append(grip);
    const event = new KeyboardEvent("keydown", { key, bubbles: true });
    grip.dispatchEvent(event);

    expect(isKeyHandledByFocusedWidget(event)).toBe(handled);
});

test.each([
    { key: "ArrowDown", modifiers: {}, handled: true },
    { key: "ArrowDown", modifiers: { shiftKey: true }, handled: true },
    { key: "M", modifiers: { shiftKey: true }, handled: true },
    { key: "m", modifiers: { ctrlKey: true }, handled: false },
    { key: "Home", modifiers: { altKey: true }, handled: false },
    { key: "Enter", modifiers: { metaKey: true }, handled: false },
    { key: "t", modifiers: { ctrlKey: true }, handled: false },
    { key: "F11", modifiers: {}, handled: false },
])("$key with $modifiers on a tree row is handled=$handled", ({ key, modifiers, handled }) => {
    const row = document.createElement("div");
    row.setAttribute("role", "treeitem");
    host.append(row);
    const event = new KeyboardEvent("keydown", { key, bubbles: true, ...modifiers });
    row.dispatchEvent(event);

    expect(isKeyHandledByFocusedWidget(event)).toBe(handled);
});

test("the M key of a Russian keyboard belongs to a focused tree row", () => {
    const row = document.createElement("div");
    row.setAttribute("role", "treeitem");
    host.append(row);
    const event = new KeyboardEvent("keydown", { key: "ь", code: "KeyM", bubbles: true });
    row.dispatchEvent(event);

    expect(isKeyHandledByFocusedWidget(event)).toBe(true);
});

test("withKeyboardOwnership does not call the handler for ArrowLeft on a slider", () => {
    const handler = vi.fn();
    root = createRoot(host);
    act(() => root!.render(createElement(Shortcuts, { hotkeys: [["arrowleft", handler]] })));
    const slider = document.createElement("div");
    slider.setAttribute("role", "slider");
    slider.tabIndex = 0;
    host.append(slider);
    act(() => slider.focus());

    press("ArrowLeft", { target: slider });

    expect(handler).not.toHaveBeenCalled();
});

test("an evaluation puzzle's bar keeps the page keys from the game hotkeys", () => {
    const bar = document.createElement("div");
    bar.setAttribute("data-evaluation-slider", "");
    host.append(bar);
    const event = new KeyboardEvent("keydown", { key: "PageDown", bubbles: true });
    let handled = false;
    bar.addEventListener("keydown", (press) => {
        handled = isKeyHandledByFocusedWidget(press);
    });
    bar.dispatchEvent(event);
    expect(handled).toBe(true);
});

test("an open dialog or line preview in either window keeps the keyboard in both", () => {
    const second = openSecondDocument();
    try {
        expect(keyboardOwner(keyAt(second.page.body))).toBeNull();
        expect(isEngineLinePreviewOpen()).toBe(false);

        const { dialog } = focusedDialogButton(host);
        expect(keyboardOwner(keyAt(second.page.body))).toBe(dialog);
        const there = second.page.createElement("div");
        there.setAttribute("aria-modal", "true");
        there.setAttribute(ENGINE_LINE_PREVIEW_ATTRIBUTE, "");
        second.page.body.append(there);
        expect(keyboardOwner(keyAt(second.page.body))).toBe(there);
        expect(keyboardOwner(keyAt(document.body))).toBe(dialog);
        dialog.remove();
        expect(keyboardOwner(keyAt(document.body))).toBe(there);
        expect(isEngineLinePreviewOpen()).toBe(true);
    } finally {
        second.close();
    }
});
