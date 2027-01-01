import { MantineProvider } from "@mantine/core";
import { createStore, type PrimitiveAtom, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SecondWindowChanged } from "@/bindings";
import { createAreaTarget } from "@/components/tabs/areaTargets";
import {
  boardAbsentPanelsAtom,
  secondWindowStateAtom,
  secondWindowViewAtom,
} from "@/state/secondWindow";
import { installMatchMediaStub } from "@/tests/matchMedia";

type Listener = (event: { payload: SecondWindowChanged }) => void;
const mocks = vi.hoisted(() => ({
  listener: undefined as Listener | undefined,
  resize: undefined as ((next: unknown) => void) | undefined,
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {},
  tauriSubscriptions: {
    secondWindowChanged: async (listener: Listener) => {
      mocks.listener = listener;
      return () => undefined;
    },
  },
}));
vi.mock("@/state/atoms", async () => {
  const { atom } = await import("jotai");
  return { enginesAtom: atom<{ id: string; loaded: boolean }[] | undefined>(undefined) };
});
vi.mock("./lifecycle", async () => ({
  replaceWindowLayout: vi.fn(),
  restoreSecondWindow: vi.fn(),
  returnFromSecondWindow: vi.fn(),
  secondWindowClosedByUser: vi.fn(),
}));
vi.mock("@/components/assistant/PersonalCoachPanel", () => ({
  default: () => <p data-testid="coach-body" />,
}));
vi.mock("react-mosaic-component", () => ({
  MosaicWithoutDragDropContext: ({
    value,
    onChange,
    renderTile,
  }: {
    value: unknown;
    onChange: (next: unknown) => void;
    renderTile: (area: string, path: never[]) => ReactNode;
  }) => {
    mocks.resize = onChange;
    const tiles = (node: unknown): string[] => {
      if (typeof node === "string") return [node];
      const { first, second } = node as { first: unknown; second: unknown };
      return [first, second].flatMap(tiles);
    };
    return tiles(value).map((area) => <div key={area}>{renderTile(area, [])}</div>);
  },
}));

import { enginesAtom } from "@/state/atoms";
import { engineAreaId } from "@/state/boardArrangement";
import { replaceWindowLayout, returnFromSecondWindow, secondWindowClosedByUser } from "./lifecycle";
import SecondWindowHost from "./SecondWindowHost";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let windowRoot: HTMLDivElement;
let store: ReturnType<typeof createStore>;

beforeEach(async () => {
  vi.clearAllMocks();
  installMatchMediaStub();
  localStorage.clear();
  store = createStore();
  windowRoot = document.createElement("div");
  store.set(secondWindowStateAtom, {
    version: 1,
    layout: { direction: "row", first: "database", second: "coach" },
    screen: null,
  });
  const slots = new Map<string, HTMLDivElement>();
  store.set(secondWindowViewAtom, {
    window,
    root: windowRoot,
    portalRoot: document.createElement("div"),
    slot: (area) => {
      if (!slots.has(area)) slots.set(area, createAreaTarget(area));
      return slots.get(area)!;
    },
  });
  root = createRoot(document.createElement("div"));
  await render(false);
});

const render = (coachWithoutBoard: boolean) =>
  act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={store}>
          <SecondWindowHost
            coachWithoutBoard={coachWithoutBoard}
            openSettings={async () => undefined}
          />
        </Provider>
      </MantineProvider>,
    ),
  );

afterEach(async () => {
  await act(async () => root.unmount());
});

const shownAreas = () =>
  [...windowRoot.querySelectorAll<HTMLElement>("[data-board-area]")].map(
    (slot) => slot.dataset.boardArea,
  );

test("gives every area a slot in the window", () => {
  expect(shownAreas()).toEqual(["database", "coach"]);
});

test("leaves out a panel the open board does not have and keeps its place and size", async () => {
  const layout = {
    direction: "row",
    first: { direction: "column", first: "database", second: "coach", splitPercentage: 30 },
    second: "book",
    splitPercentage: 60,
  } as const;
  await act(async () => {
    store.set(secondWindowStateAtom, { version: 1, layout, screen: null });
    store.set(boardAbsentPanelsAtom, new Set(["book", "photo"] as const));
  });
  expect(shownAreas()).toEqual(["database", "coach"]);
  await act(async () => mocks.resize!({ ...layout.first, splitPercentage: 45 }));
  expect(store.get(secondWindowStateAtom).layout).toEqual({
    ...layout,
    first: { ...layout.first, splitPercentage: 45 },
  });
});

test("keeps the tiles when the open board has none of the panels, each with a way back", async () => {
  await act(async () => store.set(boardAbsentPanelsAtom, new Set(["database", "coach"] as const)));
  expect(shownAreas()).toEqual(["database", "coach"]);
  const resized = { direction: "row", first: "database", second: "coach", splitPercentage: 70 };
  await act(async () => mocks.resize!(resized));
  expect(store.get(secondWindowStateAtom).layout).toEqual(resized);
  await act(async () => {
    const coachTile = windowRoot.querySelector('[data-board-area="coach"]')!.parentElement!;
    coachTile.querySelector("button")!.click();
  });
  expect(returnFromSecondWindow).toHaveBeenLastCalledWith(store, "coach");
});

test("keeps the screen the window was last on", async () => {
  const screen = { name: "Dell", count: 2 };
  await act(async () => mocks.listener!({ payload: { change: { kind: "screen", screen } } }));
  expect(store.get(secondWindowStateAtom).screen).toEqual(screen);
  expect(secondWindowClosedByUser).not.toHaveBeenCalled();
  await act(async () => mocks.listener!({ payload: { change: { kind: "closed" } } }));
  expect(secondWindowClosedByUser).toHaveBeenCalledTimes(1);
});

test("keeps the sizes the user gave the panels", async () => {
  const next = { direction: "row", first: "database", second: "coach", splitPercentage: 70 };
  await act(async () => mocks.resize!(next));
  expect(store.get(secondWindowStateAtom).layout).toEqual(next);
});

test("draws the Coach itself only while no board does", async () => {
  const coach = () =>
    windowRoot.querySelector('[data-board-area="coach"] [data-testid="coach-body"]');
  expect(coach()).toBeNull();
  await render(true);
  await vi.waitFor(() => expect(coach()).not.toBeNull());
  await act(async () =>
    windowRoot
      .querySelector<HTMLButtonElement>('[data-panel-area="coach"] button[aria-label]')!
      .click(),
  );
  expect(returnFromSecondWindow).toHaveBeenCalledExactlyOnceWith(store, "coach");
  await render(false);
  expect(coach()).toBeNull();
});

test("a deleted engine loses its place, one that is switched off keeps it", async () => {
  const [off, gone] = ["off", "gone"].map(engineAreaId);
  await act(async () =>
    store.set(secondWindowStateAtom, {
      version: 1,
      layout: {
        direction: "row",
        first: "database",
        second: { direction: "column", first: off, second: gone },
      },
      screen: null,
    }),
  );
  expect(shownAreas()).toEqual(["database"]);
  // Nothing is decided before the engines are known.
  expect(replaceWindowLayout).not.toHaveBeenCalled();
  const engines = enginesAtom as unknown as PrimitiveAtom<{ id: string; loaded: boolean }[]>;
  await act(async () => store.set(engines, [{ id: "off", loaded: false }]));
  expect(replaceWindowLayout).toHaveBeenLastCalledWith(store, {
    direction: "row",
    first: "database",
    second: off,
  });
  // Its tile shows again only with the engine switched on.
  expect(shownAreas()).toEqual(["database"]);
  await act(async () => store.set(engines, [{ id: "off", loaded: true }]));
  expect(shownAreas()).toEqual(["database", off]);
});
