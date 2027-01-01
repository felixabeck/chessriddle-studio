import { MantineProvider } from "@mantine/core";
import { Provider, createStore, useAtomValue } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { platform } from "@/platform/native";
import { keyMapAtom } from "@/state/keybinds";
import { catalogueI18n } from "@/tests/catalogues";
import { matchesHotkey } from "@/utils/hotkeys";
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
  { os: "linux", expected: ["Ctrl", "Shift", "k"] },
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
async function recordForNextMove(press: KeyboardEventInit) {
  localStorage.removeItem("keybinds");
  const i18n = await catalogueI18n("en-US");
  const store = createStore();
  function Rows() {
    const keyMap = useAtomValue(keyMapAtom);
    return (["NEXT_MOVE", "PREVIOUS_MOVE"] as const).map((action) => (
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

  expect(row.querySelector('[role="status"]')?.textContent).toBe("←Already used by: Previous move");
  expect(button("Save")?.disabled).toBe(true);
  expect(store.get(keyMapAtom).NEXT_MOVE.keys).toBe("arrowright");

  await act(async () => button("Swap shortcuts")!.click());

  expect(store.get(keyMapAtom).NEXT_MOVE.keys).toBe("left");
  expect(store.get(keyMapAtom).PREVIOUS_MOVE.keys).toBe("arrowright");
  expect(button("Cancel")).toBeUndefined();
  expect(host.textContent).not.toContain("Already used by");
});

test.each([
  [{ key: "1", code: "Digit1", ctrlKey: true }, "Go to a tab"],
  [{ key: "9", code: "Digit9", altKey: true }, "Go to a tab"],
  [{ key: "F11", code: "F11" }, "Toggle Fullscreen"],
])("a fixed shortcut %o is named, cannot be saved and offers no swap", async (press, holder) => {
  const { store, row, button } = await recordForNextMove(press);

  expect(row.querySelector('[role="status"]')?.textContent).toContain(`Already used by: ${holder}`);
  expect(button("Save")?.disabled).toBe(true);
  expect(button("Swap shortcuts")).toBeUndefined();
  expect(store.get(keyMapAtom).NEXT_MOVE.keys).toBe("arrowright");
});

test("a free shortcut is saved without a note or a swap", async () => {
  const { store, row, button } = await recordForNextMove({ key: "j", code: "KeyJ" });

  expect(row.querySelector('[role="status"]')?.textContent).toBe("j");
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

  expect(row.querySelector('[role="status"]')?.textContent).toBe("←Already used by: Previous move");
  expect(button("Save")?.disabled).toBe(true);
  expect(button("Swap shortcuts")).toBeUndefined();
});

test("the Super key is kept as ctrl outside macOS, as it is shown", async () => {
  const { store, row, button } = await recordForNextMove({ key: "Meta", code: "MetaLeft" });
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "j", code: "KeyJ", metaKey: true, bubbles: true }),
    );
  });
  expect([...row.querySelectorAll("kbd")].map((keycap) => keycap.textContent)).toEqual([
    "Ctrl",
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

test("a fixed shortcut already stored by an earlier build is named on its row", async () => {
  const { store, button } = await recordForNextMove({ key: "j", code: "KeyJ" });
  await act(async () => button("Cancel")!.click());
  await act(async () => {
    store.set(keyMapAtom, (keyMap) => ({
      ...keyMap,
      NEXT_MOVE: { ...keyMap.NEXT_MOVE, keys: "ctrl+1" },
    }));
  });

  expect(host.querySelector('[data-action="NEXT_MOVE"]')?.textContent).toContain(
    "Already used by: Go to a tab",
  );
  expect(host.querySelector('[data-action="PREVIOUS_MOVE"]')?.textContent).not.toContain(
    "Already used by",
  );
});

test("a German keyboard records Ctrl+Y for Redo although Y sits on the US Z key", async () => {
  localStorage.removeItem("keybinds");
  const store = createStore();
  await act(async () => {
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <KeybindInput action="REDO" keybind={store.get(keyMapAtom).REDO} />
        </Provider>
      </MantineProvider>,
    );
  });
  await act(async () => host.querySelector("button")!.click());
  for (const init of [
    { key: "Control", code: "ControlLeft" },
    { key: "y", code: "KeyZ" },
  ]) {
    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { ...init, ctrlKey: true, bubbles: true }),
      );
    });
  }

  expect([...host.querySelectorAll("kbd")].map((keycap) => keycap.textContent)).toEqual([
    "Ctrl",
    "y",
  ]);
  const save = host.querySelector<HTMLButtonElement>('button[aria-label="Common.Save"]')!;
  expect(save.disabled).toBe(false);
  await act(async () => save.click());
  expect(store.get(keyMapAtom).REDO.keys).toBe("ctrl+y");
});

test("a recorded press runs no shortcut, and a key that cannot be one keeps the last", async () => {
  const { row } = await recordForNextMove({ key: "j", code: "KeyJ" });
  const elsewhere = vi.fn();
  document.addEventListener("keydown", elsewhere);
  try {
    expect((await press({ key: "h", code: "KeyH" })).defaultPrevented).toBe(true);
    await press({ key: "AltGraph", code: "AltRight" });
  } finally {
    document.removeEventListener("keydown", elsewhere);
  }
  expect(elsewhere).not.toHaveBeenCalled();
  expect([...row.querySelectorAll("kbd")].map((keycap) => keycap.textContent)).toEqual(["h"]);
});

test("a second press replaces the first", async () => {
  const { row, button } = await recordForNextMove({ key: "j", code: "KeyJ" });
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "h", code: "KeyH", bubbles: true }),
    );
  });
  expect([...row.querySelectorAll("kbd")].map((keycap) => keycap.textContent)).toEqual(["h"]);
  expect(button("Save")?.disabled).toBe(false);
});

/** Presses a key where the focus is and returns the event. */
async function press(init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => void (document.activeElement ?? document.body).dispatchEvent(event));
  return event;
}

const TAB = { key: "Tab", code: "Tab" };
const ENTER = { key: "Enter", code: "Enter" };
const SHIFT = { key: "Shift", code: "ShiftLeft", shiftKey: true };
const keycaps = (row: Element) => [...row.querySelectorAll("kbd")].map((cap) => cap.textContent);

test("recording focuses the row's named recorder, and a press puts the keys in its status", async () => {
  const { row } = await recordForNextMove(SHIFT);
  const recorder = row.querySelector('[role="group"]')!;

  expect(document.activeElement).toBe(recorder);
  expect(recorder.getAttribute("aria-label")).toBe("Next move");
  await press({ key: "Y", code: "KeyY", ctrlKey: true, shiftKey: true });
  expect(row.querySelector('[role="status"]')?.textContent).toBe("Ctrl+Shift+y");
});

test("Tab is recorded first, also after Shift alone, and then moves on", async () => {
  const { row } = await recordForNextMove(SHIFT);

  expect((await press({ ...TAB, shiftKey: true })).defaultPrevented).toBe(true);
  expect(keycaps(row)).toEqual(["Shift", "Tab"]);

  expect((await press(TAB)).defaultPrevented).toBe(false);
  await press(SHIFT);
  expect((await press({ ...TAB, shiftKey: true })).defaultPrevented).toBe(false);
  expect(keycaps(row)).toEqual(["Shift", "Tab"]);

  expect((await press({ ...TAB, ctrlKey: true })).defaultPrevented).toBe(true);
  expect(keycaps(row)).toEqual(["Ctrl", "Tab"]);
});

test("Enter presses a control reached with the keyboard, any other press still replaces", async () => {
  const { row, button } = await recordForNextMove({ key: "j", code: "KeyJ" });
  await act(async () => button("Save")!.focus());

  expect((await press(ENTER)).defaultPrevented).toBe(false);
  expect((await press({ key: " ", code: "Space" })).defaultPrevented).toBe(false);
  expect(keycaps(row)).toEqual(["j"]);

  await press({ key: "ArrowLeft", code: "ArrowLeft" });
  expect(button("Save")?.disabled).toBe(true);
  // Save went out of reach with the focus on it.
  expect(document.activeElement).toBe(row.querySelector('[role="group"]'));
  await press(ENTER);
  expect(keycaps(row)).toEqual(["Enter"]);
});

test("a key still held down is not recorded", async () => {
  const { row } = await recordForNextMove(SHIFT);
  expect((await press({ ...ENTER, repeat: true })).defaultPrevented).toBe(true);
  expect(keycaps(row)).toEqual(["Shift"]);
  await press(TAB);
  expect((await press({ ...TAB, repeat: true })).defaultPrevented).toBe(true);
});

test.each(["Save", "Cancel", "Swap shortcuts", "Escape"])(
  "%s gives the focus back to the row's button",
  async (end) => {
    const { row, button } = await recordForNextMove(
      end === "Swap shortcuts"
        ? { key: "ArrowLeft", code: "ArrowLeft" }
        : { key: "j", code: "KeyJ" },
    );
    if (end === "Escape") await press({ key: "Escape", code: "Escape" });
    else await act(async () => button(end)!.click());

    expect(button("Next move")).toBeDefined();
    expect(document.activeElement).toBe(row.querySelector("button"));
  },
);

test("starting a second row ends the first without taking the focus back", async () => {
  const { row } = await recordForNextMove({ key: "j", code: "KeyJ" });
  const other = host.querySelector<HTMLElement>('[data-action="PREVIOUS_MOVE"]')!;
  await act(async () => other.querySelector("button")!.click());

  expect(row.querySelector('[role="group"]')).toBeNull();
  expect(document.activeElement).toBe(other.querySelector('[role="group"]'));
  await press({ key: "h", code: "KeyH" });
  expect(keycaps(row)).toEqual(["→"]);
  expect(keycaps(other)).toEqual(["h"]);
});

test("a pointer press inside the recorder keeps recording, one outside ends it after its click", async () => {
  const { row } = await recordForNextMove({ key: "j", code: "KeyJ" });
  const pointer = (type: string, target: Element) =>
    act(async () => void target.dispatchEvent(new Event(type, { bubbles: true })));
  const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 5))));
  const isRecording = () => row.querySelector('[role="group"]') !== null;

  await pointer("pointerdown", row.querySelector("kbd")!);
  await pointer("pointerup", row.querySelector("kbd")!);
  await settle();
  expect(isRecording()).toBe(true);

  await pointer("pointerdown", document.body);
  expect(isRecording()).toBe(true);
  await pointer("pointerup", document.body);
  await settle();
  expect(isRecording()).toBe(false);
  expect(document.activeElement).toBe(document.body);
  expect((await press({ key: "a", code: "KeyA" })).defaultPrevented).toBe(false);
});

test("a key pressed after a pointer press outside without a release is not recorded", async () => {
  const { row } = await recordForNextMove({ key: "j", code: "KeyJ" });
  await act(
    async () =>
      void document.documentElement.dispatchEvent(new Event("pointerdown", { bubbles: true })),
  );
  expect((await press({ key: "a", code: "KeyA" })).defaultPrevented).toBe(false);
  expect(row.querySelector('[role="group"]')).toBeNull();
});

test("a key named by its place shows what it typed, until another shortcut takes its place", async () => {
  const { store, row, button } = await recordForNextMove({
    key: "-",
    code: "Slash",
    ctrlKey: true,
  });
  expect(keycaps(row)).toEqual(["Ctrl", "-"]);
  expect(row.querySelector('[role="status"]')?.textContent).toBe("Ctrl+-");
  await act(async () => button("Save")!.click());
  expect(keycaps(row)).toEqual(["Ctrl", "-"]);

  // After a restart the sign is still there, and the same press still fires.
  const restarted = createStore();
  restarted.sub(keyMapAtom, () => {})();
  const { NEXT_MOVE } = restarted.get(keyMapAtom);
  expect(NEXT_MOVE).toEqual({ name: "Next move", keys: "ctrl+slash", label: "-" });
  expect(
    matchesHotkey(
      NEXT_MOVE.keys,
      new KeyboardEvent("keydown", { key: "-", code: "Slash", ctrlKey: true }),
    ),
  ).toBe(true);

  await act(async () => button("Next move")!.click());
  await press({ key: "ArrowLeft", code: "ArrowLeft" });
  await act(async () => button("Swap shortcuts")!.click());
  expect(keycaps(row)).toEqual(["←"]);
  const previousRow = host.querySelector('[data-action="PREVIOUS_MOVE"]')!;
  expect(keycaps(previousRow)).toEqual(["Ctrl", "-"]);

  await act(async () => previousRow.querySelector("button")!.click());
  await press({ key: "j", code: "KeyJ" });
  await act(async () =>
    previousRow.querySelector<HTMLButtonElement>('button[aria-label="Save"]')!.click(),
  );
  expect(keycaps(previousRow)).toEqual(["j"]);
  expect(store.get(keyMapAtom).PREVIOUS_MOVE.label).toBeUndefined();
});

test("the key + is one keycap", async () => {
  const { row, button } = await recordForNextMove({ key: "+", code: "BracketRight" });
  expect(keycaps(row)).toEqual(["+"]);
  await act(async () => button("Save")!.click());
  expect(keycaps(row)).toEqual(["+"]);
});
