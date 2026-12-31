import { FocusTrap, MantineProvider, Menu } from "@mantine/core";
import { setFocusDocument } from "@mantine/hooks";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";

// Covers the `useFocusTrap` and `useFocusReturn` parts of patches/@mantine__hooks@8.3.14.patch.
// That a trap works in the second window shows only in e2e/second-window.spec.ts: under
// NODE_ENV "test" Mantine does not look at styles, which is where it failed.

let host: HTMLDivElement;
let outside: HTMLButtonElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  outside = document.createElement("button");
  document.body.append(host, outside);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  outside.remove();
  vi.useRealTimers();
});

const render = (active: boolean) =>
  act(() =>
    root.render(
      <FocusTrap active={active}>
        <div>
          <button type="button">inside</button>
        </div>
      </FocusTrap>,
    ),
  );

test("an active trap focuses its content", () => {
  render(true);
  act(() => vi.runAllTimers());
  expect(document.activeElement).toBe(host.querySelector("button"));
});

test("a trap that ends before it has focused leaves focus alone", () => {
  render(true);
  render(false);
  outside.focus();
  act(() => vi.runAllTimers());
  expect(document.activeElement).toBe(outside);
});

test("a trap that starts again focuses its content", () => {
  render(true);
  render(false);
  outside.focus();
  render(true);
  act(() => vi.runAllTimers());
  expect(document.activeElement).toBe(host.querySelector("button"));
});

test("a Tab pressed in another document leaves the trap alone", () => {
  render(true);
  act(() => vi.runAllTimers());
  const other = document.implementation.createHTMLDocument();
  // As the bridge of the second window does it: the main document's listeners hear both windows.
  const forward = (event: Event) => {
    const mirrored = new KeyboardEvent("keydown", { key: "Tab", cancelable: true });
    Object.defineProperty(mirrored, "target", { value: event.target });
    document.dispatchEvent(mirrored);
    if (mirrored.defaultPrevented) event.preventDefault();
  };
  other.addEventListener("keydown", forward);
  const pressTab = (target: Element) => {
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(pressTab(other.body)).toBe(false);
  expect(pressTab(host.querySelector("button")!)).toBe(true);
});

const renderMenu = (opened: boolean) =>
  act(() =>
    root.render(
      <MantineProvider env="test">
        <Menu opened={opened} withinPortal={false}>
          <Menu.Target>
            <button type="button">menu</button>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item>entry</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </MantineProvider>,
    ),
  );

function openedMenu() {
  installMatchMediaStub();
  installResizeObserverStub();
  renderMenu(false);
  const button = host.querySelector("button")!;
  button.focus();
  renderMenu(true);
  act(() => vi.runAllTimers());
  expect(document.activeElement?.closest('[role="menu"]')).not.toBeNull();
  return button;
}

test("a closing menu gives the focus back to its button", () => {
  const button = openedMenu();
  renderMenu(false);
  act(() => vi.runAllTimers());
  expect(document.activeElement).toBe(button);
});

test("a closing menu leaves the focus where it has moved since", () => {
  openedMenu();
  renderMenu(false);
  outside.focus();
  act(() => vi.runAllTimers());
  expect(document.activeElement).toBe(outside);
});

test("a menu notes the focus of the document the player works in", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const page = frame.contentDocument!;
  const other = page.createElement("button");
  page.body.append(other);
  setFocusDocument(() => page);
  try {
    installMatchMediaStub();
    installResizeObserverStub();
    renderMenu(false);
    other.focus();
    renderMenu(true);
    act(() => vi.runAllTimers());
    other.blur();
    renderMenu(false);
    act(() => vi.runAllTimers());
    expect(page.activeElement).toBe(other);
  } finally {
    setFocusDocument(() => document);
    frame.remove();
  }
});
