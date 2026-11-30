import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useBoardClipboardShortcuts, useCopyPgnShortcut } from "./useBoardClipboardShortcuts";

const native = vi.hoisted(() => ({ platform: vi.fn(() => "macos") }));
vi.mock("@/platform/native", () => ({ platform: native.platform }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
const onCopy = vi.fn();
const onPaste = vi.fn();

function Shortcuts({ pasteEnabled = true }: { pasteEnabled?: boolean }) {
  useBoardClipboardShortcuts({
    copyKeys: "meta+k",
    pasteKeys: "meta+v",
    onCopy,
    onPaste,
    pasteEnabled,
  });
  return (
    <div>
      <div data-board-focus-target="" tabIndex={-1} data-testid="board">
        <span tabIndex={-1} data-testid="square" />
      </div>
      <button type="button" data-testid="control" />
      <textarea data-testid="comment" />
      <section aria-modal="true">
        <div data-board-focus-target="" tabIndex={-1} data-testid="dialog-board" />
      </section>
    </div>
  );
}

async function render(element: React.ReactElement) {
  await act(async () => root.render(element));
}

function byTestId(id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
}

function pasteOn(id: string): Event {
  const target = byTestId(id);
  act(() => target.focus());
  const event = new Event("paste", { bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  native.platform.mockReturnValue("macos");
  onCopy.mockReset();
  onPaste.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("on macOS a paste on the focused board pastes the game and takes the event", async () => {
  await render(<Shortcuts />);

  const event = pasteOn("board");
  expect(onPaste).toHaveBeenCalledOnce();
  expect(event.defaultPrevented).toBe(true);

  pasteOn("square");
  expect(onPaste).toHaveBeenCalledTimes(2);
});

test.each([
  ["a text field", "comment"],
  ["a control outside the board", "control"],
  ["a board inside a dialog", "dialog-board"],
])("on macOS a paste in %s is left alone", async (_label, id) => {
  await render(<Shortcuts />);

  const event = pasteOn(id);
  expect(onPaste).not.toHaveBeenCalled();
  expect(event.defaultPrevented).toBe(false);
});

test("on macOS a paste while pasting is blocked is left alone", async () => {
  await render(<Shortcuts pasteEnabled={false} />);

  pasteOn("board");
  expect(onPaste).not.toHaveBeenCalled();
});

test.each(["linux", "windows"])(
  "on %s the paste event never pastes a game: only the shortcut does",
  async (os) => {
    native.platform.mockReturnValue(os);
    await render(<Shortcuts />);

    const event = pasteOn("board");
    expect(onPaste).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  },
);

function Preview({ shown }: { shown: () => boolean }) {
  useCopyPgnShortcut({ keys: "meta+k", onCopy, isShown: shown });
  return null;
}

test("a copy shortcut asked whether its surface is shown copies only when it is", async () => {
  let shown = false;
  await render(<Preview shown={() => shown} />);
  const pressCopy = () =>
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

  pressCopy();
  expect(onCopy).not.toHaveBeenCalled();

  shown = true;
  pressCopy();
  expect(onCopy).toHaveBeenCalledOnce();
});
