import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { enginesAtom, lastUsedEnginesAtom } from "@/state/atoms";
import type { TrainingSession } from "@/state/chessRiddleTraining";
import { createTreeStore } from "@/state/store/tree";
import { displayEngine, engineDisplayHarness } from "@/tests/engineDisplay";
import TrainingEngineCard from "./TrainingEngineCard";

const mocks = vi.hoisted(() => ({
  markEngineAutoStarted: vi.fn(),
  listeners: 0,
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
