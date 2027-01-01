import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { focusedDialogButton } from "@/tests/keyboard";
import { openSecondDocument } from "@/tests/secondDocument";
import { isDialogOpen, trainingHotkeyOptions } from "./trainingHotkeys";

afterEach(() => document.body.replaceChildren());

/** Whether the training leaves `key` alone when it is pressed on a focused element. */
function leavesAlone(tag: string, key: string, focusVisible: boolean, ownsEnter = false) {
    const element = document.body.appendChild(document.createElement(tag));
    const matches = element.matches.bind(element);
    vi.spyOn(element, "matches").mockImplementation((selector) =>
        selector === ":focus-visible" ? focusVisible : matches(selector),
    );
    let ignored: boolean | undefined;
    element.addEventListener("keydown", (event) => {
        ignored = trainingHotkeyOptions(undefined, ownsEnter).ignoreEventWhen(event);
    });
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    return ignored;
}

test.each(["button", "a"])("Enter presses a %s reached with the keyboard", (tag) => {
    expect(leavesAlone(tag, "Enter", true)).toBe(true);
    // A clicked one keeps the focus as well, and there Enter is the training's.
    expect(leavesAlone(tag, "Enter", false)).toBe(false);
    expect(leavesAlone(tag, "a", true)).toBe(false);
});

test("Enter is the training's on every control while an open chooser owns it", () => {
    expect(leavesAlone("button", "Enter", true, true)).toBe(false);
});

test("Enter anywhere else is the training's", () => {
    expect(leavesAlone("div", "Enter", true)).toBe(false);
});

test("Space presses a button reached with the keyboard, and nothing else", () => {
    expect(leavesAlone("button", " ", true)).toBe(true);
    expect(leavesAlone("button", " ", false)).toBe(false);
    // Space does not follow a link.
    expect(leavesAlone("a", " ", true)).toBe(false);
});

test("an open choice owns Enter only, not Space on a button", () => {
    const button = document.body.appendChild(document.createElement("button"));
    vi.spyOn(button, "matches").mockReturnValue(true);
    const ignored = (key: string) => {
        let result: boolean | undefined;
        button.addEventListener(
            "keydown",
            (event) => {
                result = trainingHotkeyOptions(undefined, true).ignoreEventWhen(event);
            },
            { once: true },
        );
        button.dispatchEvent(new KeyboardEvent("keydown", { key }));
        return result;
    };
    expect(ignored("Enter")).toBe(false);
    expect(ignored(" ")).toBe(true);
});

test("a dialog in the second window stops the keys as one in the main window does", () => {
    const second = openSecondDocument();
    onTestFinished(second.close);
    expect(isDialogOpen()).toBe(false);
    focusedDialogButton(second.page.body);
    expect(isDialogOpen()).toBe(true);
    expect(leavesAlone("div", "a", false)).toBe(true);
});
