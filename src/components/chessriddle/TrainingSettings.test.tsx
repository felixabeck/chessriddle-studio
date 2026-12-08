import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { defaultTrainingSettings } from "@/state/chessRiddleTrainingSettings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { chooseSelectOption } from "@/tests/select";
import TrainingSettings from "./TrainingSettings";

const mocks = vi.hoisted(() => ({
  next: vi.fn(),
  change: vi.fn(),
  session: { source: "tactics", phase: "solving", mode: "tactic" } as {
    source: string;
    phase: string;
    mode: string;
  },
  state: {
    status: "ready",
    values: {} as typeof defaultTrainingSettings,
    motifs: ["fork", "pin"],
    error: null,
    motifError: null,
    saveError: null,
    saving: false,
    reconciling: false,
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/state/chessRiddleTraining", async (importOriginal) => ({
  trainingFetchMode: (await importOriginal<typeof import("@/state/chessRiddleTraining")>())
    .trainingFetchMode,
  chessRiddleTrainingSessions: {
    get: () => mocks.session,
    ensure: () => mocks.session,
    subscribe: () => () => {},
    available: vi.fn(),
    next: mocks.next,
  },
}));
vi.mock("@/state/chessRiddleTrainingSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/chessRiddleTrainingSettings")>();
  return {
    ...actual,
    trainingSettings: {
      subscribe: () => () => {},
      get: () => mocks.state,
      change: mocks.change,
      retryMotifs: vi.fn(),
      load: vi.fn(),
    },
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let host: HTMLElement;
let restoreScroll: () => void;
beforeEach(async () => {
  restoreScroll = stubScrollIntoView();
  installMatchMediaStub();
  installResizeObserverStub();
  mocks.next.mockReset();
  mocks.change.mockReset();
  mocks.session = { source: "tactics", phase: "solving", mode: "tactic" };
  mocks.state.values = { ...defaultTrainingSettings, motif: "fork" };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <TrainingSettings id="tab" opened onClose={() => {}} />
      </MantineProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  restoreScroll();
});

const difficulty = () =>
  document.querySelector<HTMLElement>('input[aria-haspopup="listbox"]') as HTMLElement;
async function pickMotif(label: string) {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
  await act(async () => trigger!.click());
  const option = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
      (button) => button.textContent?.includes(label),
    );
    expect(found).toBeDefined();
    return found!;
  });
  await act(async () => option.click());
}

test("a new difficulty saves and loads a fitting puzzle", async () => {
  await chooseSelectOption(difficulty(), "250");
  expect(mocks.change).toHaveBeenCalledExactlyOnceWith({ difficulty: 250 });
  expect(mocks.next).toHaveBeenCalledExactlyOnceWith("tab");
});

test("the current difficulty or motif again changes nothing", async () => {
  await chooseSelectOption(difficulty(), "0");
  await pickMotif("Training.Motif.fork");
  expect(mocks.change).not.toHaveBeenCalled();
  expect(mocks.next).not.toHaveBeenCalled();
});

test("another motif reloads; mistakes and a pending submit keep their puzzle", async () => {
  await pickMotif("Training.Motif.pin");
  expect(mocks.change).toHaveBeenLastCalledWith({ motif: "pin" });
  expect(mocks.next).toHaveBeenCalledOnce();
  mocks.session = { source: "mistakes", phase: "solving", mode: "tactic" };
  await chooseSelectOption(difficulty(), "250");
  mocks.session = { source: "tactics", phase: "submitting", mode: "tactic" };
  await chooseSelectOption(difficulty(), "500");
  expect(mocks.change).toHaveBeenCalledTimes(3);
  expect(mocks.next).toHaveBeenCalledOnce();
});

test("timer switches save without a new puzzle", async () => {
  const switches = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(switches).toHaveLength(3);
  await act(async () => switches[2].click());
  expect(mocks.change).toHaveBeenCalledExactlyOnceWith({ showTimer: true });
  expect(mocks.next).not.toHaveBeenCalled();
});

test("Show moves saves the account setting without a new puzzle", async () => {
  const showMoves = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')][1];
  expect(showMoves.checked).toBe(false);
  await act(async () => showMoves.click());
  expect(mocks.change).toHaveBeenCalledExactlyOnceWith({ showMoves: true });
  expect(mocks.next).not.toHaveBeenCalled();
});
