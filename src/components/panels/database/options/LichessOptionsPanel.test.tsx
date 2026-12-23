import { MantineProvider } from "@mantine/core";
import { Provider as JotaiProvider, createStore as createJotaiStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { lichessOptionsAtom } from "@/state/atoms";
import { NAME_SEARCH_DEBOUNCE_MS } from "@/utils/db";
import { installMatchMediaStub } from "@/tests/matchMedia";
import LichessOptionsPanel from "./LichessOptionsPanel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = MockResizeObserver;

installMatchMediaStub();

describe("LichessOptionsPanel filters", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: ReturnType<typeof createJotaiStore>;
  const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");

  beforeEach(async () => {
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    store = createJotaiStore();
    store.set(lichessOptionsAtom, {
      ratings: [2200, 2500],
      speeds: ["blitz"],
      player: "DrNykterstein",
      color: "white",
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <JotaiProvider store={store}>
          <MantineProvider>
            <LichessOptionsPanel />
          </MantineProvider>
        </JotaiProvider>,
      );
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    if (originalScroll) Object.defineProperty(Element.prototype, "scrollIntoView", originalScroll);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  });

  const colourInputs = () =>
    Array.from(
      container.querySelectorAll<HTMLInputElement>(".mantine-SegmentedControl-input"),
    ).filter((input) => input.value === "white" || input.value === "black");

  test("choosing the other colour stores it and re-selecting keeps it", async () => {
    const black = colourInputs().find((input) => input.value === "black")!;
    await act(async () => black.click());
    expect(store.get(lichessOptionsAtom)).toMatchObject({
      player: "DrNykterstein",
      color: "black",
    });
    await act(async () => black.click());
    expect(store.get(lichessOptionsAtom).color).toBe("black");
  });

  test.each([undefined, "", " "])(
    "the colour control is disabled while the player is %j",
    async (player) => {
      expect(colourInputs()).toHaveLength(2);
      expect(colourInputs().every((input) => !input.disabled)).toBe(true);
      await act(async () => store.set(lichessOptionsAtom, (options) => ({ ...options, player })));
      expect(colourInputs().every((input) => input.disabled)).toBe(true);
    },
  );

  test("orders the filters like the local panel and uses its wording", () => {
    const text = container.textContent ?? "";
    const positions = [
      "Board.Database.Local.Player",
      "Board.Database.Local.PlaysAs",
      "Common.From",
      "Common.To",
      "Board.Database.AverageRating",
      "Board.Database.TimeControl",
    ].map((key) => text.indexOf(key));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(text).not.toContain("Common.Since");
    expect(text).not.toContain("Board.Database.Local.Color");
  });

  describe("the player name", () => {
    let stored: (string | undefined)[];
    const field = () =>
      container.querySelector<HTMLInputElement>('[placeholder="Home.Accounts.Username"]')!;
    const type = async (text: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          field(),
          text,
        );
        field().dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const pause = () => act(async () => vi.advanceTimersByTimeAsync(NAME_SEARCH_DEBOUNCE_MS));

    beforeEach(() => {
      vi.useFakeTimers();
      stored = [];
      let last = store.get(lichessOptionsAtom).player;
      store.sub(lichessOptionsAtom, () => {
        const { player } = store.get(lichessOptionsAtom);
        if (player !== last) stored.push(player);
        last = player;
      });
    });
    afterEach(() => vi.useRealTimers());

    test("typed letter by letter is stored once, trimmed, after a pause", async () => {
      for (const text of ["M", "Ma", "Mag", "Mag "]) await type(text);
      expect(stored).toEqual([]);
      await pause();
      expect(stored).toEqual(["Mag"]);
      expect(field().value).toBe("Mag ");
    });

    test("typing continues after a stored pause", async () => {
      await type("Mag");
      await pause();
      await type("Magnus");
      expect(field().value).toBe("Magnus");
      await pause();
      expect(stored).toEqual(["Mag", "Magnus"]);
    });

    test.each([
      ["Enter", () => new KeyboardEvent("keydown", { key: "Enter", bubbles: true })],
      ["leaving the field", () => new FocusEvent("focusout", { bubbles: true })],
    ])("%s stores the name at once and only once", async (_name, event) => {
      await type(" Magnus ");
      await act(async () => field().dispatchEvent(event()));
      expect(stored).toEqual(["Magnus"]);
      expect(field().value).toBe("Magnus");
      await pause();
      expect(stored).toEqual(["Magnus"]);
    });

    test("closing the filters stores a name still waiting", async () => {
      await type("Magnus");
      await act(async () => root.render(null));
      expect(stored).toEqual(["Magnus"]);
    });

    test("an emptied field clears the player", async () => {
      await type("");
      await pause();
      expect(stored).toEqual([undefined]);
    });

    test("a rating chosen while the name waits is stored at once and survives it", async () => {
      await type("Magnus");
      const rating = Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "1800",
      )!;
      await act(async () => rating.click());
      expect(store.get(lichessOptionsAtom).ratings).toEqual([2200, 2500, 1800]);
      expect(stored).toEqual([]);
      await pause();
      expect(store.get(lichessOptionsAtom)).toMatchObject({
        player: "Magnus",
        ratings: [2200, 2500, 1800],
      });
    });

    test("a player replaced from elsewhere replaces the typed text", async () => {
      await type("Magnus");
      await act(async () =>
        store.set(lichessOptionsAtom, (options) => ({ ...options, player: "Other" })),
      );
      expect(field().value).toBe("Other");
      await pause();
      expect(stored).toEqual(["Other"]);
    });
  });

  // 00:30 on 1 January in Berlin is still 31 December in UTC: the stored day must be the local one.
  test("a year shortcut stores the local calendar day as a UTC day and leaves the end alone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 0, 1, 0, 30));
      const preset = Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "Board.Database.Local.LastYears:3",
      )!;
      await act(async () => preset.click());
      const { since, until } = store.get(lichessOptionsAtom);
      expect(since?.toISOString()).toBe("2023-01-01T00:00:00.000Z");
      expect(until).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
