import { afterEach, expect, test } from "vitest";
import { isEditableContent, isTextField } from "./textField";

afterEach(() => document.body.replaceChildren());

function target(html: string): Element {
    document.body.innerHTML = html;
    return document.querySelector("[data-target]") ?? document.body.firstElementChild!;
}

test.each([
    ["<input>", true],
    ['<input type="search">', true],
    ['<input type="number">', true],
    // Read-only and disabled fields keep the keyboard: a Mantine Select renders a read-only input.
    ["<input readonly>", true],
    ["<input disabled>", true],
    ["<textarea readonly></textarea>", true],
    ["<select><option>a</option></select>", true],
    ['<div contenteditable="true"><span data-target>edit</span></div>', true],
    ['<div contenteditable="plaintext-only">edit</div>', true],
    ['<div contenteditable="true"><span contenteditable="false" data-target>x</span></div>', false],
    ['<div role="combobox" tabindex="0">pick</div>', true],
    ['<div role="textbox" tabindex="0">type</div>', true],
    ['<div role="searchbox" tabindex="0">find</div>', true],
    ['<input type="checkbox">', false],
    ['<input type="range">', false],
    ["<button>go</button>", false],
    ['<div role="tab" tabindex="0">tab</div>', false],
    ['<div role="slider" tabindex="0">slider</div>', false],
    ["<div>plain</div>", false],
] as const)("isTextField(%s) is %s", (html, expected) => {
    expect(isTextField(target(html))).toBe(expected);
});

test("text nodes resolve to their element and absent targets are not text fields", () => {
    document.body.innerHTML = '<div contenteditable="true">edit</div>';
    const text = document.body.firstElementChild!.firstChild!;
    expect(isTextField(text)).toBe(true);
    expect(isEditableContent(text)).toBe(true);
    expect(isTextField(null)).toBe(false);
    expect(isTextField(window)).toBe(false);
    expect(isEditableContent(null)).toBe(false);
});

test("an unrecognised contenteditable value defers to the next editable ancestor", () => {
    expect(
        isEditableContent(
            target(
                '<div contenteditable="true"><span contenteditable="inherit" data-target>x</span></div>',
            ),
        ),
    ).toBe(true);
    expect(isEditableContent(target('<span contenteditable="inherit" data-target>x</span>'))).toBe(
        false,
    );
});
