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
const gameCommentsSwitch = () =>
  host.querySelector<HTMLInputElement>('[data-testid="coach-write-access-game-comments"] input')!;
const trainingSwitch = () =>
  host.querySelector<HTMLInputElement>('[data-testid="coach-write-access-training"] input')!;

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

  test("every switch is on by default, and each is stored on its own", async () => {
    const store = createStore();
    await render(store);
    expect(gameNotesSwitch().checked).toBe(true);
    expect(gameCommentsSwitch().checked).toBe(true);
    expect(trainingSwitch().checked).toBe(true);
    expect(host.querySelector('[data-testid="coach-write-access-unreadable"]')).toBeNull();
    await act(async () => gameNotesSwitch().click());
    expect(store.get(coachWritesAtom)).toEqual({
      version: 3,
      gameNotes: false,
      gameComments: true,
      training: true,
    });
    await act(async () => gameCommentsSwitch().click());
    expect(store.get(coachWritesAtom)).toEqual({
      version: 3,
      gameNotes: false,
      gameComments: false,
      training: true,
    });
    expect(JSON.parse(localStorage.getItem(COACH_WRITES_STORAGE_KEY)!)).toEqual({
      version: 3,
      gameNotes: false,
      gameComments: false,
      training: true,
    });
    await act(async () => gameNotesSwitch().click());
    expect(store.get(coachWritesAtom)).toEqual({
      version: 3,
      gameNotes: true,
      gameComments: false,
      training: true,
    });
  });

  test("the training switch is stored beside the game switches (area 3)", async () => {
    const store = createStore();
    await render(store);
    await act(async () => trainingSwitch().click());
    expect(store.get(coachWritesAtom)).toEqual({
      version: 3,
      gameNotes: true,
      gameComments: true,
      training: false,
    });
  });

  test("a stored version 1 shows its game-notes choice with game comments on", async () => {
    localStorage.setItem(COACH_WRITES_STORAGE_KEY, '{"version":1,"gameNotes":false}');
    const store = createStore();
    await render(store);
    expect(gameNotesSwitch().checked).toBe(false);
    expect(gameCommentsSwitch().checked).toBe(true);
  });

  test("an unreadable setting writes nothing, keeps its bytes and offers Reset", async () => {
    localStorage.setItem(COACH_WRITES_STORAGE_KEY, '{"version":2,"gameNotes":true}');
    const store = createStore();
    await render(store);
    expect(host.querySelector('[data-testid="coach-write-access-unreadable"]')).not.toBeNull();
    expect(gameNotesSwitch().checked).toBe(false);
    expect(gameNotesSwitch().disabled).toBe(true);
    expect(gameCommentsSwitch().checked).toBe(false);
    expect(gameCommentsSwitch().disabled).toBe(true);
    expect(trainingSwitch().checked).toBe(false);
    expect(trainingSwitch().disabled).toBe(true);
    expect(localStorage.getItem(COACH_WRITES_STORAGE_KEY)).toBe('{"version":2,"gameNotes":true}');
    const reset = [...host.querySelectorAll("button")].find(
      (node) => node.textContent === "Coach.WriteAccess.Reset",
    )!;
    await act(async () => reset.click());
    expect(store.get(coachWritesAtom)).toEqual({
      version: 3,
      gameNotes: true,
      gameComments: true,
      training: true,
    });
    expect(gameNotesSwitch().checked).toBe(true);
    expect(gameCommentsSwitch().checked).toBe(true);
  });
});
