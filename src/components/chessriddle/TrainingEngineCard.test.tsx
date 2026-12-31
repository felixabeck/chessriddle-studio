import { act } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { engineLineContext } from "@/components/panels/analysis/analysisLineContext";
import { enginesAtom, lastUsedEnginesAtom, threatFamily } from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import type { TrainingSession } from "@/state/chessRiddleTraining";
import { createTreeStore } from "@/state/store/tree";
import { defaultTree } from "@/utils/treeReducer";
import { displayEngine, displayLines, engineDisplayHarness } from "@/tests/engineDisplay";
import { AnalysisLineMemory } from "@/utils/analysisLineMemory";
import { analysisSearch } from "@/utils/analysisSearch";
import TrainingEngineCard from "./TrainingEngineCard";

const mocks = vi.hoisted(() => ({
  markEngineAutoStarted: vi.fn(),
  listeners: 0,
}));
vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  platform: () => "linux",
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
// Engine list writes reconcile native attachments; the stub lets the store accept them.
vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: { ...actual.tauri, reconcileEngineAttachments: vi.fn().mockResolvedValue(undefined) },
  };
});
// The listener's own start/stop is EvalListener's tested path; here only its mounting matters.
vi.mock("@/components/boards/EvalListener", async () => {
  const { useEffect } = await import("react");
  return {
    default: function EvalListenerStub() {
      useEffect(() => {
        mocks.listeners += 1;
        return () => {
          mocks.listeners -= 1;
        };
      }, []);
      return <span data-testid="eval-listener" />;
    },
  };
});
vi.mock("@/components/panels/analysis/AnalysisPanel", () => ({
  default: () => <span data-testid="engines-panel" />,
}));

let h: ReturnType<typeof engineDisplayHarness>;
beforeEach(() => {
  mocks.markEngineAutoStarted.mockReset();
  mocks.listeners = 0;
  h = engineDisplayHarness();
  h.store.set(h.settingsAtom, {
    enabled: false,
    settings: [],
    go: { t: "Infinite" },
    synced: true,
  });
});
afterEach(async () => {
  await h.close();
  // The rebound key is stored for the whole page.
  localStorage.clear();
  document.body.replaceChildren();
});

function session(patch: Partial<TrainingSession> = {}): TrainingSession {
  return {
    phase: "verdict",
    treeStore: createTreeStore(),
    atStart: false,
    engineAutoStarted: false,
    ...patch,
  } as TrainingSession;
}
/** Stable, as ChessRiddle training's memoised callback is. */
const onAutoStarted = () => mocks.markEngineAutoStarted("display-tab");
/** The card for a session in its verdict, the only state ChessRiddle training renders it in. */
const render = (state: TrainingSession) =>
  h.render(
    <TrainingEngineCard
      id="display-tab"
      treeStore={state.treeStore!}
      analysing={!state.atStart}
      autoStarted={state.engineAutoStarted}
      onAutoStarted={onAutoStarted}
      onOpenAnalysis={null}
    />,
  );
const enabled = () => h.store.get(h.settingsAtom).enabled;

test("the first verdict starts the tab's loaded engines once and latches", async () => {
  await act(async () => h.store.set(enginesAtom, [displayEngine]));
  h.store.set(lastUsedEnginesAtom, ["earlier-engine"]);
  await render(session());
  expect(enabled()).toBe(true);
  // An automatic start is not the player's choice: the engines remembered for new boards stay.
  expect(h.store.get(lastUsedEnginesAtom)).toEqual(["earlier-engine"]);
  expect(mocks.markEngineAutoStarted).toHaveBeenCalledExactlyOnceWith("display-tab");
  expect(mocks.listeners).toBe(1);
});

test("a pause after the automatic start survives the next verdict", async () => {
  await act(async () => h.store.set(enginesAtom, [displayEngine]));
  await render(session({ engineAutoStarted: true }));
  expect(enabled()).toBe(false);
  expect(mocks.markEngineAutoStarted).not.toHaveBeenCalled();
});

test("without a loaded engine nothing latches, and a later engine still starts", async () => {
  await act(async () => h.store.set(enginesAtom, [{ ...displayEngine, loaded: false }]));
  const state = session();
  await render(state);
  expect(enabled()).toBe(false);
  expect(mocks.markEngineAutoStarted).not.toHaveBeenCalled();
  await act(async () => h.store.set(enginesAtom, [displayEngine]));
  await render(state);
  expect(enabled()).toBe(true);
  expect(mocks.markEngineAutoStarted).toHaveBeenCalledOnce();
});

test("the engine pauses at Start, which the tree does not hold", async () => {
  await act(async () => h.store.set(enginesAtom, [displayEngine]));
  await render(session({ engineAutoStarted: true }));
  expect(mocks.listeners).toBe(1);
  await render(session({ engineAutoStarted: true, atStart: true }));
  expect(mocks.listeners).toBe(0);
  expect(h.host.textContent).toContain("Training.EngineAtStart");
  await render(session({ engineAutoStarted: true }));
  expect(mocks.listeners).toBe(1);
});

describe("engine shortcuts", () => {
  /** A verdict whose running engine has lines for the start position of its tree. */
  async function analysedVerdict(patch: Partial<TrainingSession> = {}, lines = displayLines) {
    const state = session({ engineAutoStarted: true, ...patch });
    await act(async () => {
      await h.store.set(enginesAtom, [displayEngine]);
      h.store.set(h.settingsAtom, (settings) => ({ ...settings, enabled: true }));
      const memory = new AnalysisLineMemory();
      memory.context = engineLineContext(h.store.get(h.settingsAtom), displayEngine);
      memory.set(analysisSearch(state.treeStore!.getState().root.fen, [], false).key!, lines);
      h.store.set(h.memoryAtom, memory);
    });
    await render(state);
    return state.treeStore!;
  }
  async function press(
    key: string,
    code: string,
    target: Element = document.body,
    init: KeyboardEventInit = {},
  ) {
    const event = new KeyboardEvent("keydown", {
      key,
      code,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    await act(async () => target.dispatchEvent(event));
    return event;
  }
  const line = (store: TrainingSession["treeStore"]) =>
    store!.getState().root.children.map((child) => child.san);

  test("Space plays the best move", async () => {
    const store = await analysedVerdict();
    expect((await press(" ", "Space")).defaultPrevented).toBe(true);
    expect(line(store)).toEqual(["e4"]);
    expect(store.getState().position).toEqual([0]);
  });

  test("a mate played with Space writes no result into the exercise", async () => {
    const treeStore = createTreeStore(
      undefined,
      defaultTree("rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2"),
    );
    const { result } = treeStore.getState().headers;
    await analysedVerdict({ treeStore }, [{ ...displayLines[0], uciMoves: ["d8h4"] }]);
    await press(" ", "Space");
    expect(line(treeStore)).toEqual(["Qh4#"]);
    expect(treeStore.getState().headers.result).toBe(result);
  });

  test("the player's own key plays it instead of Space", async () => {
    const store = await analysedVerdict();
    await act(async () =>
      h.store.set(keyMapAtom, {
        ...h.store.get(keyMapAtom),
        PLAY_BEST_ENGINE_MOVE: { name: "Play best engine move", keys: "ctrl+m" },
      }),
    );
    await press(" ", "Space");
    expect(line(store)).toEqual([]);
    await press("m", "KeyM", document.body, { ctrlKey: true });
    expect(line(store)).toEqual(["e4"]);
  });

  test("both keys do nothing at Start, whose position the tree does not hold", async () => {
    const store = await analysedVerdict({ atStart: true });
    expect((await press(" ", "Space")).defaultPrevented).toBe(false);
    expect((await press("x", "KeyX")).defaultPrevented).toBe(false);
    expect(line(store)).toEqual([]);
    expect(h.store.get(threatFamily("display-tab"))).toBe(false);
  });

  test("both keys do nothing while a dialog is open, wherever the focus is", async () => {
    const store = await analysedVerdict();
    const behind = h.host.appendChild(document.createElement("div"));
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("aria-modal", "true");
    for (const target of [document.body, dialog, behind]) {
      expect((await press(" ", "Space", target)).defaultPrevented).toBe(false);
      expect((await press("x", "KeyX", target)).defaultPrevented).toBe(false);
    }
    expect(line(store)).toEqual([]);
    expect(h.store.get(threatFamily("display-tab"))).toBe(false);
    dialog.remove();
    behind.remove();
  });

  test("the next exercise starts outside threat mode", async () => {
    await analysedVerdict();
    await press("x", "KeyX");
    expect(h.store.get(threatFamily("display-tab"))).toBe(true);
    // Solving the next one shows no card. Threat mode is off before its engine starts.
    await h.render(null);
    expect(h.store.get(threatFamily("display-tab"))).toBe(false);
    const next = await analysedVerdict();
    await press(" ", "Space");
    expect(line(next)).toEqual(["e4"]);
  });

  test("Space on a button reached with the keyboard presses that button", async () => {
    const store = await analysedVerdict();
    const button = h.host.appendChild(document.createElement("button"));
    const matches = button.matches.bind(button);
    const focusVisible = vi
      .spyOn(button, "matches")
      .mockImplementation((selector) => selector === ":focus-visible" || matches(selector));
    expect((await press(" ", "Space", button)).defaultPrevented).toBe(false);
    expect(line(store)).toEqual([]);
    // A clicked button keeps the focus too; there Space is the board's.
    focusVisible.mockImplementation(
      (selector) => selector !== ":focus-visible" && matches(selector),
    );
    await press(" ", "Space", button);
    expect(line(store)).toEqual(["e4"]);
    button.remove();
  });

  test("on a button reached with the keyboard, its own keys press it and a chord is the board's", async () => {
    const store = await analysedVerdict();
    await act(async () =>
      h.store.set(keyMapAtom, {
        ...h.store.get(keyMapAtom),
        PLAY_BEST_ENGINE_MOVE: { name: "Play best engine move", keys: "ctrl+space" },
        TOGGLE_THREAT_MODE: { name: "Toggle threat mode", keys: "enter" },
      }),
    );
    const button = h.host.appendChild(document.createElement("button"));
    const matches = button.matches.bind(button);
    vi.spyOn(button, "matches").mockImplementation(
      (selector) => selector === ":focus-visible" || matches(selector),
    );
    expect((await press("Enter", "Enter", button)).defaultPrevented).toBe(false);
    expect(h.store.get(threatFamily("display-tab"))).toBe(false);
    await press(" ", "Space", button, { ctrlKey: true });
    expect(line(store)).toEqual(["e4"]);
    button.remove();
  });

  test("a press that a focused row has already used does nothing", async () => {
    const store = await analysedVerdict();
    const row = h.host.appendChild(document.createElement("div"));
    row.addEventListener("keydown", (event) => event.preventDefault());
    await press(" ", "Space", row);
    await press("x", "KeyX", row);
    expect(line(store)).toEqual([]);
    expect(h.store.get(threatFamily("display-tab"))).toBe(false);
    row.remove();
  });

  test("X switches threat mode, in which Space plays nothing", async () => {
    const store = await analysedVerdict();
    await press("x", "KeyX");
    expect(h.store.get(threatFamily("display-tab"))).toBe(true);
    await press(" ", "Space");
    expect(line(store)).toEqual([]);
    await press("x", "KeyX");
    expect(h.store.get(threatFamily("display-tab"))).toBe(false);
  });
});
