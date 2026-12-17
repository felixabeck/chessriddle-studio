import { Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PracticePuzzleRecord } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import type { TreeState } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
  coachPracticePuzzle: vi.fn(),
  createTab: vi.fn(),
  navigate: vi.fn(),
  notify: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: { coachPracticePuzzle: mocks.coachPracticePuzzle },
}));
vi.mock("@/utils/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/tabs")>()),
  createTab: mocks.createTab,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/components/files/notifyError", () => ({
  notifyUnlessCancelled: mocks.notifyUnlessCancelled,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: object) => (params ? `${key}${JSON.stringify(params)}` : key),
    i18n: { language: "en-US" },
  }),
}));

import { useOpenRecordedPuzzle } from "./useOpenRecordedPuzzle";

const link = { session: "run-1", attempt: 4, puzzleId: 770261 };
const record: PracticePuzzleRecord = {
  puzzleId: 770261,
  fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
  puzzle: {
    kind: "tactic",
    classifiedAs: null,
    difficulty: 0,
    playerRatingBefore: 1500,
    tree: { move: "e7e5", children: [{ move: "g1f3", children: [] }] },
    verdict: {
      isCorrect: false,
      tooShort: false,
      ratingChange: -8,
      playerRating: 1492,
      puzzleRating: 1800.4,
      rated: true,
      ratingPending: false,
      feedback: { code: "opponentDefenseWeak", sans: ["Nf3"] },
      correctVariation: [],
      incorrectMove: null,
      correctMove: null,
      incorrectMovePath: null,
    },
  },
};

let hook: ReturnType<typeof useOpenRecordedPuzzle>;
let root: Root;
function Probe() {
  hook = useOpenRecordedPuzzle();
  return null;
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.resetAllMocks();
  mocks.createTab.mockResolvedValue("tab-2");
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <Provider>
        <Probe />
      </Provider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
});

test("opens the recorded attempt on an analysis board with its verdict as the first comment", async () => {
  mocks.coachPracticePuzzle.mockResolvedValue(record);
  await act(async () => hook.open(link));
  expect(mocks.coachPracticePuzzle).toHaveBeenCalledExactlyOnceWith("run-1", 4);
  const { tab, initialTree } = mocks.createTab.mock.calls[0][0] as {
    tab: object;
    initialTree: TreeState;
  };
  expect(tab).toEqual({ name: 'PersonalCoach.PuzzleLink.Label{"id":770261}', type: "analysis" });
  expect(initialTree.root.children[0].children[0].san).toBe("Nf3");
  expect(initialTree.root.comment).toBe(
    'PersonalCoach.PuzzleLink.Label{"id":770261} · Training.PuzzleRating{"rating":1800} · ' +
      'Training.Incorrect · Training.Feedback.OpponentDefenseWeak{"moves":"Nf3"}',
  );
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
  expect(hook.openingKey).toBeNull();
});

test.each([
  [{ isCorrect: true, feedback: { code: "correct" } }, " · Training.Feedback.Correct"],
  [{ tooShort: true, feedback: { code: "lineTooShort" } }, " · Training.Feedback.LineTooShort"],
] as const)("the first comment says how an attempt with %o ended", async (change, ending) => {
  mocks.coachPracticePuzzle.mockResolvedValue({
    ...record,
    puzzle: { ...record.puzzle, verdict: { ...record.puzzle.verdict, ...change } },
  });
  await act(async () => hook.open(link));
  const { initialTree } = mocks.createTab.mock.calls[0][0] as { initialTree: TreeState };
  expect(initialTree.root.comment).toBe(
    `PersonalCoach.PuzzleLink.Label{"id":770261} · Training.PuzzleRating{"rating":1800}${ending}`,
  );
});

test("a puzzle that is gone says so, and another failure is reported as one", async () => {
  mocks.coachPracticePuzzle.mockRejectedValueOnce(new CoachCommandError("notFound"));
  await act(async () => hook.open(link));
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({
    color: "warning",
    message: "PersonalCoach.PuzzleLink.Gone",
  });
  mocks.coachPracticePuzzle.mockRejectedValueOnce(new CoachCommandError("cancelled"));
  await act(async () => hook.open(link));
  expect(mocks.notify).toHaveBeenCalledOnce();
  // The native code is no text for a reader.
  mocks.coachPracticePuzzle.mockRejectedValueOnce(new CoachCommandError("storage"));
  await act(async () => hook.open(link));
  expect(mocks.notify).toHaveBeenLastCalledWith({
    color: "danger",
    message: "PersonalCoach.PuzzleLink.Failed",
  });
  expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  const quota = new Error("quota");
  mocks.coachPracticePuzzle.mockResolvedValueOnce(record);
  mocks.createTab.mockRejectedValueOnce(quota);
  await act(async () => hook.open(link));
  expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith(
    "PersonalCoach.PuzzleLink.Failed",
    quota,
  );
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(hook.openingKey).toBeNull();
});

test("a newer click and an unmounted panel drop a late answer", async () => {
  const answers: ((value: PracticePuzzleRecord) => void)[] = [];
  mocks.coachPracticePuzzle.mockImplementation(
    () => new Promise<PracticePuzzleRecord>((resolve) => answers.push(resolve)),
  );
  const opens: Promise<void>[] = [];
  await act(async () => {
    opens.push(hook.open(link), hook.open({ ...link, attempt: 5 }));
  });
  expect(hook.openingKey).toBe("run-1:5");
  await act(async () => answers[0](record));
  expect(mocks.createTab).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  answers[1](record);
  await Promise.all(opens);
  expect(mocks.createTab).not.toHaveBeenCalled();
  root = createRoot(document.createElement("div"));
});

test("an evaluation puzzle opens its position with the estimate and the engine's value", async () => {
  mocks.coachPracticePuzzle.mockResolvedValue({
    ...record,
    puzzle: {
      ...record.puzzle,
      kind: "evaluation",
      tree: { move: "", children: [] },
      verdict: {
        ...record.puzzle.verdict,
        feedback: { code: "incorrect" },
        evaluation: { guess: 1, actual: 5, uncapped: 7.3, lower: 3, upper: 5, depth: 26 },
      },
    },
  });
  await act(async () => hook.open(link));
  const { root: start } = mocks.createTab.mock.calls[0][0].initialTree;
  expect(start.children).toEqual([]);
  expect(start.comment).toContain("Training.Evaluation.YourGuess: +1.0");
  expect(start.comment).toContain("Training.Evaluation.Actual: +7.3");
  expect(start.comment).toContain('Training.Evaluation.ScaleEnd{"graded":"+5.0"}');
});
