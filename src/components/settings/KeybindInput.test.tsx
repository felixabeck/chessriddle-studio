import { MantineProvider } from "@mantine/core";
import { Provider, createStore, useAtomValue } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { platform } from "@/platform/native";
import { keyMapAtom } from "@/state/keybinds";
import { catalogueI18n } from "@/tests/catalogues";
import { installMatchMediaStub } from "@/tests/matchMedia";
import KeybindInput from "./KeybindInput";

vi.mock("@/platform/native", () => ({ platform: vi.fn(() => "linux") }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  installMatchMediaStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

test.each([
  { os: "macos", expected: ["⌘", "⇧", "k"] },
  { os: "linux", expected: ["ctrl", "shift", "k"] },
] as const)("renders formatted keycaps in the settings button on $os", async ({ os, expected }) => {
  vi.mocked(platform).mockReturnValue(os);
  await act(async () => {
    root.render(
      <MantineProvider>
        <Provider store={createStore()}>
          <KeybindInput action="COPY_PGN" keybind={{ name: "Copy PGN", keys: "meta+shift+k" }} />
        </Provider>
      </MantineProvider>,
    );
  });

  const button = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Settings.Keybinds.Actions.COPY_PGN"]',
  );
  expect(button).not.toBeNull();
  expect([...button!.querySelectorAll("kbd")].map((keycap) => keycap.textContent)).toEqual(
    expected,
  );
});

test("the shortcut button is named by the action label in the active language", async () => {
  const i18n = await catalogueI18n("de-DE");
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <MantineProvider>
          <Provider store={createStore()}>
            <KeybindInput action="NEW_TAB" keybind={{ name: "New tab", keys: "ctrl+t" }} />
          </Provider>
        </MantineProvider>
      </I18nextProvider>,
    );
  });

  expect(host.querySelector("button")?.getAttribute("aria-label")).toBe("Neuer Tab");
});

async function startRecording() {
  const store = createStore();
  await act(async () => {
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <KeybindInput action="COPY_PGN" keybind={store.get(keyMapAtom).COPY_PGN} />
        </Provider>
      </MantineProvider>,
    );
  });
  const original = { ...store.get(keyMapAtom).COPY_PGN };
  const shortcutSelector = 'button[aria-label="Settings.Keybinds.Actions.COPY_PGN"]';

  await act(async () => {
    host.querySelector<HTMLButtonElement>(shortcutSelector)!.click();
  });
  expect(host.querySelector("kbd")?.textContent).toBe("Settings.Keybinds.PressAnyKey");

  return { store, original, shortcutSelector };
}

test("Escape cancels shortcut recording without changing the stored keybind", async () => {
  const { store, original, shortcutSelector } = await startRecording();
  expect(host.querySelector('button[aria-label="Common.Cancel"]')).not.toBeNull();
  expect(host.querySelector('button[aria-label="Common.Save"]')).not.toBeNull();

  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }),
    );
  });

  expect(host.querySelector(shortcutSelector)).not.toBeNull();
  expect(host.querySelector('button[aria-label="Common.Cancel"]')).toBeNull();
  expect(host.querySelector('button[aria-label="Common.Save"]')).toBeNull();
  expect(
    [...host.querySelectorAll("kbd")].some((keycap) =>
      /^esc(?:ape)?$/i.test(keycap.textContent ?? ""),
    ),
  ).toBe(false);
  expect(store.get(keyMapAtom).COPY_PGN).toEqual(original);
});

test("non-Escape keys are still recorded", async () => {
  await startRecording();

  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", code: "KeyK", bubbles: true }),
    );
  });

  expect([...host.querySelectorAll("kbd")].map((keycap) => keycap.textContent)).toEqual(["k"]);
  expect(host.querySelector('button[aria-label="Common.Cancel"]')).not.toBeNull();
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="Common.Save"]')?.disabled).toBe(
    false,
  );
});

test("unmounting while recording releases the keyboard", async () => {
  await startRecording();

  await act(async () => root.unmount());

  const event = new KeyboardEvent("keydown", {
    key: "a",
    code: "KeyA",
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});

/** Renders the rows for both arrow shortcuts from the live store and records for "Next move". */
async function recordForNextMove(press: { key: string; code: string }) {
  localStorage.removeItem("keybinds");
  const i18n = await catalogueI18n("en-US");
  const store = createStore();
  function Rows() {
    const keyMap = useAtomValue(keyMapAtom);
    return ["NEXT_MOVE", "PREVIOUS_MOVE"].map((action) => (
      <div key={action} data-action={action}>
        <KeybindInput action={action} keybind={keyMap[action]} />
      </div>
    ));
  }
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <MantineProvider>
          <Provider store={store}>
            <Rows />
          </Provider>
        </MantineProvider>
      </I18nextProvider>,
    );
  });
  const row = host.querySelector<HTMLElement>('[data-action="NEXT_MOVE"]')!;
  await act(async () => row.querySelector("button")!.click());
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { ...press, bubbles: true }));
  });
  const button = (name: string) =>
    [...row.querySelectorAll("button")].find(
      (candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === name,
    );
  return { store, row, button };
}

test("a shortcut another action holds is named, cannot be saved, and can be swapped", async () => {
  const { store, row, button } = await recordForNextMove({ key: "ArrowLeft", code: "ArrowLeft" });

  expect(row.querySelector('[role="status"]')?.textContent).toBe("Already used by: Previous move");
  expect(button("Save")?.disabled).toBe(true);
  expect(store.get(keyMapAtom).NEXT_MOVE.keys).toBe("arrowright");

  await act(async () => button("Swap shortcuts")!.click());

  expect(store.get(keyMapAtom).NEXT_MOVE.keys).toBe("left");
  expect(store.get(keyMapAtom).PREVIOUS_MOVE.keys).toBe("arrowright");
  expect(button("Cancel")).toBeUndefined();
  expect(host.textContent).not.toContain("Already used by");
});

test("a free shortcut is saved without a note or a swap", async () => {
  const { store, row, button } = await recordForNextMove({ key: "j", code: "KeyJ" });

  expect(row.querySelector('[role="status"]')?.textContent).toBe("");
  expect(button("Swap shortcuts")).toBeUndefined();
  await act(async () => button("Save")!.click());

  expect(store.get(keyMapAtom).NEXT_MOVE.keys).toBe("j");
  expect(store.get(keyMapAtom).PREVIOUS_MOVE.keys).toBe("arrowleft");
});

test("a taken shortcut offers no swap when the swap would leave a clash", async () => {
  const { store, row, button } = await recordForNextMove({ key: "ArrowLeft", code: "ArrowLeft" });
  await act(async () => {
    store.set(keyMapAtom, (keyMap) => ({
      ...keyMap,
      NEXT_BRANCH: { ...keyMap.NEXT_BRANCH, keys: "arrowright" },
    }));
  });

  expect(row.querySelector('[role="status"]')?.textContent).toBe("Already used by: Previous move");
  expect(button("Save")?.disabled).toBe(true);
  expect(button("Swap shortcuts")).toBeUndefined();
});

test("the Super key is kept as ctrl outside macOS, as it is shown", async () => {
  const { store, row, button } = await recordForNextMove({ key: "Meta", code: "MetaLeft" });
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "j", code: "KeyJ", bubbles: true }),
    );
  });
  expect([...row.querySelectorAll("kbd")].map((keycap) => keycap.textContent)).toEqual([
    "ctrl",
    "j",
  ]);
  await act(async () => button("Save")!.click());

  expect(store.get(keyMapAtom).NEXT_MOVE.keys).toBe("ctrl+j");
});

test("a clash already in the keymap is shown on both rows", async () => {
  const { store, button } = await recordForNextMove({ key: "j", code: "KeyJ" });
  await act(async () => button("Cancel")!.click());
  await act(async () => {
    store.set(keyMapAtom, (keyMap) => ({
      ...keyMap,
      NEXT_MOVE: { ...keyMap.NEXT_MOVE, keys: "left" },
    }));
  });

  expect(host.querySelector('[data-action="NEXT_MOVE"]')?.textContent).toContain(
    "Already used by: Previous move",
  );
  expect(host.querySelector('[data-action="PREVIOUS_MOVE"]')?.textContent).toContain(
    "Already used by: Next move",
  );
});
