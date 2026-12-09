import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test } from "vitest";
import type { DatabaseHandle, GameListQuery } from "@/bindings";
import {
  clearGameSelection,
  createMemoryDatabaseViewStore,
  gameSelectionStore,
} from "@/state/store/database";
import type { SuccessDatabaseInfo } from "@/utils/db";
import {
  isGameSelected,
  nativeGameSelection,
  rangeGames,
  selectedGameCount,
  toggleGame,
  useGameSelection,
} from "./useGameSelection";

const VIEW = "selection-view";
/** This test's database tab view, kept in memory. */
const viewStore = createMemoryDatabaseViewStore(VIEW);

const records = [1, 2, 3, 4, 5].map((id) => ({ id }));
const file = { id: { id: "club" }, kind: "database" } as DatabaseHandle;
const query: GameListQuery = {
  options: { skipCount: false, sort: "date", direction: "asc", page: 2, pageSize: 25 },
};

const mounted: (() => void)[] = [];

/** Renders `hook` in a probe component; `rerender` passes new props. Unmounted after each test. */
function renderHook<P, R>(hook: (props: P) => R, initialProps: P) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const result = { current: undefined as R };
  function Probe({ props }: { props: P }) {
    result.current = hook(props);
    return null;
  }
  act(() => root.render(<Probe props={initialProps} />));
  let live = true;
  const unmount = () => {
    if (!live) return;
    live = false;
    act(() => root.unmount());
    host.remove();
  };
  mounted.push(unmount);
  return {
    result,
    rerender: (props: P) => act(() => root.render(<Probe props={props} />)),
    unmount,
  };
}

describe("selection rules", () => {
  test("Ctrl/Cmd-click starts from the single selected row and toggles", () => {
    const two = toggleGame(null, 3, 1);
    expect(two).toEqual({ kind: "ids", ids: [1, 3], anchor: 3 });
    expect(toggleGame(two, 1, 3)).toEqual({ kind: "ids", ids: [3], anchor: 1 });
  });

  test("Ctrl/Cmd-click in an every-result selection removes and restores a game", () => {
    const removed = toggleGame({ kind: "all", except: [] }, 4, undefined);
    expect(removed).toEqual({ kind: "all", except: [4] });
    expect(isGameSelected(removed, 4)).toBe(false);
    expect(toggleGame(removed, 4, undefined)).toEqual({ kind: "all", except: [] });
  });

  test("Shift-click selects the loaded rows between the anchor and the row, either way", () => {
    expect(rangeGames(records, 2, 4)).toEqual({ kind: "ids", ids: [2, 3, 4], anchor: 2 });
    expect(rangeGames(records, 4, 2)).toEqual({ kind: "ids", ids: [2, 3, 4], anchor: 4 });
    expect(rangeGames(records, 99, 2)).toEqual({ kind: "ids", ids: [2], anchor: 2 });
  });

  test("an every-result selection counts the results minus removed games, unknown without a count", () => {
    expect(selectedGameCount({ kind: "all", except: [1, 2] }, 10)).toBe(8);
    expect(selectedGameCount({ kind: "all", except: [] }, null)).toBeNull();
    expect(selectedGameCount({ kind: "ids", ids: [1, 2], anchor: 1 }, 10)).toBe(2);
  });

  test("the native selection carries the list's search", () => {
    const native = nativeGameSelection(query, { kind: "ids", ids: [3, 1], anchor: 3 });
    expect(native.games).toEqual({ kind: "only", ids: [3, 1] });
    expect(native.query.options?.sort).toBe("date");
  });
});

describe("useGameSelection", () => {
  afterEach(() => {
    for (const unmount of mounted.splice(0)) unmount();
    clearGameSelection(VIEW);
    clearGameSelection("other-view");
  });

  type Props = Parameters<typeof useGameSelection>[0];
  const base: Props = {
    tabId: VIEW,
    file,
    query,
    listMode: "paged",
    records,
    count: 5,
    selectedGameId: 1,
    setSelectedGameId: () => {},
    isActive: true,
  };
  const render = (props: Partial<Props> = {}) =>
    renderHook((current: Props) => useGameSelection(current), { ...base, ...props });

  test("a selection survives a page turn and is cleared, not resurrected, by another search", () => {
    const hook = render();
    act(() => {
      hook.result.current.clickWithModifier(2, {
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
      });
    });
    expect(hook.result.current.multiple).toBe(true);
    const turned = { ...query, options: { ...query.options!, page: 3 } };
    hook.rerender({ ...base, query: turned, selectedGameId: 2 });
    expect(hook.result.current.selectedCount).toBe(2);
    hook.rerender({ ...base, query: { ...query, outcome: "1-0" }, selectedGameId: 2 });
    expect(hook.result.current.games).toBeNull();
    expect(gameSelectionStore.getState().selections[VIEW]).toBeUndefined();
    hook.rerender({ ...base, query: turned, selectedGameId: 2 });
    expect(hook.result.current.games).toBeNull();
  });

  test("Ctrl/Cmd+A selects every result from two on, and Escape clears", () => {
    const hook = render();
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
      );
    });
    expect(hook.result.current.games).toEqual({ kind: "all", except: [] });
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(hook.result.current.games).toBeNull();
  });

  test("an every-result selection thinned to one game hides the selection bar", () => {
    const hook = render({ count: 2 });
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
      );
    });
    expect(hook.result.current.multiple).toBe(true);
    act(() => {
      hook.result.current.clickWithModifier(1, { ctrlKey: true, metaKey: false, shiftKey: false });
    });
    expect(hook.result.current.selectedCount).toBe(1);
    expect(hook.result.current.multiple).toBe(false);
  });

  test("two tabs of one database keep their own selections: showing one never clears the other", () => {
    const first = render();
    act(() => {
      first.result.current.clickWithModifier(2, { ctrlKey: true, metaKey: false, shiftKey: false });
    });
    expect(first.result.current.selectedCount).toBe(2);
    first.unmount();
    // The other tab's list of the same database, under another search.
    const second = render({ tabId: "other-view", query: { ...query, outcome: "1-0" } });
    act(() => {
      second.result.current.clickWithModifier(4, {
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
      });
    });
    second.unmount();
    const again = render();
    expect(again.result.current.selectedCount).toBe(2);
    expect(gameSelectionStore.getState().selections["other-view"]).toBeDefined();
  });

  test("a new revision of the database (a rebuilt index) clears the selection", () => {
    const hook = render();
    act(() => {
      hook.result.current.clickWithModifier(2, { ctrlKey: true, metaKey: false, shiftKey: false });
    });
    expect(hook.result.current.games).not.toBeNull();
    act(() => {
      viewStore
        .getState()
        .setDatabaseRevision({ type: "success", file, title: "Club" } as SuccessDatabaseInfo);
    });
    expect(hook.result.current.games).toBeNull();
  });

  test("Ctrl/Cmd+A does nothing for a single result or in a text field", () => {
    const single = render({ count: 1 });
    act(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }),
      );
    });
    expect(single.result.current.games).toBeNull();
    single.unmount();
    const hook = render();
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
    });
    expect(hook.result.current.games).toBeNull();
    input.remove();
  });

  test("a drag from an unselected row carries that one game, from a selected row the selection", () => {
    const hook = render();
    act(() => {
      hook.result.current.clickWithModifier(3, {
        ctrlKey: false,
        metaKey: false,
        shiftKey: true,
      });
    });
    expect(hook.result.current.dragged(2).count).toBe(3);
    expect(hook.result.current.dragged(5)).toMatchObject({
      count: 1,
      selection: { games: { kind: "only", ids: [5] } },
    });
  });
});
