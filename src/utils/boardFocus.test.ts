import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installRealmBridge } from "@/secondWindow/realm";
import { openSecondDocument } from "@/tests/secondDocument";
import {
    installBoardFocusReturn,
    isFocusNavigationMode,
    scheduleBoardFocusCheck,
    shouldReturnFocusToBoard,
    shownBoardFocusTarget,
} from "./boardFocus";

// Listeners also reach the second window, as in the app.
installRealmBridge();

let uninstall: (() => void) | null = null;

beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `
        <div role="tabpanel" id="board-tab-panel-tab-a">
            <div role="group" tabindex="-1" data-board-focus-target>
                <button id="inside-board">promotion</button>
            </div>
            <div role="tablist"><button role="tab" id="panel-tab">Annotate</button></div>
            <button id="toolbar">Flip</button>
            <div role="slider" tabindex="0" id="slider"></div>
            <input type="radio" id="radio" />
            <input type="checkbox" id="checkbox" />
            <button id="accordion" aria-expanded="true">Games</button>
            <button id="menu-trigger" aria-haspopup="menu" aria-expanded="true">Menu</button>
            <input id="move-input" />
            <input id="closed-select" readonly aria-haspopup="listbox" />
            <input id="open-select" readonly aria-haspopup="listbox" data-expanded="true" />
            <input id="search-select" aria-haspopup="listbox" />
            <input id="read-only" readonly />
            <div contenteditable="true" id="comment"></div>
            <p id="answer">Your first move was <button id="answer-move">e4</button> here.</p>
        </div>
        <div role="menu"><button id="menu-item" role="menuitem">Item</button></div>
    `;
    uninstall = installBoardFocusReturn();
});

afterEach(() => {
    document.getSelection()?.removeAllRanges();
    uninstall?.();
    uninstall = null;
    document.body.replaceChildren();
    vi.useRealTimers();
});

const board = () => document.querySelector<HTMLElement>("[data-board-focus-target]")!;
const byId = (id: string) => document.getElementById(id)!;

function pointerPress(element: Element) {
    element.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    (element as HTMLElement).focus();
    element.dispatchEvent(new Event("pointerup", { bubbles: true }));
}

test("the target is the board inside the shown workspace tab panel only", () => {
    expect(shownBoardFocusTarget()).toBe(board());
    byId("board-tab-panel-tab-a").removeAttribute("id");
    expect(shownBoardFocusTarget()).toBeNull();
});

test.each([
    ["panel-tab", true],
    ["toolbar", true],
    ["slider", true],
    // An expanded accordion control has no popup, so it gives focus back.
    ["accordion", true],
    ["menu-trigger", false],
    ["move-input", false],
    ["comment", false],
    ["closed-select", true],
    ["open-select", false],
    // Typing narrows this list, and a read-only text can be marked.
    ["search-select", false],
    ["read-only", false],
    ["menu-item", false],
    ["inside-board", false],
] as const)("focus on #%s returns to the board: %s", (id, expected) => {
    expect(shouldReturnFocusToBoard(byId(id), board())).toBe(expected);
});

test("body and a missing active element return to the board", () => {
    expect(shouldReturnFocusToBoard(document.body, board())).toBe(true);
    expect(shouldReturnFocusToBoard(document.documentElement, board())).toBe(true);
    expect(shouldReturnFocusToBoard(null, board())).toBe(true);
});

test("a shown modal dialog keeps focus inside it and where a click dropped it to the body", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.innerHTML = '<p id="dialog-title">Rename</p><button id="dialog-button">OK</button>';
    document.body.append(dialog);
    expect(shouldReturnFocusToBoard(byId("dialog-button"), board())).toBe(false);
    expect(shouldReturnFocusToBoard(document.body, board())).toBe(false);
    // Mantine traps focus inside an open modal; focus outside it is a closing dialog returning
    // focus to its trigger while its exit transition still shows it, which hands on to the board.
    expect(shouldReturnFocusToBoard(byId("toolbar"), board())).toBe(true);

    byId("dialog-title").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    (document.activeElement as HTMLElement | null)?.blur();
    byId("dialog-title").dispatchEvent(new Event("pointerup", { bubbles: true }));
    vi.runAllTimers();
    expect(document.activeElement).toBe(document.body);

    dialog.remove();
    expect(shouldReturnFocusToBoard(document.body, board())).toBe(true);
});

/** Marks the text of `element`, as a drag over it does. */
function markText(element: Element) {
    const range = document.createRange();
    range.selectNodeContents(element);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
}

test("a closed select inside a dialog keeps its focus", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    dialog.append(byId("closed-select"));
    document.body.append(dialog);
    expect(shouldReturnFocusToBoard(byId("closed-select"), board())).toBe(false);
});

test("a key that closes the list a click opened hands the focus to the board", () => {
    const select = byId("open-select");
    pointerPress(select);
    select.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    vi.runAllTimers();
    expect(document.activeElement).toBe(select);

    select.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    select.removeAttribute("data-expanded");
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());
});

test("text marked by a drag keeps the focus on the body after the release", () => {
    byId("toolbar").focus();
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());
    board().blur();

    byId("answer").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    markText(byId("answer"));
    byId("answer").dispatchEvent(new Event("pointerup", { bubbles: true }));
    vi.runAllTimers();
    expect(document.activeElement).toBe(document.body);
    expect(document.getSelection()!.toString()).toBe("Your first move was e4 here.");

    // A click that unmarks the text hands focus to the board again.
    byId("answer").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    document.getSelection()!.collapseToStart();
    byId("answer").dispatchEvent(new Event("pointerup", { bubbles: true }));
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());
});

test("marked text holds focus on the page root, on an element containing it and on one it covers", () => {
    markText(byId("answer"));
    expect(shouldReturnFocusToBoard(document.body, board())).toBe(false);
    expect(shouldReturnFocusToBoard(null, board())).toBe(false);
    expect(shouldReturnFocusToBoard(byId("board-tab-panel-tab-a"), board())).toBe(false);
    // A drag that began on an inline button in the marked text left focus on that button.
    expect(shouldReturnFocusToBoard(byId("answer-move"), board())).toBe(false);
    // Focus on a control elsewhere still moves; the board's focus then unmarks the text.
    expect(shouldReturnFocusToBoard(byId("toolbar"), board())).toBe(true);
    document.getSelection()!.collapseToEnd();
    expect(shouldReturnFocusToBoard(document.body, board())).toBe(true);
});

test("a pointer click on a panel tab hands focus to the board after the task", () => {
    pointerPress(byId("panel-tab"));
    expect(document.activeElement).toBe(byId("panel-tab"));
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());
});

test("a text field and an open popup keep focus after a pointer click", () => {
    for (const id of ["move-input", "comment", "menu-item"]) {
        pointerPress(byId(id));
        vi.runAllTimers();
        expect(document.activeElement).toBe(byId(id));
    }
});

test("no check runs while a pointer is pressed; its release runs it", () => {
    byId("slider").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    byId("slider").focus();
    vi.runAllTimers();
    expect(document.activeElement).toBe(byId("slider"));
    byId("slider").dispatchEvent(new Event("pointerup", { bubbles: true }));
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());
});

test.each(["pointercancel", "blur"] as const)("%s ends a press like pointerup", (type) => {
    byId("toolbar").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    byId("toolbar").focus();
    vi.runAllTimers();
    expect(document.activeElement).toBe(byId("toolbar"));
    if (type === "blur") window.dispatchEvent(new FocusEvent("blur"));
    else byId("toolbar").dispatchEvent(new Event("pointercancel", { bubbles: true }));
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());
});

test("an element blur during a press does not end the press", () => {
    byId("slider").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    byId("toolbar").focus();
    byId("slider").focus(); // blurs the toolbar: a FocusEvent whose target is a node
    vi.runAllTimers();
    expect(document.activeElement).toBe(byId("slider"));
    byId("slider").dispatchEvent(new Event("pointerup", { bubbles: true }));
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());
});

test("a late programmatic refocus after a pointer action is corrected when it lands", () => {
    pointerPress(byId("toolbar"));
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());
    // e.g. a menu that restores focus to its trigger on a later timer
    byId("panel-tab").focus();
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());
});

test("Tab and keyboard activation enter focus-navigation mode; a pointer press leaves it", () => {
    expect(isFocusNavigationMode()).toBe(false);
    byId("panel-tab").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(isFocusNavigationMode()).toBe(true);
    byId("panel-tab").focus();
    vi.runAllTimers();
    expect(document.activeElement).toBe(byId("panel-tab"));

    byId("toolbar").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(isFocusNavigationMode()).toBe(false);

    byId("toolbar").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(isFocusNavigationMode()).toBe(true);
    byId("toolbar").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    byId("toolbar").dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(isFocusNavigationMode()).toBe(true);
});

/** Presses a key on the focused element. Returns the target a document listener, such as a hotkey, sees. */
function targetSeenForKey(key: string, page = document): EventTarget | null {
    let seen: EventTarget | null = null;
    const listener = (event: Event) => (seen = event.target);
    page.addEventListener("keydown", listener);
    const { KeyboardEvent } = page.defaultView!;
    page.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    page.removeEventListener("keydown", listener);
    return seen;
}

test.each(["Enter", " ", "ArrowRight"])(
    "the key %j right after a click counts as pressed on the board",
    (key) => {
        for (const id of ["radio", "toolbar", "slider"]) {
            pointerPress(byId(id));
            expect(document.activeElement).toBe(byId(id));
            expect(targetSeenForKey(key)).toBe(board());
            expect(document.activeElement).toBe(board());
            expect(isFocusNavigationMode()).toBe(false);
            vi.runAllTimers();
            expect(targetSeenForKey(key)).toBe(board());
        }
    },
);

test("an arrow key right after a click on a radio leaves its group alone", () => {
    const isPreventedAfterClick = (id: string, key: string) => {
        pointerPress(byId(id));
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        byId(id).dispatchEvent(event);
        return event.defaultPrevented;
    };
    expect(isPreventedAfterClick("radio", "ArrowRight")).toBe(true);
    expect(isPreventedAfterClick("radio", "Enter")).toBe(false);
    expect(isPreventedAfterClick("checkbox", "ArrowRight")).toBe(false);
});

test("a key right after a click stays with a text field and an open popup", () => {
    for (const id of ["move-input", "menu-item", "open-select"]) {
        pointerPress(byId(id));
        expect(targetSeenForKey("Enter")).toBe(byId(id));
        vi.runAllTimers();
        expect(document.activeElement).toBe(byId(id));
    }
});

test("Tab right after a click walks on from the control, and Enter then belongs to the control it reached", () => {
    pointerPress(byId("radio"));
    expect(targetSeenForKey("Tab")).toBe(byId("radio"));
    byId("toolbar").focus();
    expect(targetSeenForKey("Enter")).toBe(byId("toolbar"));
    vi.runAllTimers();
    expect(document.activeElement).toBe(byId("toolbar"));
});

test("Enter or Space in a text field, on the board or on the body is not keyboard activation", () => {
    for (const element of [
        byId("move-input"),
        byId("comment"),
        board(),
        document.body,
        document.documentElement,
    ]) {
        element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        element.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    }
    expect(isFocusNavigationMode()).toBe(false);
});

test("a stopped pointerdown still clears focus-navigation mode (capture phase)", () => {
    byId("toolbar").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    byId("toolbar").addEventListener("pointerdown", (event) => event.stopPropagation());
    byId("toolbar").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(isFocusNavigationMode()).toBe(false);
});

test("a board mount claim takes focus from a control and leaves it without a board", () => {
    byId("toolbar").focus();
    scheduleBoardFocusCheck();
    vi.runAllTimers();
    expect(document.activeElement).toBe(board());

    byId("board-tab-panel-tab-a").removeAttribute("id");
    byId("toolbar").focus();
    scheduleBoardFocusCheck();
    vi.runAllTimers();
    expect(document.activeElement).toBe(byId("toolbar"));
});

test("cleanup removes every listener, cancels a pending check and resets the mode", () => {
    byId("toolbar").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    byId("toolbar").focus();
    uninstall!();
    uninstall = null;
    expect(isFocusNavigationMode()).toBe(false);
    pointerPress(byId("panel-tab"));
    vi.runAllTimers();
    expect(document.activeElement).toBe(byId("panel-tab"));
    byId("toolbar").dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(isFocusNavigationMode()).toBe(false);
});

test("a key right after a click in the second window counts as pressed on its page root", () => {
    const second = openSecondDocument();
    vi.spyOn(second.page, "hasFocus").mockReturnValue(true);
    const button = second.page.createElement("button");
    second.page.body.append(button);
    try {
        pointerPress(button);
        expect(second.page.activeElement).toBe(button);
        expect(targetSeenForKey("Enter", second.page)).toBe(second.page.body);
        expect(isFocusNavigationMode()).toBe(false);
    } finally {
        second.close();
    }
});

test("a control clicked in the second window gives up its focus, a text field keeps it", () => {
    const second = openSecondDocument();
    vi.spyOn(second.page, "hasFocus").mockReturnValue(true);
    const button = second.page.createElement("button");
    const input = second.page.createElement("input");
    second.page.body.append(button, input);
    try {
        button.focus();
        scheduleBoardFocusCheck();
        vi.runAllTimers();
        expect(second.page.activeElement).toBe(second.page.body);
        expect(document.activeElement).not.toBe(board());
        input.focus();
        scheduleBoardFocusCheck();
        vi.runAllTimers();
        expect(second.page.activeElement).toBe(input);
    } finally {
        second.close();
    }
});
