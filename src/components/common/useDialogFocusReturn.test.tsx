import { MantineProvider, Menu } from "@mantine/core";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import AppModal from "./AppModal";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (value: string) => value }) }));

let root: Root;
let host: HTMLDivElement;
let page: HTMLButtonElement;

beforeEach(() => {
  vi.useFakeTimers();
  installMatchMediaStub();
  installResizeObserverStub();
  host = document.createElement("div");
  page = document.createElement("button");
  document.body.append(page, host);
  root = createRoot(host);
  page.focus();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  page.remove();
  vi.useRealTimers();
});

const render = (content: ReactNode) => {
  act(() => root.render(<MantineProvider env="test">{content}</MantineProvider>));
};
const settle = () => act(() => vi.runAllTimers());

const dialog = (name: string, opened: boolean, children?: ReactNode) => (
  <AppModal key={name} opened={opened} onClose={() => {}} title={name}>
    <button type="button" data-in={name} data-autofocus>
      {name}
    </button>
    {children}
  </AppModal>
);
const inside = (name: string) => document.querySelector<HTMLElement>(`[data-in="${name}"]`);

test("a closed dialog gives the focus back", () => {
  render(dialog("a", false));
  render(dialog("a", true));
  settle();
  expect(document.activeElement).toBe(inside("a"));
  render(dialog("a", false));
  settle();
  expect(document.activeElement).toBe(page);
});

test("a dialog mounted open with an autoFocus field and unmounted open gives the focus back", () => {
  render(dialog("a", true, <input autoFocus />));
  settle();
  expect(document.activeElement).toBe(inside("a"));
  render(null);
  settle();
  expect(document.activeElement).toBe(page);
});

test("the focus that moved on after the closing stays", () => {
  const other = document.createElement("button");
  host.before(other);
  render(dialog("a", true));
  settle();
  render(dialog("a", false));
  other.focus();
  settle();
  expect(document.activeElement).toBe(other);
  other.remove();
});

test("a dialog over a dialog returns into the lower one", () => {
  render([dialog("a", true), dialog("b", false)]);
  settle();
  render([dialog("a", true), dialog("b", true)]);
  settle();
  expect(document.activeElement).toBe(inside("b"));
  render([dialog("a", true), dialog("b", false)]);
  settle();
  expect(document.activeElement).toBe(inside("a"));
});

test.each([
  ["a", "b"],
  ["b", "a"],
])("two dialogs that close together return to the page (%s first)", (first, second) => {
  const both = (a: boolean, b: boolean) =>
    [first, second].map((name) => dialog(name, name === "a" ? a : b));
  render(both(true, false));
  settle();
  render(both(true, true));
  settle();
  render(both(false, false));
  settle();
  expect(document.activeElement).toBe(page);
});

test("a dialog that replaces another keeps the focus and returns to the page", () => {
  render([dialog("a", true), dialog("b", false)]);
  settle();
  render([dialog("a", false), dialog("b", true)]);
  settle();
  expect(document.activeElement).toBe(inside("b"));
  render([dialog("a", false), dialog("b", false)]);
  settle();
  expect(document.activeElement).toBe(page);
});

test("a dialog chosen from a submenu returns to the button of the first menu", () => {
  const content = (menu: boolean, opened: boolean) => (
    <>
      <Menu opened={menu}>
        <Menu.Target>
          <button type="button" id="menu-button">
            menu
          </button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Sub>
            <Menu.Sub.Target>
              <Menu.Sub.Item data-in="sub">sub</Menu.Sub.Item>
            </Menu.Sub.Target>
            <Menu.Sub.Dropdown>
              <Menu.Item data-in="entry">entry</Menu.Item>
            </Menu.Sub.Dropdown>
          </Menu.Sub>
        </Menu.Dropdown>
      </Menu>
      {dialog("a", opened)}
    </>
  );
  render(content(true, false));
  settle();
  act(() => {
    inside("sub")!.focus();
    inside("sub")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  settle();
  expect(document.activeElement).toBe(inside("entry"));
  render(content(false, true));
  settle();
  expect(document.activeElement).toBe(inside("a"));
  render(content(false, false));
  settle();
  expect(document.activeElement?.textContent).toBe("menu");
});
