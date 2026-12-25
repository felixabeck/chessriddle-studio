// The atoms load first, as in the app: tab families register while they initialise.
import "@/state/atoms";
import { MantineProvider } from "@mantine/core";
import type { Config } from "@lichess-org/chessground/config";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { EndgameCatalog, EndgameExerciseAnswer, EndgameJudgement } from "@/bindings";
import { endgameSessions } from "@/state/endgameTraining";
import { installMatchMediaStub } from "@/tests/matchMedia";
import EndgameTraining from "./EndgameTraining";

const board = vi.hoisted(() => ({ drawable: undefined as Config["drawable"] }));
vi.mock("@/components/puzzles/PuzzleBoardSurface", () => ({
  default: ({ drawable }: { drawable?: Config["drawable"] }) => {
    board.drawable = drawable;
    return <div />;
  },
}));
vi.mock("@/components/common/GameNotation", () => ({ default: () => <div /> }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/utils/moveSound", () => ({ playMoveSound: vi.fn() }));

const native = vi.hoisted(() => ({
  endgameCatalog: vi.fn(),
  endgameNextExercise: vi.fn(),
  endgameJudgeMove: vi.fn(),
  coachPracticeSessionAppend: vi.fn(async () => ({ stored: 1, cut: false, lastNumber: 1 })),
  coachPracticeSessionEnd: vi.fn(async () => true),
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<{ tauri: object }>();
  return { ...actual, tauri: { ...actual.tauri, ...native } };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub({ matches: () => true, media: (query) => query });
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const catalog: EndgameCatalog = {
  families: [
    {
      family: "kingPawnKing",
      tableSet: "builtin",
      tables: "ready",
      techniques: [{ technique: "pawnWin", role: "attacker", levels: [5, 4, 3] }],
    },
  ],
};

let root: Root | undefined;

beforeEach(() => {
  document.body.innerHTML =
    '<div id="left"></div><div id="topRight"></div><div id="bottomRight"></div><div id="app"></div>';
});

afterEach(async () => {
  await act(async () => root?.unmount());
  endgameSessions.remove("tab");
  document.body.innerHTML = "";
});

/** Plays `refused` from `fen` and asks for the correct move; answers the shapes on the board. */
async function shapesAfterShowing(
  fen: string,
  refused: string,
  correctMove: string,
  trainee: "white" | "black" = "white",
) {
  native.endgameCatalog.mockResolvedValue(catalog);
  const exercise: EndgameExerciseAnswer = {
    kind: "exercise",
    fen,
    trainee,
    technique: "pawnWin",
    level: 0,
    index: 0,
  };
  native.endgameNextExercise.mockResolvedValue(exercise);
  const thrown: EndgameJudgement = { kind: "thrown", reason: "winLost", correctMove };
  native.endgameJudgeMove.mockResolvedValue(thrown);
  root = createRoot(document.getElementById("app")!);
  await act(async () =>
    root!.render(
      <MantineProvider>
        <Provider store={createStore()}>
          <EndgameTraining id="tab" />
        </Provider>
      </MantineProvider>,
    ),
  );
  await vi.waitFor(() => expect(endgameSessions.get("tab")?.phase).toBe("playing"));
  await act(async () => endgameSessions.play("tab", refused));
  await act(async () => {
    document.querySelector<HTMLButtonElement>("[data-endgame-show-move]")!.click();
  });
  return board.drawable?.autoShapes;
}

test("a shown promotion draws the piece it means on the target square", async () => {
  expect(await shapesAfterShowing("8/k1P5/2K5/8/8/8/8/8 w - - 0 1", "c7c8q", "c7c8r")).toEqual([
    { orig: "c7", dest: "c8", brush: "green" },
    { orig: "c8", piece: { role: "rook", color: "white" } },
  ]);
});

test("the drawn piece has the trainee's colour", async () => {
  const shapes = await shapesAfterShowing(
    "8/8/8/8/8/2k5/K1p5/8 b - - 0 1",
    "c2c1q",
    "c2c1r",
    "black",
  );
  expect(shapes?.[1]).toEqual({ orig: "c1", piece: { role: "rook", color: "black" } });
});

test("another shown move draws its arrow only", async () => {
  expect(await shapesAfterShowing("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "e2e4", "e1d2")).toEqual([
    { orig: "e1", dest: "d2", brush: "green" },
  ]);
});
