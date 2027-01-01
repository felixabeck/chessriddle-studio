import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { defaultKeyMap, type KeyMap, keyMapAtom } from "@/state/keybinds";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { ResetShortcutsAction } from "./ResetShortcutsAction";

vi.mock("@/platform/native", () => ({
  platform: () => "linux",
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let root: Root;
let host: HTMLDivElement;
let store: ReturnType<typeof createStore>;

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createStore();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
});

const withKeys = (keys: string): KeyMap => ({
  ...defaultKeyMap,
  REDO: { ...defaultKeyMap.REDO, keys },
});

async function render(keyMap: KeyMap) {
  store.set(keyMapAtom, keyMap);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <ResetShortcutsAction />
        </MantineProvider>
      </Provider>,
    ),
  );
}

const icon = () =>
  host.querySelector<HTMLButtonElement>('button[aria-label="Settings.Keybinds.ResetAll"]')!;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

async function answer(label: string) {
  const button = [...dialog()!.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === label,
  )!;
  await act(async () => button.click());
}

test("a click asks first, and Cancel keeps the player's shortcuts", async () => {
  await render(withKeys("ctrl+y"));
  await act(async () => icon().click());

  expect(dialog()?.textContent).toContain("Settings.Keybinds.ResetAll.Title");
  expect(dialog()?.textContent).toContain("Settings.Keybinds.ResetAll.Desc");
  expect(store.get(keyMapAtom).REDO.keys).toBe("ctrl+y");

  await answer("Common.Cancel");
  expect(dialog()).toBeNull();
  expect(store.get(keyMapAtom).REDO.keys).toBe("ctrl+y");
  expect(JSON.parse(localStorage.getItem("keybinds")!).REDO.keys).toBe("ctrl+y");
  expect(icon().disabled).toBe(false);
});

test("the confirmed reset restores every default and turns the icon off", async () => {
  await render(withKeys("ctrl+y"));
  await act(async () => icon().click());
  await answer("Settings.Keybinds.ResetAll");

  expect(dialog()).toBeNull();
  expect(store.get(keyMapAtom)).toEqual(defaultKeyMap);
  expect(localStorage.getItem("keybinds")).toBeNull();
  expect(icon().disabled).toBe(true);
});

test.each([
  ["untouched defaults", defaultKeyMap.REDO.keys],
  ["a default recorded again in another order", "shift+ctrl+z"],
])("the icon is off with %s", async (_, keys) => {
  await render(withKeys(keys));
  expect(icon().disabled).toBe(true);
});
