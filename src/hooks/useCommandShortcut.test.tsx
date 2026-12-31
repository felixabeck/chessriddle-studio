import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useCommandShortcut } from "./useCommandShortcut";

vi.mock("@/platform/native", () => ({ platform: () => "linux" }));
vi.mock("@/components/files/notifyError", () => ({ notifyListenerError: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});

function Shortcut({ keys, run, enabled }: { keys: string; run: () => void; enabled: boolean }) {
  useCommandShortcut(keys, run, enabled);
  return null;
}

async function mount(keys = "ctrl+p", enabled = true) {
  const run = vi.fn();
  await act(async () => root.render(<Shortcut keys={keys} run={run} enabled={enabled} />));
  return run;
}

function press(target: Element, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "p",
    code: "KeyP",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

/** A rich-text editor; jsdom does not derive `isContentEditable`, `useHotkeys` reads it. */
function editor() {
  const element = document.createElement("div");
  element.contentEditable = "true";
  Object.defineProperty(element, "isContentEditable", { value: true });
  document.body.append(element);
  return element;
}

test("the shortcut runs its command and keeps the webview's own handling of the key from running", async () => {
  const run = await mount();
  const event = press(document.body);
  expect(run).toHaveBeenCalledOnce();
  expect(event.defaultPrevented).toBe(true);
});

test("a binding with a command modifier also acts from a text field and a rich-text editor", async () => {
  const run = await mount();
  const input = document.createElement("input");
  document.body.append(input);

  expect(press(input).defaultPrevented).toBe(true);
  expect(press(editor()).defaultPrevented).toBe(true);
  expect(run).toHaveBeenCalledTimes(2);
});

test("a plain-key binding never acts while typing", async () => {
  const run = await mount("p");
  const input = document.createElement("input");
  document.body.append(input);

  press(input, { ctrlKey: false });
  press(editor(), { ctrlKey: false });
  expect(run).not.toHaveBeenCalled();
  press(document.body, { ctrlKey: false });
  expect(run).toHaveBeenCalledOnce();
});

test("a held key runs the command once", async () => {
  const run = await mount();
  press(document.body);
  press(document.body, { repeat: true });
  expect(run).toHaveBeenCalledOnce();
});

test("a command that may repeat runs again while its key is held", async () => {
  const run = vi.fn();
  function Repeating() {
    useCommandShortcut("ctrl+p", run, true, { repeat: true });
    return null;
  }
  await act(async () => root.render(<Repeating />));
  press(document.body);
  press(document.body, { repeat: true });
  expect(run).toHaveBeenCalledTimes(2);
});

test("an open dialog keeps the key, and a disabled shortcut never acts", async () => {
  const run = await mount();
  const dialog = document.createElement("div");
  dialog.setAttribute("aria-modal", "true");
  const field = document.createElement("input");
  dialog.append(field);
  document.body.append(dialog);
  expect(press(field).defaultPrevented).toBe(false);
  expect(run).not.toHaveBeenCalled();

  dialog.remove();
  const disabled = await mount("ctrl+p", false);
  press(document.body);
  expect(disabled).not.toHaveBeenCalled();
});
