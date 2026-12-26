import { act, memo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useHotkeyList, useHotkeys } from "./useHotkeys";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function press(init: KeyboardEventInit, target: Element = document.body) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => void target.dispatchEvent(event));
  return event;
}

type Options = Parameters<typeof useHotkeys>[2];

function Single({ keys, run, options }: { keys: string; run: () => void; options?: Options }) {
  useHotkeys(keys, run, options);
  return null;
}
function List({ keys, run }: { keys: string; run: () => void }) {
  useHotkeyList([[keys, run]]);
  return <input aria-label="field" />;
}

test.each([
  ["single", Single],
  ["list", List],
] as const)("%s: the German Z key fires z, and its Y key does not", (_, Shortcut) => {
  const run = vi.fn();
  act(() => root.render(<Shortcut keys="z" run={run} />));
  press({ key: "y", code: "KeyZ" });
  expect(run).not.toHaveBeenCalled();
  press({ key: "z", code: "KeyY" });
  expect(run).toHaveBeenCalledOnce();
});

test.each([
  ["single", Single],
  ["list", List],
] as const)("%s: changed keys replace the old ones, and unmounting ends both", (_, Shortcut) => {
  const run = vi.fn();
  act(() => root.render(<Shortcut keys="a" run={run} />));
  act(() => root.render(<Shortcut keys="semicolon" run={run} />));
  press({ key: "a", code: "KeyA" });
  expect(run).not.toHaveBeenCalled();
  press({ key: "ö", code: "Semicolon" });
  expect(run).toHaveBeenCalledOnce();
  act(() => root.render(null));
  press({ key: "ö", code: "Semicolon" });
  expect(run).toHaveBeenCalledOnce();
});

test("a hook with a ref listens inside its element only, editors included", () => {
  const run = vi.fn();
  const options = { enableOnContentEditable: true };
  function Inside() {
    const ref = useHotkeys<HTMLDivElement>("tab", run, options);
    return (
      <div ref={ref}>
        <span />
      </div>
    );
  }
  act(() => root.render(<Inside />));
  const editor = host.querySelector("span")!;
  // jsdom does not implement isContentEditable.
  Object.defineProperty(editor, "isContentEditable", { value: true });
  press({ key: "Tab", code: "Tab" });
  expect(run).not.toHaveBeenCalled();
  press({ key: "Tab", code: "Tab" }, editor);
  expect(run).toHaveBeenCalledOnce();
});

test.each([
  ["input", "enableOnFormTags"],
  ["textarea", "enableOnFormTags"],
  ["select", "enableOnFormTags"],
  ["div", "enableOnContentEditable"],
] as const)("a %s keeps its keys unless %s is set", (tag, option) => {
  const run = vi.fn();
  const field = host.appendChild(document.createElement(tag));
  if (tag === "div") Object.defineProperty(field, "isContentEditable", { value: true });
  const mount = host.appendChild(document.createElement("div"));
  const inner = createRoot(mount);
  act(() => inner.render(<Single keys="ctrl+k" run={run} options={{ preventDefault: true }} />));
  const left = press({ key: "k", code: "KeyK", ctrlKey: true }, field);
  expect(left.defaultPrevented).toBe(false);
  expect(run).not.toHaveBeenCalled();
  act(() => inner.render(<Single keys="ctrl+k" run={run} options={{ [option]: true }} />));
  press({ key: "k", code: "KeyK", ctrlKey: true }, field);
  expect(run).toHaveBeenCalledOnce();
  act(() => inner.unmount());
});

test("a disabled shortcut neither runs nor prevents, until it is enabled", () => {
  const run = vi.fn();
  const render = (enabled: boolean) =>
    act(() =>
      root.render(<Single keys="k" run={run} options={{ enabled, preventDefault: true }} />),
    );
  render(false);
  expect(press({ key: "k", code: "KeyK" }).defaultPrevented).toBe(false);
  render(true);
  expect(press({ key: "k", code: "KeyK" }).defaultPrevented).toBe(true);
  render(false);
  press({ key: "k", code: "KeyK" });
  expect(run).toHaveBeenCalledOnce();
});

test("a memo component's shortcut runs with the values of its latest render", () => {
  const seen: number[] = [];
  const Counter = memo(function Counter() {
    const [count, setCount] = useState(0);
    useHotkeys(
      "k",
      () => {
        seen.push(count);
        setCount(count + 1);
      },
      // The third press is ignored by the latest option.
      { ignoreEventWhen: () => count === 2 },
    );
    return null;
  });
  act(() => root.render(<Counter />));
  for (let presses = 0; presses < 3; presses++) press({ key: "k", code: "KeyK" });
  expect(seen).toEqual([0, 1]);
});

test("ignoreModifiers takes a character however it is typed", () => {
  const run = vi.fn();
  act(() => root.render(<Single keys="?" run={run} options={{ ignoreModifiers: true }} />));
  press({ key: "?", code: "Slash", shiftKey: true });
  expect(run).toHaveBeenCalledOnce();
});

test("only a matching press is prevented, ignored or passed on", () => {
  const run = vi.fn();
  const ignoreEventWhen = vi.fn(() => false);
  const options = { preventDefault: true, ignoreEventWhen };
  act(() => root.render(<Single keys="k" run={run} options={options} />));
  expect(press({ key: "j", code: "KeyJ" }).defaultPrevented).toBe(false);
  expect(ignoreEventWhen).not.toHaveBeenCalled();
  expect(press({ key: "k", code: "KeyK" }).defaultPrevented).toBe(true);
  expect(run).toHaveBeenCalledOnce();
  ignoreEventWhen.mockReturnValue(true);
  expect(press({ key: "k", code: "KeyK" }).defaultPrevented).toBe(false);
  expect(run).toHaveBeenCalledOnce();
});

test("the list prevents a matching press's default action, and no other", () => {
  act(() => root.render(<List keys="k" run={vi.fn()} />));
  expect(press({ key: "k", code: "KeyK" }).defaultPrevented).toBe(true);
  expect(press({ key: "j", code: "KeyJ" }).defaultPrevented).toBe(false);
});

test("the list survives an autofill event, which has no key", () => {
  const run = vi.fn();
  act(() => root.render(<List keys="k" run={run} />));
  const event = new Event("keydown", { bubbles: true });
  const failed = vi.fn();
  window.addEventListener("error", failed);
  document.documentElement.dispatchEvent(event);
  window.removeEventListener("error", failed);
  expect(failed).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

test("the list leaves a text field and an editor their keys", () => {
  const run = vi.fn();
  act(() => root.render(<List keys="k" run={run} />));
  const editor = document.createElement("div");
  // jsdom does not implement isContentEditable.
  Object.defineProperty(editor, "isContentEditable", { value: true });
  host.append(editor);
  press({ key: "k", code: "KeyK" }, editor);
  expect(press({ key: "k", code: "KeyK" }, host.querySelector("input")!).defaultPrevented).toBe(
    false,
  );
  expect(run).not.toHaveBeenCalled();
});
