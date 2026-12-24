import { WorkspaceTabScope } from "@/state/tabScope";
import { MantineProvider } from "@mantine/core";
import dayjs from "dayjs";
import { Provider as JotaiProvider, createStore as createJotaiStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  activeTabAtom,
  explorerDatabaseFiltersAtom,
  localOptionsFamily,
  pinnedExplorerDatabaseFamily,
  tabsAtom,
} from "@/state/atoms";
import { explorerFiltersFor } from "@/state/explorerFilters";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { dragRangeSlider, rangeSliderThumbs } from "@/tests/rangeSliderDrag";
import type { DatabaseHandle, Player } from "@/bindings";

const mocks = vi.hoisted(() => ({
  searchPosition: vi.fn(),
  getPlayer: vi.fn(),
  getPlayers: vi.fn(),
  board: null as null | {
    draggable?: { deleteOnDropOff?: boolean };
    setBoardFen?: (fen: string) => void;
  },
  grid: null as null | { onPut: (fen: string) => void },
}));

function translate(key: string, options?: { count?: number }) {
  const labels: Record<string, string> = {
    "Board.Database.Local.Result": "Result",
    "Board.Database.Local.Elo.Min": "Minimum Elo",
    "Board.Database.Local.Elo.Max": "Maximum Elo",
  };
  if (labels[key]) return labels[key];
  return options?.count === undefined ? key : `${key}:${options.count}`;
}
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: translate }) }));

// The board widgets need a real layout engine; the stubs keep the props the editor wires.
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (props: NonNullable<typeof mocks.board>) => {
    mocks.board = props;
    return null;
  },
}));
vi.mock("@/components/boards/PiecesGrid", () => ({
  default: (props: NonNullable<typeof mocks.grid>) => {
    mocks.grid = props;
    return null;
  },
}));

vi.mock("@/platform/tauri", async () => {
  const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      searchPosition: mocks.searchPosition,
      getPlayer: mocks.getPlayer,
      getPlayers: mocks.getPlayers,
    },
  };
});

import { databaseHandleKey, NAME_SEARCH_DEBOUNCE_MS, searchPosition } from "@/utils/db";
import { useExplorerFilters } from "../useExplorerFilters";
import LocalFiltersForm from "./LocalFiltersForm";
import PositionSearchEditor from "./PositionSearchEditor";
import TimeClassToggles from "./TimeClassToggles";

/** The form, the time-class buttons and the position editor bound the way the board panel binds them. */
function LocalOptionsPanel({
  boardFen,
  database,
}: {
  boardFen: string;
  database: DatabaseHandle | null;
}) {
  const { filters, setFilters } = useExplorerFilters(database);
  return (
    <>
      {database && (
        <TimeClassToggles
          value={filters.time_classes}
          onChange={(time_classes) => setFilters((current) => ({ ...current, time_classes }))}
        />
      )}
      <LocalFiltersForm database={database} filters={filters} setFilters={setFilters} />
      <PositionSearchEditor boardFen={boardFen} />
    </>
  );
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = MockResizeObserver;

installMatchMediaStub();

const tabId = "22222222-2222-4222-8222-222222222222";
const tab = {
  name: "Tab 1",
  value: tabId,
  type: "analysis" as const,
  gameOrigin: { kind: "none" as const },
};
const databaseA: DatabaseHandle = { id: { id: "local" }, kind: "database" };
const databaseB: DatabaseHandle = { id: { id: "other-database" }, kind: "database" };
const playerA: Player = { id: 42, name: "A player", elo: 2000, game_count: 3 };
const playerB: Player = { ...playerA, name: "B player" };

describe("local explorer filters and position", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: ReturnType<typeof createJotaiStore>;
  const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");

  async function renderPanel(database: DatabaseHandle | null = databaseA) {
    await act(async () => {
      root.render(
        <JotaiProvider store={store}>
          <WorkspaceTabScope tabId={tabId}>
            <MantineProvider>
              <LocalOptionsPanel boardFen="8/8/8/8/8/8/8/8 w - - 0 1" database={database} />
            </MantineProvider>
          </WorkspaceTabScope>
        </JotaiProvider>,
      );
    });
  }

  function blitzButton() {
    return container.querySelector<HTMLButtonElement>('button[aria-label="TimeControl.Blitz"]')!;
  }

  function playerInput() {
    return container.querySelector<HTMLInputElement>(".mantine-Autocomplete-input")!;
  }

  async function enterPlayer(text: string) {
    await act(async () => {
      playerInput().focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        playerInput(),
        text,
      );
      playerInput().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(NAME_SEARCH_DEBOUNCE_MS));
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    sessionStorage.clear();
    // Saved filters hydrate from localStorage when the store first reads them.
    localStorage.clear();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    mocks.searchPosition.mockReset().mockResolvedValue([[], []]);
    mocks.getPlayer
      .mockReset()
      .mockImplementation(async (file: DatabaseHandle) =>
        databaseHandleKey(file) === databaseHandleKey(databaseA) ? playerA : playerB,
      );
    mocks.getPlayers.mockReset().mockResolvedValue({ data: [playerB], count: 1 });
    store = createJotaiStore();
    store.set(tabsAtom, [tab]);
    store.set(activeTabAtom, tabId);
    // These cases cover a pinned tab, whose filters are the tab's own options.
    store.set(pinnedExplorerDatabaseFamily(tabId), databaseA);
    store.set(localOptionsFamily(tabId), (q) => ({
      ...q,
      path: databaseA,
      fen: "8/8/8/8/8/8/8/8 w - - 0 1",
    }));
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await renderPanel();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    if (originalScroll) Object.defineProperty(Element.prototype, "scrollIntoView", originalScroll);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    vi.useRealTimers();
  });

  test("the position editor's buttons and board edits change the searched position", async () => {
    const searched = () => store.get(localOptionsFamily(tabId));
    // A piece dragged off the board is removed (CR-6): the editor asks for it and reports it.
    expect(mocks.board?.draggable?.deleteOnDropOff).toBe(true);
    await act(async () => mocks.board?.setBoardFen?.("4k3/8/8/8/8/8/8/4K3"));
    expect(searched().fen).toBe("4k3/8/8/8/8/8/8/4K3 w - - 0 1");
    await act(async () => mocks.grid?.onPut("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"));
    expect(searched().fen).toBe("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1");

    const buttonNamed = (name: string) =>
      Array.from(container.querySelectorAll("button")).find(
        (element) => element.textContent === name,
      )!;
    await act(async () => buttonNamed("Fen.Empty").click());
    expect(searched()).toMatchObject({ type: "partial", fen: "8/8/8/8/8/8/8/8" });
    await act(async () => buttonNamed("Board.Database.Local.CurrentPosition").click());
    expect(searched()).toMatchObject({ type: "exact", fen: "8/8/8/8/8/8/8/8 w - - 0 1" });
  });

  test("Similar structure searches the board's pawns only", async () => {
    await act(async () => {
      root.render(
        <JotaiProvider store={store}>
          <WorkspaceTabScope tabId={tabId}>
            <MantineProvider>
              <LocalOptionsPanel
                boardFen="4k3/pp6/8/8/8/8/PP3Q2/4K3 w - - 0 1"
                database={databaseA}
              />
            </MantineProvider>
          </WorkspaceTabScope>
        </JotaiProvider>,
      );
    });
    const similar = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent === "Board.Database.Local.SimilarStructure",
    )!;
    await act(async () => similar.click());
    expect(store.get(localOptionsFamily(tabId))).toMatchObject({
      type: "partial",
      fen: "8/pp6/8/8/8/8/PP6/8 w - - 0 1",
    });
  });

  test("captions the Elo band as applying to both players", () => {
    expect(container.textContent).toContain("Board.Database.Local.Elo.BothPlayers");
    expect(container.querySelectorAll(".mantine-RangeSlider-root")).toHaveLength(1);
  });

  test("names the Result combobox and both Elo slider thumbs", async () => {
    const result = container.querySelector<HTMLInputElement>(
      '[role="combobox"][aria-label="Result"]',
    )!;
    expect(result).toBeInstanceOf(HTMLInputElement);
    expect(result.getAttribute("aria-expanded")).toBe("false");
    await act(async () => result.click());
    expect(result.getAttribute("aria-expanded")).toBe("true");
    await act(async () => result.click());
    expect(result.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[role="slider"][aria-label="Minimum Elo"]')).not.toBeNull();
    expect(container.querySelector('[role="slider"][aria-label="Maximum Elo"]')).not.toBeNull();
  });

  test("re-selecting the current Result keeps it instead of storing null", async () => {
    const result = container.querySelector<HTMLInputElement>(
      '[role="combobox"][aria-label="Result"]',
    )!;
    await act(async () => result.click());
    const any = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (option) => option.textContent === "Board.Database.Local.Result.Any",
    );
    expect(any).toBeDefined();
    await act(async () => any!.click());
    expect(store.get(localOptionsFamily(tabId)).result).toBe("any");
  });

  test("clearing a typed From date empties the input and removes the filter", async () => {
    const input = container.querySelector<HTMLInputElement>('[placeholder="Common.StartDate"]')!;
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "2024-03-15",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(store.get(localOptionsFamily(tabId)).start_date).toBe("2024.03.15");
    expect(input.value).toBe("2024-03-15");
    await act(async () => input.blur());
    const clear = input
      .closest(".mantine-DateInput-wrapper")!
      .querySelector<HTMLButtonElement>("button")!;
    expect(clear).not.toBeNull();
    await act(async () => clear.click());
    expect(store.get(localOptionsFamily(tabId)).start_date).toBeUndefined();
    expect(input.value).toBe("");
  });

  test.each([
    ["Common.StartDate", "start_date"],
    ["Common.EndDate", "end_date"],
  ] as const)("%s takes only a complete typed date", async (placeholder, key) => {
    const input = container.querySelector<HTMLInputElement>(`[placeholder="${placeholder}"]`)!;
    const type = (text: string) =>
      act(async () => {
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          text,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    for (const text of ["1972", "24/12/2024"]) {
      await type(text);
      expect(store.get(localOptionsFamily(tabId))[key]).toBeUndefined();
    }
    await type("24.12.2024");
    expect(store.get(localOptionsFamily(tabId))[key]).toBe("2024.12.24");
    await act(async () => input.blur());
    expect(input.value).toBe("2024-12-24");
  });

  test("the colour control is disabled until a player of this database is selected", async () => {
    const colourInputs = () =>
      Array.from(
        container.querySelectorAll<HTMLInputElement>(".mantine-SegmentedControl-input"),
      ).filter((input) => input.value === "white" || input.value === "black");
    expect(container.textContent).toContain("Board.Database.Local.PlaysAs");
    expect(colourInputs()).toHaveLength(2);
    expect(colourInputs().every((input) => input.disabled)).toBe(true);
    await act(async () =>
      store.set(localOptionsFamily(tabId), (options) => ({
        ...options,
        player: 42,
        player_database: databaseHandleKey(databaseA),
      })),
    );
    expect(colourInputs().every((input) => !input.disabled)).toBe(true);
    await act(async () =>
      colourInputs()
        .find((input) => input.value === "black")!
        .click(),
    );
    expect(store.get(localOptionsFamily(tabId)).color).toBe("black");
    // A player stored for another database does not count as selected here.
    await renderPanel(databaseB);
    expect(colourInputs().every((input) => input.disabled)).toBe(true);
  });

  test("the position hint follows the selected match mode", async () => {
    expect(container.textContent).toContain("Board.Database.Local.Exact.Hint");
    expect(container.textContent).not.toContain("Board.Database.Local.Partial.Hint");
    await act(async () =>
      store.set(localOptionsFamily(tabId), (options) => ({ ...options, type: "partial" })),
    );
    expect(container.textContent).toContain("Board.Database.Local.Partial.Hint");
    expect(container.textContent).not.toContain("Board.Database.Local.Exact.Hint");
  });

  test("editing player 42 to a non-matching name clears the committed player filter", async () => {
    await act(async () =>
      store.set(localOptionsFamily(tabId), (options) => ({
        ...options,
        player: 42,
        player_database: databaseHandleKey(databaseA),
      })),
    );
    expect(playerInput().value).toBe("A player");
    await enterPlayer("Someone else");
    expect(store.get(localOptionsFamily(tabId)).player).toBeNull();
    expect(store.get(localOptionsFamily(tabId)).player_database).toBeUndefined();
    expect(playerInput().value).toBe("Someone else");
  });

  test("effective database B ignores A's stored player and path, then records a real B selection", async () => {
    await act(async () =>
      store.set(localOptionsFamily(tabId), (options) => ({
        ...options,
        player: 42,
        player_database: databaseHandleKey(databaseA),
      })),
    );
    expect(playerInput().value).toBe("A player");
    mocks.getPlayer.mockClear();
    await renderPanel(databaseB);
    expect(playerInput().value).toBe("");
    expect(mocks.getPlayer).not.toHaveBeenCalled();
    expect(store.get(localOptionsFamily(tabId)).path).toEqual(databaseA);

    await enterPlayer("B");
    expect(mocks.getPlayers.mock.lastCall?.[0]).toEqual(databaseB);
    const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (item) => item.textContent === "B player",
    );
    expect(option).toBeDefined();
    await act(async () => option!.click());
    expect(playerInput().value).toBe("B player");
    expect(store.get(localOptionsFamily(tabId))).toMatchObject({
      player: 42,
      player_database: databaseHandleKey(databaseB),
    });
    await searchPosition({ ...store.get(localOptionsFamily(tabId)), path: databaseB }, tabId);
    expect(mocks.searchPosition.mock.lastCall?.[0]).toEqual(databaseB);
    expect(mocks.searchPosition.mock.lastCall?.[1].player1).toBe(42);

    await enterPlayer("");
    expect(store.get(localOptionsFamily(tabId)).player).toBeNull();
    expect(store.get(localOptionsFamily(tabId)).player_database).toBeUndefined();
  });

  test("A to B to A resets suggestions and ignores a late A lookup while preserving the selection", async () => {
    let finishLookup!: (player: Player) => void;
    mocks.getPlayer.mockReturnValueOnce(
      new Promise((resolve) => {
        finishLookup = resolve;
      }),
    );
    await act(async () =>
      store.set(localOptionsFamily(tabId), (options) => ({
        ...options,
        player: 42,
        player_database: databaseHandleKey(databaseA),
      })),
    );
    await renderPanel(databaseB);
    await act(async () => finishLookup(playerA));
    expect(playerInput().value).toBe("");
    expect(
      mocks.getPlayer.mock.calls.every(
        ([file]) => databaseHandleKey(file) === databaseHandleKey(databaseA),
      ),
    ).toBe(true);
    await enterPlayer("B");
    expect(document.body.textContent).toContain("B player");
    await renderPanel(databaseA);
    expect(playerInput().value).toBe("A player");
    expect(
      Array.from(document.querySelectorAll('[role="option"]'), (option) => option.textContent),
    ).not.toContain("B player");
    expect(store.get(localOptionsFamily(tabId)).player).toBe(42);
  });

  test("the form no longer offers the fast-event switch; the Blitz button reaches the search", async () => {
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();

    await act(async () => {
      blitzButton().click();
    });

    expect(store.get(localOptionsFamily(tabId)).time_classes).toEqual(["blitz"]);
    expect(blitzButton().getAttribute("aria-pressed")).toBe("true");
    await searchPosition(store.get(localOptionsFamily(tabId)), tabId);
    expect(mocks.searchPosition.mock.calls[0][1].timeClasses).toEqual(["blitz"]);
  });

  test("the 3-year preset sets start_date to today minus three years and leaves end_date", async () => {
    const preset = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Board.Database.Local.LastYears:3",
    )!;

    await act(async () => {
      preset.click();
    });

    const options = store.get(localOptionsFamily(tabId));
    expect(options.start_date).toBe(dayjs().subtract(3, "year").format("YYYY.MM.DD"));
    expect(options.end_date).toBeUndefined();
  });

  describe("in a tab without a pin", () => {
    const saved = (database: DatabaseHandle) =>
      explorerFiltersFor(store.get(explorerDatabaseFiltersAtom), databaseHandleKey(database));

    beforeEach(async () => {
      await act(async () => store.set(pinnedExplorerDatabaseFamily(tabId), null));
    });

    test("an edit is saved for the database and leaves the tab's options alone", async () => {
      const tabOptions = store.get(localOptionsFamily(tabId));
      await act(async () => blitzButton().click());
      expect(saved(databaseA).time_classes).toEqual(["blitz"]);
      expect(saved(databaseB).time_classes).toBeUndefined();
      expect(store.get(localOptionsFamily(tabId))).toBe(tabOptions);
      expect(JSON.parse(localStorage.getItem("explorer-database-filters")!)).toEqual([
        {
          database: databaseHandleKey(databaseA),
          filters: { player: null, color: "white", result: "any", time_classes: ["blitz"] },
        },
      ]);
    });

    test("each database shows its own saved filters", async () => {
      const pressed = () => blitzButton().getAttribute("aria-pressed");
      await act(async () => blitzButton().click());
      expect(pressed()).toBe("true");
      await renderPanel(databaseB);
      expect(pressed()).toBe("false");
      await renderPanel(databaseA);
      expect(pressed()).toBe("true");
    });

    test("a selected player is saved for its database and reaches the search", async () => {
      await enterPlayer("B");
      const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
        (item) => item.textContent === "B player",
      );
      await act(async () => option!.click());
      expect(saved(databaseA).player).toBe(42);
      expect(store.get(localOptionsFamily(tabId)).player).toBeNull();
      await renderPanel(databaseB);
      expect(playerInput().value).toBe("");
    });

    test("clearing the last filter removes the database's saved entry", async () => {
      await act(async () => blitzButton().click());
      await act(async () => blitzButton().click());
      expect(store.get(explorerDatabaseFiltersAtom)).toEqual([]);
      expect(localStorage.getItem("explorer-database-filters")).toBe("[]");
    });

    test("without a database nothing is saved", async () => {
      await renderPanel(null);
      expect(container.querySelector('button[aria-label="TimeControl.Blitz"]')).toBeNull();
      expect(store.get(explorerDatabaseFiltersAtom)).toEqual([]);
    });
  });

  test("the form's own dropdowns render inside it, so using one is no click outside a popover", async () => {
    // Player suggestions.
    await enterPlayer("B");
    const suggestion = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (item) => item.textContent === "B player",
    )!;
    expect(container.contains(suggestion)).toBe(true);
    // Result options.
    const result = container.querySelector<HTMLInputElement>(
      '[role="combobox"][aria-label="Result"]',
    )!;
    await act(async () => result.click());
    const draw = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (option) => option.textContent === "Board.Analysis.Tablebase.Draw",
    )!;
    expect(container.contains(draw)).toBe(true);
    // Date calendar.
    const from = container.querySelector<HTMLInputElement>('[placeholder="Common.StartDate"]')!;
    await act(async () => {
      from.focus();
      from.click();
    });
    await act(async () => vi.advanceTimersByTimeAsync(300));
    const calendar = document.querySelector("[data-dates-dropdown]");
    expect(calendar).not.toBeNull();
    expect(container.contains(calendar)).toBe(true);
  });

  test("dragging the Elo slider keeps store elo unchanged until release", async () => {
    const slider = container.querySelector<HTMLElement>(".mantine-RangeSlider-root")!;
    await dragRangeSlider(
      slider,
      { from: 290, to: 200 },
      {
        beforeRelease: () => {
          expect(rangeSliderThumbs(slider)[1].getAttribute("aria-valuenow")).toBe("2000");
          expect(store.get(localOptionsFamily(tabId)).elo).toBeUndefined();
        },
      },
    );

    expect(store.get(localOptionsFamily(tabId)).elo).toEqual([0, 2000]);
  });
});
