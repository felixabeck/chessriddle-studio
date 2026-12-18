import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TrainingPuzzle, TrainingSettings } from "@/bindings";
import type { TrainingSession } from "@/state/chessRiddleTraining";
import { defaultTrainingSettings } from "@/state/chessRiddleTrainingSettings";
import { createTreeStore } from "@/state/store/tree";
import { trainingGameSteps } from "@/utils/trainingVisualization";

const mocks = vi.hoisted(() => ({
  language: "en-US",
  speak: vi.fn(),
  prepare: vi.fn(),
  browse: vi.fn(),
  change: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: mocks.language } }),
}));
vi.mock("@/utils/voice", () => ({ speak: mocks.speak, prepareSpeech: mocks.prepare }));
vi.mock("@/state/chessRiddleTraining", () => ({
  chessRiddleTrainingSessions: { browseOpening: mocks.browse },
}));
vi.mock("@/state/chessRiddleTrainingSettings", async (original) => ({
  ...(await original<typeof import("@/state/chessRiddleTrainingSettings")>()),
  trainingSettings: { change: mocks.change },
}));
import { ANNOUNCEMENT_INTERVAL_MS, type TrainingVoice, useTrainingVoice } from "./useTrainingVoice";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const game = trainingGameSteps(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
const base = {
  phase: "solving",
  puzzle: { id: 1, kind: "preMoves", decisionFen: game[5].fen } as TrainingPuzzle,
  game,
  opening: null,
  treeStore: null,
} as TrainingSession;
const pieceless = {
  ...base,
  puzzle: { id: 2, kind: "pieceless", decisionFen: "4k3/8/8/8/8/8/1p6/4K2R w - - 0 1" },
  game: null,
} as TrainingSession;
const on: TrainingSettings = { ...defaultTrainingSettings, voiceOutput: true };

let root: Root;
let voice: TrainingVoice | null;
let stops: ReturnType<typeof vi.fn>[];

function Reader({ state, values }: { state: TrainingSession; values: TrainingSettings }) {
  voice = useTrainingVoice("tab", state, values);
  return null;
}
const render = (state: TrainingSession, values = on) =>
  act(async () => root.render(<Reader state={state} values={values} />));
const spoken = () => mocks.speak.mock.calls.map(([request]) => request.text);
/** The announcement spoken last comes to its end. */
const finish = () => act(async () => mocks.speak.mock.lastCall![1].onEnd());
const wait = (milliseconds: number) => act(async () => vi.advanceTimersByTime(milliseconds));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.language = "en-US";
  stops = [];
  mocks.speak.mockImplementation(() => {
    const stop = vi.fn();
    stops.push(stop);
    return stop;
  });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

test("playing reads every announced move at the website's pace and ends with the last", async () => {
  await render(base);
  expect(voice).toMatchObject({ enabled: true, index: 0, count: 3, playing: false });
  expect(mocks.speak).not.toHaveBeenCalled();
  await act(async () => voice!.togglePlaying());
  expect(spoken()).toEqual(["knight f3"]);
  expect(mocks.prepare).toHaveBeenLastCalledWith("knight c6", "en");
  await wait(1000);
  await finish();
  await wait(ANNOUNCEMENT_INTERVAL_MS - 1001);
  expect(spoken()).toHaveLength(1);
  await wait(1);
  expect(voice).toMatchObject({ index: 2, playing: true });
  // An announcement longer than the interval is followed at once.
  await wait(ANNOUNCEMENT_INTERVAL_MS * 2);
  await finish();
  await wait(0);
  expect(spoken()).toEqual(["knight f3", "knight c6", "bishop b5"]);
  await finish();
  await wait(ANNOUNCEMENT_INTERVAL_MS);
  expect(voice).toMatchObject({ index: 3, playing: false });
  expect(spoken()).toHaveLength(3);
  // Played again, it starts over.
  await act(async () => voice!.togglePlaying());
  expect(voice!.index).toBe(1);
});

test("half the speed leaves twice the time between two announcements", async () => {
  await render(base, { ...on, voiceSpeed: 50 });
  await act(async () => voice!.togglePlaying());
  await finish();
  await wait(ANNOUNCEMENT_INTERVAL_MS * 2 - 1);
  expect(spoken()).toHaveLength(1);
  await wait(1);
  expect(spoken()).toHaveLength(2);
});

test("leaving the tab ends the reading", async () => {
  await render(base);
  await act(async () => voice!.togglePlaying());
  await act(async () => root.render(null));
  expect(stops[0]).toHaveBeenCalled();
  await wait(ANNOUNCEMENT_INTERVAL_MS * 2);
  expect(spoken()).toHaveLength(1);
});

test("a chosen announcement is spoken alone, and the speed changes the next one", async () => {
  await render(base);
  await act(async () => voice!.goTo(2));
  expect(mocks.speak.mock.lastCall![0]).toEqual({ text: "knight c6", locale: "en", rate: 1 });
  await finish();
  await wait(ANNOUNCEMENT_INTERVAL_MS);
  expect(spoken()).toHaveLength(1);
  await render(base, { ...on, voiceSpeed: 50 });
  await act(async () => voice!.goTo(3));
  expect(mocks.speak.mock.lastCall![0]).toMatchObject({ rate: 0.5 });
  expect(voice!.index).toBe(3);
});

test("a pieceless puzzle names each side before its pieces, kings first", async () => {
  mocks.language = "de-DE";
  await render(pieceless);
  for (let index = 1; index <= voice!.count; index++) {
    await act(async () => voice!.goTo(index));
  }
  expect(spoken()).toEqual(["Weiß", "König e1", "Turm h1", "Schwarz", "König e8", "Bauer b2"]);
  expect(voice!.englishFallback).toBe(false);
});

test("a language without recordings is read in English", async () => {
  mocks.language = "ko-KR";
  await render(pieceless);
  await act(async () => voice!.goTo(2));
  expect(mocks.speak.mock.lastCall![0]).toMatchObject({ text: "king e1", locale: "en" });
  expect(voice!.englishFallback).toBe(true);
});

test("another language starts over, also where the words are the same", async () => {
  const pawns = { ...base, game: trainingGameSteps(["e4", "e5"]) } as TrainingSession;
  await render(pawns);
  await act(async () => voice!.togglePlaying());
  expect(voice!.index).toBe(1);
  mocks.language = "de-DE";
  await render({ ...pawns });
  expect(stops[0]).toHaveBeenCalled();
  expect(voice).toMatchObject({ index: 0, playing: false });
});

test("an opening blunder is read along its own selection", async () => {
  const opening = (selected: number) =>
    ({
      ...base,
      puzzle: { ...base.puzzle, kind: "openingBlunder" },
      opening: { selected, origin: selected, limit: 4 },
    }) as TrainingSession;
  await render(opening(0));
  expect(voice!.count).toBe(4);
  await act(async () => voice!.togglePlaying());
  expect(mocks.browse).toHaveBeenLastCalledWith("tab", 1);
  // The user moved on in the meantime: the reading follows.
  await render(opening(3));
  await finish();
  await wait(ANNOUNCEMENT_INTERVAL_MS);
  expect(mocks.browse).toHaveBeenLastCalledWith("tab", 4);
  expect(spoken()).toEqual(["e4", "knight c6"]);
  await act(async () => voice!.goTo(0));
  expect(mocks.browse).toHaveBeenLastCalledWith("tab", 0);
  expect(spoken()).toHaveLength(2);
});

test("an opening moved to its end meanwhile ends the reading", async () => {
  const opening = (selected: number) =>
    ({
      ...base,
      puzzle: { ...base.puzzle, kind: "openingBlunder" },
      opening: { selected, origin: selected, limit: 4 },
    }) as TrainingSession;
  await render(opening(0));
  await act(async () => voice!.togglePlaying());
  await render(opening(4));
  await finish();
  await wait(ANNOUNCEMENT_INTERVAL_MS);
  expect(voice!.playing).toBe(false);
  expect(spoken()).toEqual(["e4"]);
});

test("pausing silences the voice where it stands, and playing goes on from there", async () => {
  await render(base);
  await act(async () => voice!.togglePlaying());
  await act(async () => voice!.togglePlaying());
  expect(stops[0]).toHaveBeenCalled();
  expect(voice).toMatchObject({ playing: false, index: 1 });
  await wait(ANNOUNCEMENT_INTERVAL_MS * 2);
  expect(spoken()).toHaveLength(1);
  await act(async () => voice!.togglePlaying());
  expect(spoken()).toEqual(["knight f3", "knight c6"]);
});

test("a move key at the end of the list says nothing again", async () => {
  await render(base);
  await act(async () => voice!.goTo(3));
  await act(async () => voice!.goTo(4));
  expect(voice!.index).toBe(3);
  expect(spoken()).toHaveLength(1);
  // The last one is still heard to its end.
  expect(stops[0]).not.toHaveBeenCalled();
});

test.each([
  ["an answer", { ...base, phase: "submitting" } as TrainingSession, on],
  ["another puzzle", pieceless, on],
  ["the switch", base, { ...on, voiceOutput: false }],
])("%s ends the reading", async (_, state, values) => {
  await render(base);
  await act(async () => voice!.togglePlaying());
  await finish();
  await render(state, values);
  expect(stops[0]).toHaveBeenCalled();
  expect(voice?.playing ?? false).toBe(false);
  await wait(ANNOUNCEMENT_INTERVAL_MS);
  expect(spoken()).toHaveLength(1);
});

test("the first entered move ends the reading and takes the move keys", async () => {
  const treeStore = createTreeStore();
  await render({ ...base, treeStore });
  expect(voice!.ownsMoveKeys).toBe(true);
  await act(async () => voice!.togglePlaying());
  await act(async () =>
    treeStore.getState().makeMove({ payload: { from: 12, to: 28 }, changeHeaders: false }),
  );
  expect(stops[0]).toHaveBeenCalled();
  expect(voice).toMatchObject({ playing: false, ownsMoveKeys: false, index: 1 });
});

test("a failure is shown until the voice speaks again", async () => {
  await render(base);
  await act(async () => voice!.togglePlaying());
  await act(async () => mocks.speak.mock.lastCall![1].onError("download"));
  expect(voice).toMatchObject({ failed: "download", playing: false });
  await act(async () => voice!.togglePlaying());
  expect(voice!.failed).toBeNull();
});

test("the switch saves the account's setting, and other puzzles have no voice", async () => {
  await render(base, defaultTrainingSettings);
  expect(voice).toMatchObject({ enabled: false, ownsMoveKeys: false });
  await act(async () => voice!.toggle());
  expect(mocks.change).toHaveBeenCalledExactlyOnceWith({ voiceOutput: true });
  await render({ ...base, puzzle: { ...base.puzzle!, kind: "tactic" } });
  expect(voice).toBeNull();
});
