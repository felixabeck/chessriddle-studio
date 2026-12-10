import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { COACH_WRITES_STORAGE_KEY, coachWritesAtom } from "@/state/atoms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { WriteAccessCard } from "./WriteAccessCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

async function render(store: ReturnType<typeof createStore>) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <WriteAccessCard />
        </Provider>
      </MantineProvider>,
    ),
  );
}

const gameNotesSwitch = () =>
  host.querySelector<HTMLInputElement>('[data-testid="coach-write-access-game-notes"] input')!;

describe("WriteAccessCard", () => {
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
  });

  test("game notes are on by default, and switching them off is stored", async () => {
    const store = createStore();
    await render(store);
    expect(gameNotesSwitch().checked).toBe(true);
    expect(host.querySelector('[data-testid="coach-write-access-unreadable"]')).toBeNull();
    await act(async () => gameNotesSwitch().click());
    expect(store.get(coachWritesAtom)).toEqual({ version: 1, gameNotes: false });
    expect(JSON.parse(localStorage.getItem(COACH_WRITES_STORAGE_KEY)!)).toEqual({
      version: 1,
      gameNotes: false,
    });
  });

  test("an unreadable setting writes nothing, keeps its bytes and offers Reset", async () => {
    localStorage.setItem(COACH_WRITES_STORAGE_KEY, '{"version":2,"gameNotes":true}');
    const store = createStore();
    await render(store);
    expect(host.querySelector('[data-testid="coach-write-access-unreadable"]')).not.toBeNull();
    expect(gameNotesSwitch().checked).toBe(false);
    expect(gameNotesSwitch().disabled).toBe(true);
    expect(localStorage.getItem(COACH_WRITES_STORAGE_KEY)).toBe('{"version":2,"gameNotes":true}');
    const reset = [...host.querySelectorAll("button")].find(
      (node) => node.textContent === "Coach.WriteAccess.Reset",
    )!;
    await act(async () => reset.click());
    expect(store.get(coachWritesAtom)).toEqual({ version: 1, gameNotes: true });
    expect(gameNotesSwitch().checked).toBe(true);
  });
});
