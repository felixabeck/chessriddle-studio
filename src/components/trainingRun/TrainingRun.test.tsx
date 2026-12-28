import { MantineProvider } from "@mantine/core";
import { createStore, type PrimitiveAtom, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TrainingRun as Run } from "@/bindings";
import { chessRiddleTrainingSessions } from "@/state/chessRiddleTraining";
import { defaultTrainingSettings, trainingSettings } from "@/state/chessRiddleTrainingSettings";
import { trainingSummary } from "@/state/chessRiddleTrainingSummary";
import { coordinatesSessions } from "@/state/coordinatesTraining";
import { trainingRuns } from "@/state/trainingRun";
import { accessibleText } from "@/tests/accessibleText";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { preMovesPuzzle } from "@/tests/trainingFixtures";
import { trainingPlan, trainingRun } from "@/tests/trainingRunFixtures";
import TrainingRun from "./TrainingRun";

const mocks = vi.hoisted(() => ({
  chessriddleActiveRun: vi.fn(),
  chessriddleTrainingPlans: vi.fn(),
  chessriddleStartRun: vi.fn(),
  chessriddleReadRun: vi.fn(),
  chessriddleSubmitRun: vi.fn(),
  chessriddleAbortRun: vi.fn(),
  chessriddleRunFeedback: vi.fn(),
  chessriddleOpenPage: vi.fn(),
  chessriddleAccount: vi.fn(),
  connectChessriddle: vi.fn(),
  chessriddleTrainingAvailable: vi.fn(),
  chessriddleTrainingSettings: vi.fn(),
  chessriddleSaveTrainingSettings: vi.fn(),
  chessriddleTrainingMotifs: vi.fn(),
  chessriddleTrainingNext: vi.fn(),
  chessriddleTrainingSubmit: vi.fn(),
  chessriddleMistakeCount: vi.fn(),
  chessriddleCoordinatesSubmit: vi.fn(),
  coachPracticeSessionAppend: vi.fn(),
  coachPracticeSessionEnd: vi.fn(),
  coachPracticeSessionRun: vi.fn(),
}));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: mocks,
    // The ChessRiddle card listens for its sign-in link; no sign-in runs here.
    tauriSubscriptions: { ...actual.tauriSubscriptions, signInLink: async () => () => {} },
  };
});
vi.mock("@/platform/native", async (original) => ({
  ...(await original<typeof import("@/platform/native")>()),
  platform: () => "linux",
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en-US" },
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@/chessground/Chessground", () => ({ Chessground: () => <div data-board /> }));
vi.mock("@/components/common/GameNotation", () => ({ default: () => null }));
vi.mock("@/components/chessriddle/TrainingEngineCard", () => ({ default: () => null }));

const coachOn = vi.hoisted(() => ({ atom: null as unknown, started: vi.fn() }));
vi.mock("@/state/coachAvailability", async (original) => {
  const { atom } = await import("jotai");
  coachOn.atom = atom(false);
  return { ...(await original<object>()), assistantAvailableAtom: coachOn.atom };
});
vi.mock("@/state/dockMode", async (original) => ({
  ...(await original<object>()),
  startPersonalCoachWork: coachOn.started,
}));

const TAB = "run-tab";
let root: Root;
let atoms: ReturnType<typeof createStore>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.resetAllMocks();
  installMatchMediaStub();
  installResizeObserverStub();
  localStorage.clear();
  atoms = createStore();
  trainingSettings.reset();
  trainingSummary.reset();
  mocks.chessriddleActiveRun.mockResolvedValue(null);
  mocks.chessriddleTrainingPlans.mockResolvedValue([trainingPlan]);
  mocks.chessriddleStartRun.mockResolvedValue(trainingRun());
  mocks.chessriddleSubmitRun.mockResolvedValue({
    sectionIndex: 1,
    exerciseIndex: 0,
    results: 1,
    completed: false,
  });
  mocks.chessriddleOpenPage.mockResolvedValue(null);
  mocks.chessriddleAccount.mockResolvedValue({
    status: "connected",
    account: { handle: "player", user_id: "user-player", tactic_rating: 1500 },
    durability_uncertain: false,
  });
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  mocks.chessriddleTrainingMotifs.mockResolvedValue(["fork", "pin"]);
  mocks.chessriddleTrainingNext.mockResolvedValue(preMovesPuzzle);
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  mocks.coachPracticeSessionEnd.mockResolvedValue(true);
  mocks.coachPracticeSessionRun.mockResolvedValue(true);
  const host = document.body.appendChild(document.createElement("div"));
  for (const id of ["left", "topRight", "bottomRight"])
    document.body.appendChild(Object.assign(document.createElement("div"), { id }));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  for (const store of [trainingRuns, chessRiddleTrainingSessions, coordinatesSessions])
    store.remove(TAB);
  document.body.replaceChildren();
});

const render = () =>
  act(async () =>
    root.render(
      <Provider store={atoms}>
        <MantineProvider env="test">
          <TrainingRun id={TAB} />
        </MantineProvider>
      </Provider>,
    ),
  );
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((node) => node.textContent === label);
const click = (node: HTMLElement | null | undefined) => act(async () => node!.click());
const choose = (value: string) =>
  click(document.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`));
const play = async (run?: Run) => {
  if (run) mocks.chessriddleStartRun.mockResolvedValue(run);
  await render();
  await click($("[data-training-run-start]"));
};
const verdict = {
  isCorrect: true,
  tooShort: false,
  rated: false,
  ratingChange: 0,
  playerRating: 1500,
  feedback: { code: "correct" },
  correctVariation: [],
};

test("Quickstart opens with the account's last choice and starts what is shown", async () => {
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    lastQuickstart: { minutes: 45, focus: "tactics", difficulty: "easy", motif: "pin" },
  });
  await render();
  expect($("[data-training-run-minutes]")!.textContent).toContain("45");
  expect($("[data-training-run-quickstart]")!.textContent).toContain("Training.Motif.pin");
  // A motif belongs to easy tactics only.
  await choose("difficult");
  expect($("[data-training-run-quickstart]")!.textContent).not.toContain("Training.Motif.pin");
  await click($("[data-training-run-start]"));
  expect(mocks.chessriddleStartRun).toHaveBeenCalledExactlyOnceWith(
    {
      kind: "quickstart",
      choice: { minutes: 45, focus: "tactics", difficulty: "difficult", motif: null },
    },
    expect.any(String),
  );
  expect(mocks.chessriddleSaveTrainingSettings).not.toHaveBeenCalled();
});

const icon = (node: Element | null | undefined) =>
  node?.querySelector('[aria-hidden="true"]')?.textContent;

/** The phase in the bar above the exercise: its icon, and the name a screen reader gets. */
const shownPhase = () => {
  const phase = $("[data-training-run-phase]")!;
  return [icon(phase), accessibleText(phase)];
};

test("the setup shows the website's icons, hidden from the accessible names", async () => {
  await render();
  const title = $("[data-training-run] h3");
  expect([icon(title), accessibleText(title)]).toEqual(["📋", "TrainingRun.Title"]);
  const choice = (value: string) => {
    const label = $<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!.labels![0];
    return [icon(label), accessibleText(label)];
  };
  expect(
    ["quickstart", "plans", "tactics", "visualization", "easy", "normal", "difficult"].map(choice),
  ).toEqual([
    [undefined, "TrainingRun.Quickstart"],
    [undefined, "TrainingRun.MyPlans"],
    ["⚔️", "Training.Tactics"],
    ["🔮", "TrainingRun.Visualization"],
    ["♙", "TrainingRun.Easy"],
    ["♗", "Training.Difficulty.Normal"],
    ["♕", "TrainingRun.Difficult"],
  ]);
});

test("a free account reads what is needed and can open the website", async () => {
  mocks.chessriddleActiveRun.mockRejectedValue("goldRequired");
  mocks.chessriddleTrainingPlans.mockRejectedValue("goldRequired");
  await render();
  expect($("[data-training-run-gold]")!.textContent).toContain("TrainingRun.Gold");
  expect($("[data-training-run-start]")).toBeNull();
  await click(button("TrainingRun.GoldLink"));
  expect(mocks.chessriddleOpenPage).toHaveBeenCalledExactlyOnceWith({ page: "upgrade" });
});

test("without a connected account the setup asks for one", async () => {
  mocks.chessriddleActiveRun.mockRejectedValue("notConnected");
  mocks.chessriddleAccount.mockResolvedValue({ status: "disconnected" });
  await render();
  expect($("[data-training-run-connect]")).not.toBeNull();
  expect($("[data-training-run-start]")).toBeNull();
});

test("an open session that could not be read is an error, never 'none'", async () => {
  mocks.chessriddleActiveRun.mockRejectedValueOnce("network").mockResolvedValue(trainingRun());
  await render();
  expect($("[data-training-run-problem]")!.textContent).toContain("TrainingRun.ActiveUnread");
  await click(button("Common.Retry"));
  expect($("[data-training-run-problem]")).toBeNull();
  await click(button("TrainingRun.Resume"));
  expect($("[data-training-run-phase]")!.dataset.trainingRunPhase).toBe("warmup");
  expect(shownPhase()).toEqual(["☀️", "TrainingRun.Phase.Warmup"]);
  expect(mocks.chessriddleStartRun).not.toHaveBeenCalled();
});

test("a start beside an open session asks before it ends that one", async () => {
  mocks.chessriddleActiveRun.mockResolvedValue(trainingRun({ id: 3 }));
  await render();
  await click($("[data-training-run-start]"));
  expect(document.body.textContent).toContain("TrainingRun.Replace.Message");
  expect(mocks.chessriddleStartRun).not.toHaveBeenCalled();
  await click(button("TrainingRun.Replace.Confirm"));
  expect(mocks.chessriddleStartRun).toHaveBeenCalledTimes(1);
  expect($("[data-training-run-bar]")).not.toBeNull();
});

test("a plan starts with its minimum on the five-minute steps; the website edits it", async () => {
  mocks.chessriddleTrainingPlans.mockResolvedValue([
    trainingPlan,
    { ...trainingPlan, id: "unfinished", isComplete: false },
    { ...trainingPlan, id: "long", minimumMinutes: 91 },
  ]);
  await render();
  await choose("plans");
  const start = (id: string) =>
    [...$(`[data-training-run-plan="${id}"]`)!.querySelectorAll("button")].at(-1)!;
  expect(start("unfinished").disabled).toBe(true);
  expect($('[data-training-run-plan="unfinished"]')!.textContent).toContain(
    "TrainingRun.IncompleteHelp",
  );
  expect(start("long").disabled).toBe(true);
  await click($(`[data-training-run-plan="${trainingPlan.id}"] button`));
  expect(mocks.chessriddleOpenPage).toHaveBeenCalledExactlyOnceWith({
    page: "trainingPlan",
    planId: trainingPlan.id,
  });
  await click(start(trainingPlan.id));
  expect($("[data-training-run-minutes]")!.textContent).toContain("35");
  await click([...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].at(-1));
  expect(mocks.chessriddleStartRun).toHaveBeenCalledExactlyOnceWith(
    { kind: "plan", planId: trainingPlan.id, minutes: 35 },
    expect.any(String),
  );
});

test("a puzzle brings its own filters; Next saves it and the coordinates round follows", async () => {
  mocks.chessriddleTrainingSubmit.mockResolvedValue(verdict);
  await play();
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ difficulty: -250, motif: "fork", maxSolution: 3 }),
  );
  // The session decides the mode: no menu to change it, and no count beside the moves.
  expect($("[data-training-mode]")!.tagName).toBe("SPAN");
  expect($("[data-training-filters]")!.textContent).toBe(
    "Training.Difficulty.Easier · Training.Motif.fork",
  );
  expect($('[data-training-visualization="preMoves"] input')).toBeNull();
  expect(button("Puzzle.Source.UseOffline")).toBeUndefined();
  expect($("[data-training-session-open]")).toBeNull();
  expect(mocks.chessriddleMistakeCount).not.toHaveBeenCalled();
  await act(async () => chessRiddleTrainingSessions.submit(TAB, true));
  expect(mocks.coachPracticeSessionAppend.mock.calls[0]![0]).toMatchObject({
    subject: "ChessRiddle training session, Quickstart, tactics, easy, 30 minutes",
  });
  expect(mocks.chessriddleSubmitRun).not.toHaveBeenCalled();
  await click(button("TrainingRun.Next"));
  expect(mocks.chessriddleSubmitRun).toHaveBeenCalledTimes(1);
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledTimes(1);
  expect($("[data-training-run-phase]")!.dataset.trainingRunPhase).toBe("main");
  expect(shownPhase()).toEqual(["💪", "TrainingRun.Phase.Main"]);
  expect($("[data-coordinates-panel]")).not.toBeNull();
  // The section decides how the round is played.
  expect($("[data-coordinates-settings]")).toBeNull();
  await click($("[data-coordinates-start]"));
  expect(coordinatesSessions.get(TAB)!.round!.config).toEqual({
    mode: "findSquare",
    side: "white",
    seconds: 60,
    showCoordinates: false,
    showPieces: true,
  });
});

test("a finished round goes on with Next instead of another round", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  try {
    const open = trainingRun({ sectionIndex: 1 });
    mocks.chessriddleActiveRun.mockResolvedValue(open);
    mocks.chessriddleSubmitRun.mockResolvedValue({
      sectionIndex: 2,
      exerciseIndex: 0,
      results: 1,
      completed: false,
    });
    await render();
    await click(button("TrainingRun.Resume"));
    // Its length is not the one of the website's records.
    expect($("[data-coordinates-panel]")!.textContent).not.toContain("Coordinates.RecordHelp");
    await click($("[data-coordinates-start]"));
    await act(async () => {
      const { target } = coordinatesSessions.get(TAB)!.round!;
      coordinatesSessions.click(TAB, target);
      vi.advanceTimersByTime(61_000);
    });
    // For the Coach the round belongs to the session, beside its puzzles.
    expect(mocks.coachPracticeSessionAppend).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "run-7", surface: "chessriddle" }),
      [expect.objectContaining({ result: "finished" })],
    );
    const next = $<HTMLButtonElement>("[data-coordinates-start]")!;
    expect(next.textContent).toBe("TrainingRun.Next");
    await click(next);
    expect(mocks.chessriddleSubmitRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ item: { kind: "coordinates", score: 1 }, seconds: 60 }),
    );
    expect($("[data-training-run-phase]")!.dataset.trainingRunPhase).toBe("cooldown");
    expect(shownPhase()).toEqual(["🧊", "TrainingRun.Phase.Cooldown"]);
  } finally {
    vi.useRealTimers();
  }
});

test("a round of 30 seconds says that it counts for the record", async () => {
  const sections = trainingRun().sections.map((section) =>
    section.content.kind === "coordinates"
      ? { ...section, content: { ...section.content, seconds: 30 } }
      : section,
  );
  mocks.chessriddleActiveRun.mockResolvedValue(trainingRun({ sections, sectionIndex: 1 }));
  await render();
  await click(button("TrainingRun.Resume"));
  expect($("[data-coordinates-panel]")!.textContent).toContain("Coordinates.RecordHelp");
});

test("a skip that is not saved yet cannot be replaced by another puzzle", async () => {
  mocks.chessriddleTrainingNext.mockResolvedValue(null);
  mocks.chessriddleSubmitRun.mockRejectedValue("rateLimited");
  await play();
  await click(button("TrainingRun.Skip"));
  expect($("[data-training-run-problem]")).not.toBeNull();
  expect((button("Training.Retry") as HTMLButtonElement).disabled).toBe(true);
  expect((button("TrainingRun.Skip") as HTMLButtonElement).disabled).toBe(true);
});

test("Try again recovers once Gold is there", async () => {
  mocks.chessriddleStartRun.mockRejectedValueOnce("goldRequired");
  await play();
  expect($("[data-training-run-gold]")).not.toBeNull();
  await click(button("Training.TryAgain"));
  expect($("[data-training-run-gold]")).toBeNull();
  expect($("[data-training-run-start]")).not.toBeNull();
});

test("plans that could not be read are an error, an empty list is not", async () => {
  mocks.chessriddleTrainingPlans.mockRejectedValueOnce("server").mockResolvedValue([]);
  await render();
  await choose("plans");
  expect($("[data-training-run-plans]")!.textContent).toContain("TrainingRun.PlansUnread");
  expect($("[data-training-run-plans]")!.textContent).not.toContain("TrainingRun.NoPlans");
  await click(button("Common.Retry"));
  expect($("[data-training-run-plans]")!.textContent).toContain("TrainingRun.NoPlans");
});

test("a motif the website no longer has is neither shown nor sent", async () => {
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    lastQuickstart: { minutes: 30, focus: "tactics", difficulty: "easy", motif: "retired" },
  });
  await play();
  expect(mocks.chessriddleStartRun.mock.calls[0]![0].choice.motif).toBeNull();
});

test("settings that could not be loaded say so; Retry brings the last choice", async () => {
  mocks.chessriddleTrainingSettings.mockRejectedValueOnce("server").mockResolvedValue({
    ...defaultTrainingSettings,
    lastQuickstart: { minutes: 60, focus: "visualization", difficulty: "normal", motif: null },
  });
  await render();
  expect($("[data-training-run-quickstart]")!.textContent).toContain("Training.Error.Server");
  await click(button("Common.Retry"));
  expect($("[data-training-run-problem]")).toBeNull();
  expect($("[data-training-run-minutes]")!.textContent).toContain("60");
});

test("motifs that could not be loaded say so and can be asked for again", async () => {
  mocks.chessriddleTrainingMotifs.mockRejectedValueOnce("network").mockResolvedValue(["fork"]);
  await render();
  expect($("[data-training-run-quickstart]")!.textContent).toContain("Training.Error.Network");
  await click(button("Common.Retry"));
  expect($("[data-training-run-problem]")).toBeNull();
});

test("an exercise without a puzzle offers Skip and another try", async () => {
  mocks.chessriddleTrainingNext.mockRejectedValue("noMatch");
  await play();
  expect($("[data-training-panel]")!.textContent).toContain("TrainingRun.NoPuzzle");
  await click(button("Training.Retry"));
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledTimes(2);
  await click(button("TrainingRun.Skip"));
  expect(mocks.chessriddleSubmitRun).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ item: { kind: "skipped", source: "tactics", mode: "tactic" } }),
  );
});

test("a failed save says so, and Retry sends the same result", async () => {
  mocks.chessriddleTrainingSubmit.mockResolvedValue(verdict);
  mocks.chessriddleSubmitRun.mockRejectedValueOnce("rateLimited");
  await play();
  await act(async () => chessRiddleTrainingSessions.submit(TAB, true));
  await click(button("TrainingRun.Next"));
  expect($("[data-training-run-problem]")!.textContent).toContain("TrainingRun.NotSaved");
  expect(button("TrainingRun.PauseWithout")).toBeDefined();
  await click(button("Common.Retry"));
  const [[first], [second]] = mocks.chessriddleSubmitRun.mock.calls;
  expect(second).toBe(first);
  expect($("[data-coordinates-panel]")).not.toBeNull();
});

test("End asks first; the summary shows each phase, the ratings and the form", async () => {
  mocks.chessriddleAbortRun.mockResolvedValue(
    trainingRun({
      status: "aborted",
      results: [
        { sectionIndex: 0, phase: "warmup", correct: true, skipped: false, seconds: 40 },
        { sectionIndex: 2, phase: "cooldown", correct: false, skipped: false, seconds: 50 },
      ],
      ratingsAfter: { tactic: 1492.4, positional: 1412, visualization: 1300, evaluation: null },
    }),
  );
  mocks.chessriddleRunFeedback.mockResolvedValue(
    trainingRun({ status: "aborted", hasFeedback: true }),
  );
  await play();
  await click(button("TrainingRun.End"));
  expect(mocks.chessriddleAbortRun).not.toHaveBeenCalled();
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
      (node) => node.textContent === "TrainingRun.End",
    ),
  );
  expect($("[data-training-run-status]")!.dataset.trainingRunStatus).toBe("aborted");
  expect($("[data-training-run-accuracy]")!.textContent).toBe("50% (1 / 2)");
  expect($('[data-training-run-phase-accuracy="warmup"]')!.textContent).toBe("100% (1 / 1)");
  expect($('[data-training-run-phase-accuracy="main"]')!.textContent).toBe("–");
  expect($('[data-training-run-rating="tactic"]')!.textContent).toBe("1492 (-8)");
  expect($('[data-training-run-rating="positional"]')!.textContent).toBe("1412 (+12)");
  // Without a rating before, there is no change to show.
  expect($('[data-training-run-rating="visualization"]')).toBeNull();
  await choose("high");
  await click(button("TrainingRun.Feedback.Send"));
  expect(mocks.chessriddleRunFeedback).toHaveBeenCalledExactlyOnceWith(
    7,
    expect.objectContaining({ difficulty: "high", variety: "right" }),
  );
  expect($("[data-training-run-thanks]")).not.toBeNull();
  await click(button("TrainingRun.New"));
  expect($("[data-training-run-quickstart]")).not.toBeNull();
});

test("the summary shows the website's icon on each figure, and none on Skipped or the feedback scales", async () => {
  const ratings = { tactic: 1500, positional: 1400, visualization: 1300, evaluation: 1000 };
  mocks.chessriddleAbortRun.mockResolvedValue(
    trainingRun({
      status: "aborted",
      results: [{ sectionIndex: 0, phase: "warmup", correct: null, skipped: true, seconds: 1 }],
      ratingsBefore: ratings,
      ratingsAfter: ratings,
    }),
  );
  await play();
  await act(async () => trainingRuns.end(TAB));
  expect($("[data-training-run]")!.textContent).toContain("TrainingRun.Skipped");
  const icons = [...$("[data-training-run]")!.querySelectorAll('[aria-hidden="true"]')]
    .filter((node) => node.textContent)
    .map((node) => [node.textContent, node.nextElementSibling?.textContent]);
  expect(icons).toEqual([
    ["📋", "TrainingRun.Summary"],
    ["🎯", "TrainingRun.Accuracy"],
    ["☀️", "TrainingRun.Phase.Warmup"],
    ["💪", "TrainingRun.Phase.Main"],
    ["🧊", "TrainingRun.Phase.Cooldown"],
    ["⏱️", "Coordinates.Time"],
    ["📈", "TrainingRun.Ratings"],
    ["⚔️", "Training.Tactics"],
    ["🧭", "Training.Positional"],
    ["🔮", "TrainingRun.Visualization"],
    ["🎚️", "Training.Evaluation.Mode"],
    ["💬", "TrainingRun.Feedback.Title"],
  ]);
});

test("the summary offers the whole session to the Coach, but not without a Coach", async () => {
  mocks.chessriddleAbortRun.mockResolvedValue(trainingRun({ status: "aborted" }));
  const end = async () => {
    await play();
    await click(button("TrainingRun.End"));
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
        (node) => node.textContent === "TrainingRun.End",
      ),
    );
  };
  await end();
  expect(mocks.coachPracticeSessionRun).toHaveBeenCalledOnce();
  expect(button("Training.CoachFeedback")).toBeUndefined();
  await act(async () => atoms.set(coachOn.atom as PrimitiveAtom<boolean>, true));
  await click(button("Training.CoachFeedback"));
  expect(coachOn.started).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    kind: "practiceFeedback",
    practiceSession: "run-7",
    question: "PersonalCoach.PracticeFeedback.FirstMessage",
  });
});

test("a session the Coach does not have is not offered to it", async () => {
  mocks.coachPracticeSessionRun.mockResolvedValue(false);
  mocks.chessriddleAbortRun.mockResolvedValue(trainingRun({ status: "aborted" }));
  atoms.set(coachOn.atom as PrimitiveAtom<boolean>, true);
  await play();
  await click(button("TrainingRun.End"));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
      (node) => node.textContent === "TrainingRun.End",
    ),
  );
  expect($('[data-training-run="summary"], [data-training-run-status]')).not.toBeNull();
  expect(mocks.coachPracticeSessionRun).toHaveBeenCalledOnce();
  expect($("[data-training-run-coach-feedback]")).toBeNull();
});

test("feedback that was not sent keeps the answers", async () => {
  mocks.chessriddleAbortRun.mockResolvedValue(trainingRun({ status: "aborted" }));
  mocks.chessriddleRunFeedback.mockRejectedValue("network");
  await play();
  await act(async () => trainingRuns.end(TAB));
  await choose("low");
  await click(button("TrainingRun.Feedback.Send"));
  expect($("[data-training-run-problem]")!.textContent).toContain("TrainingRun.Feedback.Failed");
  expect(document.querySelector<HTMLInputElement>('input[value="low"]')!.checked).toBe(true);
  await click(button("TrainingRun.Feedback.Send"));
  expect(mocks.chessriddleRunFeedback).toHaveBeenLastCalledWith(
    7,
    expect.objectContaining({ difficulty: "low" }),
  );
});

test("a plan's summary leads to the plan and starts it again", async () => {
  const origin = { kind: "plan", planId: trainingPlan.id, name: "Endgame focus", minutes: 35 };
  mocks.chessriddleAbortRun.mockResolvedValue(
    trainingRun({ status: "aborted", origin: origin as Run["origin"] }),
  );
  await play(trainingRun({ origin: origin as Run["origin"] }));
  await act(async () => trainingRuns.end(TAB));
  expect($("[data-training-run-feedback]")).toBeNull();
  await click(button("TrainingRun.EditPlan"));
  expect(mocks.chessriddleOpenPage).toHaveBeenCalledExactlyOnceWith({
    page: "trainingPlan",
    planId: trainingPlan.id,
  });
  await click(button("Coordinates.TrainAgain"));
  expect(mocks.chessriddleStartRun).toHaveBeenLastCalledWith(
    { kind: "plan", planId: trainingPlan.id, minutes: 35 },
    expect.any(String),
  );
});
