import { MantineProvider } from "@mantine/core";
import { type Move, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { createStore, Provider, useAtomValue } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  activeUserReportsAtom,
  disposeTabAtoms,
  type MistakeExercise,
  mistakePracticeFamily,
  moveNotationTypeAtom,
} from "@/state/atoms";
import { WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { press } from "@/tests/keyboard";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { MoveSquares } from "@/utils/chessops";
import MistakePractice from "./MistakePractice";
import { startMistakePractice } from "./mistakeExercises";
import { PracticeMistakesButton } from "./PracticeMistakesButton";

type SurfaceProps = {
  position: { toSetup: () => Parameters<typeof makeFen>[0] };
  orientation: string;
  lastMove?: MoveSquares;
  canPlay: boolean;
  onMove: (move: Move) => void;
  drawable: { autoShapes: { orig: string; dest?: string; brush?: string }[] };
};

const mocks = vi.hoisted(() => ({
  surface: null as unknown,
  checkAttempt: vi.fn(),
  notify: vi.fn(),
  engine: null as unknown,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${Object.values(options).join("/")}` : key,
    i18n: { language: "en-US" },
  }),
}));
vi.mock("@/components/puzzles/PuzzleBoardSurface", () => ({
  default: (props: unknown) => {
    mocks.surface = props;
    return null;
  },
}));
vi.mock("./mistakeExercises", async (original) => ({
  ...(await original<typeof import("./mistakeExercises")>()),
  checkAttempt: mocks.checkAttempt,
}));
vi.mock("@/state/reportSettings", async (original) => ({
  ...(await original<typeof import("@/state/reportSettings")>()),
  pickReportEngine: () => mocks.engine,
}));
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: mocks.notify }));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const FEN = "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3";
const AFTER_QE7 = "r1b1kbnr/ppppqppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4";
const AFTER_G6 = "r1bqkbnr/pppp1p1p/2n3p1/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 4";
const blunder: MistakeExercise = {
  fen: FEN,
  previousMove: ["f1", "c4"],
  halfMoves: 6,
  playedSan: "Nf6",
  betterLine: ["g6", "Qf3"],
};
let practice: ReturnType<typeof mistakePracticeFamily>;
let atoms: ReturnType<typeof createStore>;
let host: HTMLDivElement;
let root: Root;

const surface = () => mocks.surface as SurfaceProps;
const boardFen = () => makeFen(surface().position.toSetup());
const phase = () => atoms.get(practice)?.phase.kind;
const play = (uci: string) => act(async () => surface().onMove(parseUci(uci)!));
const click = (text: string) =>
  act(async () =>
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent?.startsWith(text))!
      .click(),
  );
const panel = () => document.querySelector('[data-testid="mistake-practice"]')!.textContent!;

function Mounted() {
  const session = useAtomValue(practice);
  return session && <MistakePractice session={session} />;
}

async function mount() {
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={atoms}>
          <WorkspaceTabScope tabId="tab-1">
            <Mounted />
          </WorkspaceTabScope>
        </Provider>
      </MantineProvider>,
    ),
  );
}

beforeEach(async () => {
  document.body.innerHTML = '<div id="left"></div><div id="topRight"></div><div id="host"></div>';
  host = document.querySelector("#host")!;
  mocks.checkAttempt.mockReset();
  mocks.notify.mockReset();
  atoms = createStore();
  // A closed tab drops its atom, so every test takes the new one.
  practice = mistakePracticeFamily("tab-1");
  mocks.engine = { type: "local", id: "engine", name: "Stockfish" };
  atoms.set(moveNotationTypeAtom, "english");
  atoms.set(
    practice,
    startMistakePractice(
      {
        documentId: 1,
        goMode: { t: "Depth", c: 12 },
        exercises: { white: [blunder], black: [blunder, blunder] },
      },
      "black",
    ),
  );
  await mount();
});

afterEach(async () => {
  await act(async () => root.unmount());
  disposeTabAtoms("tab-1");
});

test("shows the position before the mistake with the played move and no answer", () => {
  expect(boardFen()).toBe(FEN);
  expect(surface()).toMatchObject({ orientation: "black", canPlay: true, takesKeyboard: true });
  expect(surface().lastMove).toEqual(["f1", "c4"]);
  expect(surface().drawable.autoShapes).toEqual([
    { orig: "g8", dest: "f6", brush: "reviewPlayed" },
  ]);
  expect(panel()).toContain("MistakePractice.Prompt:Nf6");
  expect(panel()).not.toContain("g6");
});

test("the better move is found without the engine, the line is shown and the next one follows", async () => {
  await play("g7g6");
  expect(mocks.checkAttempt).not.toHaveBeenCalled();
  expect(phase()).toBe("found");
  expect(surface()).toMatchObject({ canPlay: false, lastMove: ["g7", "g6"] });
  expect(surface().drawable.autoShapes).toEqual([]);
  expect(boardFen()).toBe(AFTER_G6);
  expect(panel()).toContain("MistakePractice.EngineChoice:g6 4. Qf3");
  await click("MistakePractice.Next");
  expect(atoms.get(practice)).toMatchObject({ index: 1, found: 1, phase: { kind: "solving" } });
});

test("the game's own move is wrong and the position comes back for another try", async () => {
  await play("g8f6");
  expect(mocks.checkAttempt).not.toHaveBeenCalled();
  expect(phase()).toBe("wrong");
  expect(boardFen()).toBe(FEN);
  expect(surface().canPlay).toBe(true);
  expect(panel()).not.toContain("g6");
});

test.each([
  ["good", "found", 1],
  ["mistake", "wrong", 0],
  ["unknown", "unchecked", 0],
])("the engine's verdict %s makes the try %s", async (verdict, expected, found) => {
  let answer!: (verdict: string) => void;
  mocks.checkAttempt.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await play("d8e7");
  expect(phase()).toBe("checking");
  expect(boardFen()).toBe(AFTER_QE7);
  expect(surface().canPlay).toBe(false);
  expect(atoms.get(activeUserReportsAtom)).toBe(1);
  expect(mocks.checkAttempt).toHaveBeenCalledWith({
    tab: "tab-1",
    engine: mocks.engine,
    goMode: { t: "Depth", c: 12 },
    exercise: blunder,
    move: parseUci("d8e7"),
    attempt: { uci: "d8e7", san: "Qe7" },
    signal: expect.any(AbortSignal),
  });
  await act(async () => answer(verdict));
  expect(atoms.get(practice)).toMatchObject({ found, phase: { kind: expected } });
  expect(atoms.get(activeUserReportsAtom)).toBe(0);
});

test("a failed check says so and takes another try", async () => {
  mocks.checkAttempt.mockRejectedValue(new Error("engine died"));
  await play("d8e7");
  expect(phase()).toBe("unchecked");
  expect(mocks.notify).toHaveBeenCalledTimes(1);
  expect(surface().canPlay).toBe(true);
});

test("without an engine only the known moves get a verdict", async () => {
  mocks.engine = null;
  await play("d8e7");
  expect(phase()).toBe("unchecked");
  expect(mocks.checkAttempt).not.toHaveBeenCalled();
});

test("showing the solution ends a running check, whose late verdict counts for nothing", async () => {
  let answer!: (verdict: string) => void;
  mocks.checkAttempt.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await play("d8e7");
  await click("Training.ShowSolution");
  expect(mocks.checkAttempt.mock.calls[0][0].signal.aborted).toBe(true);
  await act(async () => answer("good"));
  expect(atoms.get(practice)).toMatchObject({ found: 0, phase: { kind: "shown" } });
  expect(surface().drawable.autoShapes).toContainEqual({
    orig: "g7",
    dest: "g6",
    brush: "reviewBetter",
  });
});

test("a check the player cancelled reports nothing when the native search rejects", async () => {
  let fail!: (error: Error) => void;
  mocks.checkAttempt.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await play("d8e7");
  await click("Training.ShowSolution");
  await act(async () => fail(new Error("gone")));
  expect(phase()).toBe("shown");
  expect(mocks.notify).not.toHaveBeenCalled();
  expect(atoms.get(activeUserReportsAtom)).toBe(0);
});

test("a check cancelled from outside gives the try back without an error", async () => {
  mocks.checkAttempt.mockRejectedValue({ category: "cancelled", message: "Analysis cancelled" });
  await play("d8e7");
  expect(phase()).toBe("solving");
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("Enter goes on once the exercise is resolved, not before", async () => {
  await act(async () => void press("Enter"));
  expect(atoms.get(practice)).toMatchObject({ index: 0, phase: { kind: "solving" } });
  await play("g7g6");
  await act(async () => void press("Enter"));
  expect(atoms.get(practice)).toMatchObject({ index: 1, phase: { kind: "solving" } });
});

test("leaving the tab during a check cancels it and unlocks the board for the return", async () => {
  let fail!: (error: Error) => void;
  mocks.checkAttempt.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await play("d8e7");
  await act(async () => root.unmount());
  await act(async () => fail(new Error("gone")));
  expect(atoms.get(activeUserReportsAtom)).toBe(0);
  expect(mocks.notify).not.toHaveBeenCalled();
  expect(mocks.checkAttempt.mock.calls[0][0].signal.aborted).toBe(true);
  expect(phase()).toBe("solving");
  await mount();
  expect(surface().canPlay).toBe(true);
});

test("the summary counts found moves, repeats the side or offers the other, and closes", async () => {
  await play("g7g6");
  await click("MistakePractice.Next");
  await click("Training.ShowSolution");
  await click("MistakePractice.Next");
  expect(panel()).toContain("MistakePractice.Summary:1/2");
  await click("MistakePractice.Again");
  expect(atoms.get(practice)).toMatchObject({ side: "black", index: 0, found: 0 });
  await act(async () => atoms.set(practice, (s) => s && { ...s, phase: { kind: "finished" } }));
  await click("MistakePractice.WhiteMistakes:1");
  expect(atoms.get(practice)).toMatchObject({ side: "white", index: 0 });
  await act(async () => atoms.set(practice, (s) => s && { ...s, phase: { kind: "finished" } }));
  expect(panel()).toContain("MistakePractice.BlackMistakes:2");
  await act(async () =>
    atoms.set(practice, (s) => s && { ...s, exercises: { ...s.exercises, black: [] } }),
  );
  expect(panel()).not.toContain("MistakePractice.BlackMistakes");
  await click("MistakePractice.BackToGame");
  expect(atoms.get(practice)).toBeNull();
});

test("the report's button starts the known player's side, or asks for the side", async () => {
  const onStart = vi.fn();
  const render = (
    exercises: Record<"white" | "black", MistakeExercise[]>,
    userSide: "white" | "black" | null,
  ) =>
    act(async () =>
      root.render(
        <MantineProvider>
          <PracticeMistakesButton exercises={exercises} userSide={userSide} onStart={onStart} />
        </MantineProvider>,
      ),
    );
  await render({ white: [], black: [] }, "white");
  expect(host.querySelector("button")).toBeNull();

  await render({ white: [blunder], black: [blunder, blunder] }, "black");
  await click("MistakePractice.Start:2");
  expect(onStart).toHaveBeenLastCalledWith("black");

  await render({ white: [blunder], black: [] }, "black");
  await click("MistakePractice.Title");
  expect(onStart).toHaveBeenCalledTimes(1);
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("MistakePractice.WhiteMistakes:1"),
  );
  await click("MistakePractice.WhiteMistakes");
  expect(onStart).toHaveBeenLastCalledWith("white");
});

test("a tried castling move highlights the king's squares", async () => {
  const fen = "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R b KQkq - 0 1";
  await act(async () =>
    atoms.set(practice, (session) => ({
      ...session!,
      exercises: {
        ...session!.exercises,
        black: [{ ...blunder, fen, playedSan: "a6", betterLine: ["O-O"] }],
      },
      index: 0,
    })),
  );
  await play("e8h8");
  expect(phase()).toBe("found");
  expect(surface().lastMove).toEqual(["e8", "g8"]);
});
