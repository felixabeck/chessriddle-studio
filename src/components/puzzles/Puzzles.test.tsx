import { BoardNotationVisibilityContext } from "@/components/tabs/boardNotationVisibility";
import { WorkspaceTabScope } from "@/state/tabScope";
import { MantineProvider } from "@mantine/core";
import { Provider, createStore, useAtom, type PrimitiveAtom } from "jotai";
import { act, useContext, type ComponentProps } from "react";
import type { Config } from "@lichess-org/chessground/config";
import type { DrawShape } from "@lichess-org/chessground/draw";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type {
  ErrorCategory,
  NotebookEntry,
  TrainingPuzzle,
  TrainingVerdict,
  PathRef,
  Puzzle as NativePuzzle,
  PuzzleDatabaseInfo,
  PuzzleDatabaseListing,
  PuzzleRootDescriptor,
  UnusablePuzzleDatabase,
} from "@/bindings";
import { TreeStateContext, TreeStateProvider } from "@/components/common/TreeStateContext";
import {
  validateMoveSequence,
  closeTreeStore,
  retargetTreeStore,
  type TreeStore,
} from "@/state/store/tree";
import { makeUci, parseSquare } from "chessops";
import type { Key } from "@lichess-org/chessground/types";
import { positionFromFen } from "@/utils/chessops";
import { uciLineTree } from "@/utils/uciLine";
import { INITIAL_FEN } from "chessops/fen";
import { getPuzzleProgress, type Puzzle } from "@/utils/puzzles";
import { defaultPuzzleDatabaseProgressId } from "@/utils/db";
import { defaultTree, getBoardState, getNodeAtPath, type TreeState } from "@/utils/treeReducer";
import {
  askPuzzleNoteAtom,
  puzzleTimerFamily,
  chooseVariationAtom,
  jumpToNextPuzzleAtom,
  progressivePuzzlesAtom,
  puzzleRatingRangeAtom,
  puzzleThemeAtom,
  puzzleWorkspaceGenerationAtom,
  selectedPuzzleDbAtom,
  trackPuzzleTimeAtom,
  activeTabAtom,
  tabsAtom,
} from "@/state/atoms";
import { chessRiddleTrainingSessions as sessions } from "@/state/chessRiddleTraining";
import { coachNotebookRevisionAtom } from "@/state/coachNotebookRevision";
import { lessonTrainingSessions as lessonSessions } from "@/state/lessonTraining";
import { trainingSettings } from "@/state/chessRiddleTrainingSettings";
import { trainingSummary } from "@/state/chessRiddleTrainingSummary";
import { keyMapAtom } from "@/state/keybinds";
import { personalStartRequestAtom } from "@/state/personalCoach";
import { replyPaceAtom, type ReplyPace } from "@/state/replyPace";
import * as puzzleSessions from "@/state/puzzleSession";
import { TauriCommandError } from "@/platform/tauri";
import { NotebookCommandError } from "@/platform/coach";
import { press } from "@/tests/keyboard";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installInlineComputedStyleStub } from "@/tests/computedStyle";
import { catalogueI18n, shippedCatalogues } from "@/tests/catalogues";
import i18n from "@/i18n";
import type { SupportedLocale } from "@/i18n";
import deDECatalogue from "@/translation/de-DE.json";
import enUSCatalogue from "@/translation/en-US.json";
import Puzzles, { leaveLessonTraining } from "./Puzzles";
import ChessRiddleTraining from "@/components/chessriddle/ChessRiddleTraining";
import { defaultTrainingSettings } from "@/state/chessRiddleTrainingSettings";
import { nextRequest, openingBlunderPuzzle } from "@/tests/trainingFixtures";
import { expectHoverTooltip } from "@/tests/tooltip";
import type AddPuzzle from "./AddPuzzle";
import {
  selectedPuzzleIndex,
  puzzleSchema,
  puzzleSessionBytes,
  MAX_PUZZLE_ATTEMPTS,
  MAX_PUZZLE_SESSION_BYTES,
  type PuzzleSession,
} from "@/state/puzzleSession";
import { tabStorage } from "@/state/store/tabStorage";
import { disposeTabAtoms } from "@/state/atoms/tabFamilies";
import { offlinePuzzleSessions } from "@/state/offlinePuzzleRecords";
import { deserializeStorageValue, serializeStorageValue } from "@/state/store/debouncedStorage";

const mocks = vi.hoisted(() => ({
  language: "en-US",
  chessriddleTrainingAvailable: vi.fn(),
  notebookLessonTrainingItems: vi.fn(),
  notebookRecordLessonReview: vi.fn(),
  chessriddleTrainingSettings: vi.fn(),
  chessriddleSaveTrainingSettings: vi.fn(),
  chessriddleTrainingMotifs: vi.fn(),
  chessriddleTrainingNext: vi.fn(),
  chessriddleTrainingClassify: vi.fn(),
  chessriddleTrainingSolvingAid: vi.fn(),
  chessriddleTrainingSubmit: vi.fn(),
  coachPracticeSessionAppend: vi.fn(),
  coachPracticeSessionEnd: vi.fn(),
  coachPracticeAttemptNote: vi.fn(),
  coachPracticeAttemptNoteRead: vi.fn(),
  notebookListMistakeCategories: vi.fn(),
  chessriddleMistakeCount: vi.fn(),
  chessriddleOpenPage: vi.fn(),
  chessriddleAccount: vi.fn(),
  waitingChessriddleSignIn: vi.fn(),
  connectChessriddle: vi.fn(),
  getPuzzleWorkspace: vi.fn(),
  listPuzzleDatabases: vi.fn(),
  getPuzzleThemes: vi.fn(),
  getPuzzle: vi.fn(),
  getSoundServerPort: vi.fn(),
  deletePuzzleDatabase: vi.fn(),
  getThemesForPuzzle: vi.fn(),
  notificationShow: vi.fn(),
  playSound: vi.fn(),
  board: null as Config | null,
  selectedDatabase: null as string | null,
  addPuzzleProps: null as ComponentProps<typeof AddPuzzle> | null,
  realAddPuzzle: false,
  getDefaultPuzzleDatabases: vi.fn(),
  issuePuzzleWorkspace: vi.fn(),
  issuePuzzleDownloadDestination: vi.fn(),
  downloadFile: vi.fn(),
  withDownloadTicket: vi.fn(),
  cancelDownload: vi.fn(),
  cancelDownloadForProgress: vi.fn(),
  getProgress: vi.fn(),
  clearProgress: vi.fn(),
  subscribeProgress: vi.fn(),
}));

vi.mock("@/utils/sound", () => ({ playSound: mocks.playSound }));
const coachOn = vi.hoisted(() => ({ atom: null as unknown }));
vi.mock("@/state/coachAvailability", async (importOriginal) => {
  const { atom } = await import("jotai");
  coachOn.atom = atom(false);
  return { ...(await importOriginal<object>()), coachUsableAtom: coachOn.atom };
});
vi.mock("@/platform/native", async () => ({
  ...(await vi.importActual<typeof import("@/platform/native")>("@/platform/native")),
  platform: () => "linux",
}));

const i18nOverride = vi.hoisted(() => ({
  t: null as ((key: string, options?: { value?: string }) => string) | null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { value?: string }) =>
      i18nOverride.t
        ? i18nOverride.t(key, options)
        : key === "Common.SecondsShort"
          ? `${key}:${options?.value}`
          : key,
    i18n: { language: mocks.language },
  }),
}));
vi.mock("@/i18n", async (original) => ({
  ...(await original<typeof import("@/i18n")>()),
  default: {
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  },
}));
vi.mock("@/platform/tauri", async () => {
  const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  return {
    ...actual,
    withDownloadTicket: mocks.withDownloadTicket,
    tauriSubscriptions: {
      ...actual.tauriSubscriptions,
      progress: mocks.subscribeProgress,
      // The ChessRiddle card listens for its sign-in link; no sign-in runs here.
      signInLink: async () => () => {},
    },
    tauri: {
      chessriddleTrainingAvailable: mocks.chessriddleTrainingAvailable,
      notebookLessonTrainingItems: mocks.notebookLessonTrainingItems,
      notebookRecordLessonReview: mocks.notebookRecordLessonReview,
      chessriddleTrainingSettings: mocks.chessriddleTrainingSettings,
      chessriddleSaveTrainingSettings: mocks.chessriddleSaveTrainingSettings,
      chessriddleTrainingMotifs: mocks.chessriddleTrainingMotifs,
      chessriddleTrainingNext: mocks.chessriddleTrainingNext,
      chessriddleTrainingClassify: mocks.chessriddleTrainingClassify,
      chessriddleTrainingSolvingAid: mocks.chessriddleTrainingSolvingAid,
      coachPracticeSessionAppend: mocks.coachPracticeSessionAppend,
      coachPracticeSessionEnd: mocks.coachPracticeSessionEnd,
      coachPracticeAttemptNote: mocks.coachPracticeAttemptNote,
      coachPracticeAttemptNoteRead: mocks.coachPracticeAttemptNoteRead,
      notebookListMistakeCategories: mocks.notebookListMistakeCategories,
      chessriddleTrainingSubmit: mocks.chessriddleTrainingSubmit,
      chessriddleMistakeCount: mocks.chessriddleMistakeCount,
      chessriddleOpenPage: mocks.chessriddleOpenPage,
      chessriddleAccount: mocks.chessriddleAccount,
      waitingChessriddleSignIn: mocks.waitingChessriddleSignIn,
      connectChessriddle: mocks.connectChessriddle,
      getPuzzleWorkspace: mocks.getPuzzleWorkspace,
      listPuzzleDatabases: mocks.listPuzzleDatabases,
      getPuzzleThemes: mocks.getPuzzleThemes,
      getPuzzle: mocks.getPuzzle,
      getSoundServerPort: mocks.getSoundServerPort,
      deletePuzzleDatabase: mocks.deletePuzzleDatabase,
      getThemesForPuzzle: mocks.getThemesForPuzzle,
      issuePuzzleWorkspace: mocks.issuePuzzleWorkspace,
      issuePuzzleDownloadDestination: mocks.issuePuzzleDownloadDestination,
      downloadFile: mocks.downloadFile,
      cancelDownload: mocks.cancelDownload,
      cancelDownloadForProgress: mocks.cancelDownloadForProgress,
      getProgress: mocks.getProgress,
      clearProgress: mocks.clearProgress,
    },
  };
});
vi.mock("@/utils/db", async (original) => ({
  ...(await original<typeof import("@/utils/db")>()),
  getDefaultPuzzleDatabases: mocks.getDefaultPuzzleDatabases,
}));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationShow },
}));
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (props: Config) => {
    mocks.board = props;
    return (
      <div
        data-testid="actual-puzzle-board"
        data-fen={props.fen}
        data-orientation={props.orientation}
      />
    );
  },
}));
vi.mock("@/components/boards/BoardFrame", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@mantine/core", async (original) => {
  const actual = await original<typeof import("@mantine/core")>();
  return {
    ...actual,
    Select: (props: ComponentProps<typeof actual.Select>) => {
      if (props.placeholder === "Puzzle.SelectDatabase")
        mocks.selectedDatabase = props.value ?? null;
      return <actual.Select {...props} />;
    },
  };
});
vi.mock("./AddPuzzle", async (original) => {
  const { default: ActualAddPuzzle } = await original<typeof import("./AddPuzzle")>();
  return {
    default: (props: ComponentProps<typeof AddPuzzle>) => {
      mocks.addPuzzleProps = props;
      return (
        <>
          <div data-testid="puzzle-database-count">{props.puzzleDbs.length}</div>
          {mocks.realAddPuzzle && <ActualAddPuzzle {...props} />}
        </>
      );
    },
  };
});
vi.mock("../common/ConfirmModal", () => ({
  default: ({ opened, onConfirm }: { opened: boolean; onConfirm: () => Promise<void> }) =>
    opened ? (
      <button type="button" data-testid="confirm-delete" onClick={() => void onConfirm()}>
        confirm
      </button>
    ) : null,
}));
vi.mock("../common/GameNotation", () => ({ default: () => null }));
// The analysis board's Engines panel and listener have their own tests; here they only mark presence.
vi.mock("@/components/panels/analysis/AnalysisPanel", () => ({
  default: () => <div data-testid="engines-panel" />,
}));
vi.mock("@/components/boards/EvalListener", () => ({ default: () => null }));
vi.mock("../common/ChallengeHistory", async (original) => {
  const actual = await original<typeof import("../common/ChallengeHistory")>();
  return {
    default: (props: ComponentProps<typeof actual.default>) => (
      <div
        data-testid="puzzle-state"
        data-count={props.challenges.length}
        data-current={props.current}
        data-database={mocks.selectedDatabase ?? "none"}
        data-themes={((props.challenges[0] as Puzzle | undefined)?.themes ?? []).join(",")}
      >
        <actual.default {...props} />
      </div>
    ),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub({
  matches: (query) => query.includes("prefers-reduced-motion"),
  media: (query) => query,
});
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(window, "ResizeObserver", {
  writable: true,
  value: ResizeObserverStub,
});
installInlineComputedStyleStub();
Object.defineProperty(Element.prototype, "scrollIntoView", {
  configurable: true,
  value: () => undefined,
});

const selectedDb = { id: "puzzle-db-1" };
const selectedDatabase: PuzzleDatabaseInfo = {
  title: "Tactics.db3",
  description: "Tactics",
  puzzleCount: 1,
  storageSize: 1n,
  path: selectedDb,
};
const otherDb = { id: "puzzle-db-2" };
const otherDatabase: PuzzleDatabaseInfo = {
  ...selectedDatabase,
  title: "Other.db3",
  path: otherDb,
};
const listing = (
  databases: PuzzleDatabaseInfo[],
  unusable: UnusablePuzzleDatabase[] = [],
): PuzzleDatabaseListing => ({ databases, unusable });
const workspace: PuzzleRootDescriptor = {
  root: { id: { id: "puzzle-root" }, kind: "puzzleRoot" },
  displayName: "Puzzles",
};
const trainingPuzzle: TrainingPuzzle = {
  id: 123,
  source: "tactics",
  preEntranceFen: INITIAL_FEN,
  entranceMove: "e2e4",
  decisionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
  sideToMove: "black",
  puzzleRating: 1500,
  solutionPlyCount: 3,
  kind: "tactic",
  game: null,
  ratedPin: null,
};
const connectedAccount = {
  status: "connected",
  account: { handle: "account", user_id: "user-account", username: "Alex", plan: "gold" },
  durability_uncertain: false,
};

test.each(shippedCatalogues())(
  "puzzle source and connection strings resolve in $locale without fallback",
  async ({ locale }) => {
    const instance = await catalogueI18n(locale as SupportedLocale);
    for (const key of [
      "Puzzle.Source.Label",
      "Puzzle.Source.ChessRiddle",
      "Puzzle.Source.Offline",
      "Puzzle.Source.Lessons",
      "Puzzle.Source.UseOffline",
      "Training.ConnectPrompt",
      "Training.TryAgain",
    ]) {
      expect(instance.t(key)).not.toBe(key);
      expect(instance.t(key).trim()).not.toBe("");
    }
  },
);

const wrongVerdict: TrainingVerdict = {
  isCorrect: false,
  tooShort: false,
  ratingChange: 0,
  playerRating: null,
  puzzleRating: 1500,
  rated: false,
  ratingPending: false,
  feedback: { code: "incorrect" },
  correctVariation: [],
  incorrectMove: null,
  correctMove: null,
  incorrectMovePath: null,
};
/** Whether the view hides the area under the training column right now. */
let areaHidden = false;
const setAreaHidden = (hidden: boolean) => {
  areaHidden = hidden;
};
async function renderSource(
  puzzleSource?: "chessriddle" | "offline" | "lessons",
  { entranceDue = false } = {},
) {
  const atoms = createStore();
  atoms.set(tabsAtom, [
    {
      value: "puzzles-test",
      type: "puzzles",
      name: "Puzzles",
      gameOrigin: { kind: "none" },
      ...(puzzleSource ? { puzzleSource } : {}),
    },
  ]);
  await renderPuzzles({ atoms });
  // A loaded puzzle waits at the start position; most tests begin once its entrance move is played.
  if (!entranceDue) await act(async () => sessions.playEntrance("puzzles-test"));
  return atoms;
}
async function clickTraining(key: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === key || node.getAttribute("aria-label") === key,
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
/** Opens the top bar's mode menu and picks one of its items (a mode, Mistakes, the website). */
async function clickModeMenu(key: string) {
  const target = document.querySelector<HTMLButtonElement>("[data-training-mode]");
  expect(target).not.toBeNull();
  await act(async () => target!.click());
  let item: HTMLElement | undefined;
  await vi.waitFor(() => {
    item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) =>
      node.textContent?.includes(key),
    );
    expect(item).toBeDefined();
  });
  await act(async () => item!.click());
}

test.each([undefined, "offline", "chessriddle"] as const)(
  "effective source for stored %s during and after availability",
  async (source) => {
    const pending = deferred<boolean>();
    mocks.chessriddleTrainingAvailable.mockReturnValueOnce(pending.promise);
    const atoms = await renderSource(source);
    expect(document.querySelector("[data-training-panel]") !== null).toBe(source === "chessriddle");
    for (const available of [true, false]) {
      await act(async () => {
        if (available) pending.resolve(true);
        else {
          mocks.chessriddleTrainingAvailable.mockResolvedValue(false);
          await sessions.available("puzzles-test");
        }
      });
      expect(document.querySelector("[data-training-panel]") !== null).toBe(
        source === "chessriddle" && available,
      );
      // The switch is always there; it offers ChessRiddle only while it is available.
      expect(document.querySelector('[aria-label="Puzzle.Source.Label"]')).not.toBeNull();
      expect(document.querySelector('input[value="chessriddle"]') !== null).toBe(available);
      // The width check measures exactly the sources on offer.
      const measured = [...document.querySelectorAll<HTMLElement>("[data-text]")]
        .map((text) => text.dataset.text)
        .filter((text) => text?.startsWith("Puzzle.Source."));
      expect(measured).toHaveLength(available ? 3 : 2);
      expect(atoms.get(tabsAtom)[0].puzzleSource).toBe(source);
    }
  },
);

const lessonReviewStored = {
  due: 1_900_000_000_000,
  stability: 3,
  difficulty: 5,
  elapsedDays: 0,
  scheduledDays: 3,
  reps: 1,
  lapses: 0,
  state: "review",
  lastReview: 1_800_000_000_000,
  updatedAt: 1_800_000_000_000,
} as const;
const lessonEntry: NotebookEntry = {
  id: "lesson-1",
  kind: "lesson",
  writer: "user",
  title: "Restrict opponent's play",
  body: "White wants Nb3; a5 stops it.",
  group: null,
  source: null,
  inFocus: false,
  archived: false,
  positionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
  orientation: "black",
  lineSan: ["c5", "Nf3"],
  createdAt: 1000,
  updatedAt: 1000,
  pictureId: null,
  coachChanged: false,
  whenToUse: null,
  sourceId: null,
  contentId: null,
  rowNumberHint: null,
  originLabel: null,
  originWhite: null,
};

// The lesson view is a lazy chunk. Its first import (slow under coverage instrumentation)
// happens here, so no test's waitFor has to outlast it.
beforeAll(async () => {
  await import("./LessonTraining");
}, 60_000);

test.each(["g1", "h1"] as const)(
  "a lesson's castling move entered on %s marks the king's squares, revealed too",
  async (dest) => {
    mocks.notebookLessonTrainingItems.mockResolvedValue({
      items: [
        {
          entry: {
            ...lessonEntry,
            positionFen: "4k3/8/8/8/8/8/8/4K2R w K - 0 1",
            orientation: "white",
            lineSan: ["O-O"],
          },
          review: null,
        },
      ],
      groups: [],
    });
    await renderSource("lessons");
    await vi.waitFor(() =>
      expect(document.querySelector("[data-lesson-training-thinking]")).not.toBeNull(),
    );
    await act(async () => mocks.board!.movable!.events!.after!("e1", dest, { premove: false }));
    expect(mocks.board?.lastMove).toEqual(["e1", "g1"]);
    // Revealed, the board starts at the lesson's position and follows the moves played on it.
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((node) => node.textContent === "LessonTraining.Reveal")!
        .click(),
    );
    expect(mocks.board?.lastMove).toBeUndefined();
    await act(async () => mocks.board!.movable!.events!.after!("e1", dest, { premove: false }));
    expect(mocks.board?.lastMove).toEqual(["e1", "g1"]);
  },
);

test("lesson training hides the title, takes one move, reveals and rates without a verdict", async () => {
  mocks.notebookLessonTrainingItems.mockResolvedValue({
    items: [{ entry: lessonEntry, review: null }],
    groups: [],
  });
  mocks.notebookRecordLessonReview.mockImplementation(async (input: { due: number }) => ({
    ...input,
    updatedAt: 2000,
  }));
  await renderSource("lessons");
  // The lesson view is loaded on demand.
  await vi.waitFor(() =>
    expect(document.querySelector("[data-lesson-training-thinking]")).not.toBeNull(),
  );
  const card = () => document.querySelector("[data-lesson-training-card]")!;
  expect(card().textContent).toContain("LessonTraining.HiddenTitle");
  expect(card().textContent).not.toContain(lessonEntry.title);
  const reveal = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === "LessonTraining.Reveal",
    )!;
  expect(reveal().disabled).toBe(true);
  expect(mocks.board?.movable?.color).toBe("black");
  await act(async () => mocks.board!.movable!.events!.after!("c7", "c5", { premove: false }));
  // One move only: the board locks until Reveal.
  expect(mocks.board?.movable?.color).toBeUndefined();
  expect(document.querySelector("[data-lesson-training-committed]")).not.toBeNull();
  await act(async () => reveal().click());
  expect(card().textContent).toContain(lessonEntry.title);
  expect(document.querySelector('[data-lesson-training-same="true"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain("Board.Practice.Correct");
  expect(document.body.textContent).toContain("LessonTraining.HowWell");
  expect(mocks.board?.movable?.color).toBe("black");
  // The rating buttons carry the next interval after their label.
  const good = [...document.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
    node.textContent?.startsWith("Board.Practice.Good"),
  )!;
  await act(async () => good.click());
  expect(mocks.notebookRecordLessonReview).toHaveBeenCalledWith(
    expect.objectContaining({ entryId: "lesson-1", reps: 1 }),
    { kind: "nothing" },
  );
  expect(document.querySelector("[data-lesson-training-caught-up]")).not.toBeNull();
});

test("leaving lesson training ends its session; coming back loads again", async () => {
  mocks.notebookLessonTrainingItems.mockResolvedValue({
    items: [{ entry: lessonEntry, review: null }],
    groups: [],
  });
  const atoms = await renderSource("lessons");
  await vi.waitFor(() => expect(lessonSessions.get("puzzles-test")?.phase).toBe("thinking"));
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="offline"]')!.click(),
  );
  expect(atoms.get(tabsAtom)[0].puzzleSource).toBe("offline");
  await vi.waitFor(() => expect(lessonSessions.get("puzzles-test")).toBeUndefined());
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="lessons"]')!.click(),
  );
  await vi.waitFor(() => expect(lessonSessions.get("puzzles-test")?.phase).toBe("thinking"));
  expect(mocks.notebookLessonTrainingItems).toHaveBeenCalledTimes(2);
});

async function fireKey(key: string, code: string, options: KeyboardEventInit = {}) {
  const init = { key, code, bubbles: true, ...options };
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", init));
    document.body.dispatchEvent(new KeyboardEvent("keyup", init));
  });
}
function buttonStartingWith(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
    node.textContent?.startsWith(label),
  );
}
async function renderLessons(items: { entry: NotebookEntry; review: null }[]) {
  mocks.notebookLessonTrainingItems.mockResolvedValue({ items, groups: [] });
  const atoms = await renderSource("lessons");
  await vi.waitFor(() =>
    expect(document.querySelector("[data-lesson-training-card]")).not.toBeNull(),
  );
  await vi.waitFor(() => expect(lessonSessions.get("puzzles-test")?.phase).not.toBe("loading"));
  return atoms;
}

test("after Reveal a different move is marked, the board is free and the line can be stepped", async () => {
  await renderLessons([{ entry: lessonEntry, review: null }]);
  await act(async () => mocks.board!.movable!.events!.after!("d7", "d5", { premove: false }));
  expect(areaHidden).toBe(true);
  await act(async () => buttonStartingWith("LessonTraining.Reveal")!.click());
  expect(document.querySelector('[data-lesson-training-same="false"]')).not.toBeNull();
  // The engine card runs on the revealed line, and takes no room before it.
  expect(areaHidden).toBe(false);
  expect(document.querySelector('[data-testid="engines-panel"]')).not.toBeNull();
  const tree = () => lessonSessions.get("puzzles-test")!.treeStore!.getState();
  expect(tree().root.children.map((child) => child.san)).toEqual(["c5", "d5"]);
  // The board is free again: a further move enters the revealed tree.
  expect(mocks.board?.movable?.color).toBe("black");
  await act(async () => mocks.board!.movable!.events!.after!("e7", "e5", { premove: false }));
  expect(tree().position).toEqual([2]);
  const step = (label: string) =>
    document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  await act(async () => step("Training.FirstPosition").click());
  expect(tree().position).toEqual([]);
  await act(async () => step("Training.LastPosition").click());
  expect(tree().position).toEqual([0, 0]);
  // From inside the player's own line, "Last" goes to that line's end, not the main line's.
  await act(async () => tree().goToMove([1]));
  await act(async () => mocks.board!.movable!.events!.after!("g1", "f3", { premove: false }));
  await act(async () => tree().goToMove([1]));
  await act(async () => step("Training.LastPosition").click());
  expect(tree().position).toEqual([1, 0]);
});

test("a revealed lesson offers the choice at a branch, and Enter plays it", async () => {
  await renderLessons([{ entry: lessonEntry, review: null }]);
  await act(async () => mocks.board!.movable!.events!.after!("d7", "d5", { premove: false }));
  press("ArrowRight");
  expect(chooserShapes()).toEqual([]);
  await act(async () => buttonStartingWith("LessonTraining.Reveal")!.click());
  const tree = () => lessonSessions.get("puzzles-test")!.treeStore!.getState();
  await act(async () => tree().goToStart());
  press("ArrowRight");
  expect(chooserShapes()).toEqual(["c7c5", "d7d5"]);
  for (const grade of ["1", "2", "3", "4"]) await fireKey(grade, `Digit${grade}`);
  expect(mocks.notebookRecordLessonReview).not.toHaveBeenCalled();
  press("ArrowDown");
  press("Enter", { target: keyboardFocused("[data-lesson-training-rating] button") });
  expect(tree().position).toEqual([1]);
  await clickTraining("Training.PreviousPosition");
  await clickTraining("Training.NextPosition");
  expect(chooserShapes()).toEqual(["c7c5", "d7d5"]);
  await clickTraining("Training.NextPosition");
  expect(tree().position).toEqual([0]);
});

test("releasing a left lesson session keeps it when the tab came back meanwhile", async () => {
  lessonSessions.subscribe("puzzles-test", () => {});
  expect(lessonSessions.get("puzzles-test")).toBeDefined();
  // The tab went back to the lessons before the release answered: the session is its own.
  await act(async () => leaveLessonTraining("puzzles-test", () => false));
  await vi.waitFor(() => expect(lessonSessions.get("puzzles-test")).toBeDefined());
  await act(async () => leaveLessonTraining("puzzles-test", () => true));
  await vi.waitFor(() => expect(lessonSessions.get("puzzles-test")).toBeUndefined());
});

test("a lesson without a line reveals at once and keeps the board still", async () => {
  await renderLessons([{ entry: { ...lessonEntry, lineSan: [] }, review: null }]);
  expect(document.querySelector("[data-lesson-training-thinking]")?.textContent).toBe(
    "LessonTraining.ThinkPlan",
  );
  expect(mocks.board?.movable?.color).toBeUndefined();
  expect(buttonStartingWith("LessonTraining.Reveal")!.disabled).toBe(false);
  await fireKey("Enter", "Enter");
  expect(lessonSessions.get("puzzles-test")?.phase).toBe("revealed");
  expect(document.querySelector("[data-lesson-training-same]")).toBeNull();
});

test("the number keys rate, and the rating waits while one is saving", async () => {
  let release!: (value: unknown) => void;
  mocks.notebookRecordLessonReview.mockImplementation(
    () => new Promise((resolve) => (release = resolve)),
  );
  await renderLessons([{ entry: lessonEntry, review: null }]);
  await act(async () => mocks.board!.movable!.events!.after!("c7", "c5", { premove: false }));
  await fireKey("Enter", "Enter");
  // A key that types another character still names its grade (AZERTY "1" types "&").
  await fireKey("&", "Digit1");
  expect(mocks.notebookRecordLessonReview).toHaveBeenCalledTimes(1);
  expect(mocks.notebookRecordLessonReview.mock.calls[0][0]).toMatchObject({ reps: 1 });
  expect(buttonStartingWith("Board.Practice.Good")!.disabled).toBe(true);
  await fireKey("3", "Digit3");
  expect(mocks.notebookRecordLessonReview).toHaveBeenCalledTimes(1);
  // While saving, the source switch waits too.
  expect(document.querySelector<HTMLInputElement>('input[value="offline"]')!.disabled).toBe(true);
  await act(async () => release({ ...lessonReviewStored }));
  expect(document.querySelector<HTMLInputElement>('input[value="offline"]')!.disabled).toBe(false);
});

test("lesson training shows its failures, the empty and caught-up states, and a deleted lesson", async () => {
  mocks.notebookLessonTrainingItems.mockRejectedValueOnce(new NotebookCommandError("damaged"));
  mocks.notebookLessonTrainingItems.mockResolvedValue({ items: [], groups: [] });
  await renderSource("lessons");
  await vi.waitFor(() =>
    expect(document.querySelector("[data-lesson-training-load-error]")?.textContent).toContain(
      "Coach.Notebook.Error.Damaged",
    ),
  );
  await clickTraining("Training.Retry");
  await vi.waitFor(() =>
    expect(document.querySelector("[data-lesson-training-empty]")).not.toBeNull(),
  );
  await act(async () => root.unmount());
  lessonSessions.remove("puzzles-test");
  root = createRoot(host);
  mocks.notebookRecordLessonReview.mockRejectedValueOnce(new NotebookCommandError("writeFailed"));
  mocks.notebookRecordLessonReview.mockRejectedValueOnce(new NotebookCommandError("notFound"));
  await renderLessons([
    { entry: lessonEntry, review: null },
    { entry: { ...lessonEntry, id: "lesson-2", createdAt: 2000 }, review: null },
  ]);
  await act(async () => mocks.board!.movable!.events!.after!("c7", "c5", { premove: false }));
  await fireKey("Enter", "Enter");
  await fireKey("3", "Digit3");
  expect(document.querySelector("[data-lesson-training-save-error]")?.textContent).toContain(
    "Coach.Notebook.Error.WriteFailed",
  );
  await fireKey("3", "Digit3");
  expect(document.body.textContent).toContain("LessonTraining.LessonGone");
  expect(lessonSessions.get("puzzles-test")?.queue).toEqual(["lesson-2"]);
});

test("caught up offers training anyway", async () => {
  mocks.notebookLessonTrainingItems.mockResolvedValue({
    items: [{ entry: lessonEntry, review: { ...lessonReviewStored } }],
    groups: [],
  });
  await renderSource("lessons");
  await vi.waitFor(() =>
    expect(document.querySelector("[data-lesson-training-caught-up]")).not.toBeNull(),
  );
  await clickTraining("LessonTraining.TrainAnyway");
  expect(lessonSessions.get("puzzles-test")?.phase).toBe("thinking");
});

test("lesson training reads the notebook again when entered, when it changed and when a lesson is due", async () => {
  const caughtUp = () => document.querySelector("[data-lesson-training-caught-up]");
  const phase = () => lessonSessions.get("puzzles-test")?.phase;
  // Intervals of minutes: they end at their exact time, not with the start of a training day.
  const answer = (due: number | null) =>
    mocks.notebookLessonTrainingItems.mockResolvedValue({
      items: [
        {
          entry: lessonEntry,
          review: due === null ? null : { ...lessonReviewStored, scheduledDays: 0, due },
        },
      ],
      groups: [],
    });
  mocks.notebookLessonTrainingItems.mockResolvedValue({ items: [], groups: [] });
  await renderSource("lessons");
  await vi.waitFor(() => expect(phase()).toBe("empty"));

  // Entered again after the player added a lesson in the Notebook.
  await act(async () => root.unmount());
  root = createRoot(host);
  answer(Date.now() + 3_600_000);
  const atoms = await renderSource("lessons");
  await vi.waitFor(() => expect(caughtUp()).not.toBeNull());

  // The Coach changed the notebook while the tab is shown.
  answer(null);
  await act(async () => atoms.set(coachNotebookRevisionAtom, (n) => n + 1));
  await vi.waitFor(() => expect(phase()).toBe("thinking"));

  // Caught up, the due time passes without any event.
  await act(async () => root.unmount());
  lessonSessions.remove("puzzles-test");
  root = createRoot(host);
  answer(Date.now() + 300);
  await renderSource("lessons");
  await vi.waitFor(() => expect(caughtUp()).not.toBeNull());
  await vi.waitFor(() => expect(phase()).toBe("thinking"));
});

test("a lesson tab shown with one group follows the training day's Start to all groups", async () => {
  mocks.notebookLessonTrainingItems.mockResolvedValue({
    items: [
      { entry: { ...lessonEntry, group: "Openings" }, review: null },
      { entry: { ...lessonEntry, id: "lesson-2", group: "Endgames" }, review: null },
    ],
    groups: ["Endgames", "Openings"],
  });
  const atoms = await renderSource("lessons");
  const showGroup = (lessonGroup: string | null) =>
    act(async () => atoms.set(tabsAtom, (tabs) => tabs.map((tab) => ({ ...tab, lessonGroup }))));
  await showGroup("Openings");
  await act(async () => root.unmount());
  lessonSessions.remove("puzzles-test");
  root = createRoot(host);
  await renderPuzzles({ atoms });
  await vi.waitFor(() => expect(lessonSessions.get("puzzles-test")?.queue).toEqual(["lesson-1"]));
  await showGroup(null);
  await vi.waitFor(() =>
    expect(lessonSessions.get("puzzles-test")?.queue).toEqual(["lesson-1", "lesson-2"]),
  );
});

test("the area under the training column appears with the engine and goes with the next puzzle", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await renderSource("chessriddle");
  const engine = () => document.querySelector("#bottomRight [data-training-engine]");
  expect(areaHidden).toBe(true);
  expect(engine()).toBeNull();
  mocks.chessriddleTrainingSubmit.mockResolvedValue(wrongVerdict);
  await clickTraining("Training.ShowSolution");
  expect(areaHidden).toBe(false);
  expect(engine()).not.toBeNull();
  await clickTraining("Training.Next");
  expect(areaHidden).toBe(true);
  expect(engine()).toBeNull();
  // Offline puzzles keep their history there.
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="offline"]')!.click(),
  );
  expect(areaHidden).toBe(false);
});

test("switching from ChessRiddle to the lessons ends the ChessRiddle run", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.notebookLessonTrainingItems.mockResolvedValue({ items: [], groups: [] });
  await renderSource("chessriddle");
  const leave = vi.spyOn(sessions, "leave");
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="lessons"]')!.click(),
  );
  expect(leave).toHaveBeenCalledWith("puzzles-test");
});

test("a training session opens in a tab of its own and leaves the puzzle as it is", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  const atoms = await renderSource("chessriddle");
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  const before = sessions.get("puzzles-test");
  await act(async () =>
    document.querySelector<HTMLButtonElement>("[data-training-session-open]")!.click(),
  );
  const tabs = atoms.get(tabsAtom);
  expect(tabs.map(({ type, name }) => [type, name])).toEqual([
    ["puzzles", expect.any(String)],
    ["training", "TrainingRun.Title"],
  ]);
  expect(atoms.get(activeTabAtom)).toBe(tabs[1].value);
  expect(sessions.get("puzzles-test")).toBe(before);
});

test.each([
  { room: 99, fits: false },
  { room: 100, fits: true },
])("with $room px for content of 100 px, fits on one line: $fits", async ({ room, fits }) => {
  const isRuler = (element: Element) =>
    element.parentElement?.getAttribute("aria-hidden") === "true" &&
    element.querySelector("[data-text]") !== null;
  const measure = vi
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: Element) {
      return new DOMRect(0, 0, isRuler(this) ? 100 : room, 20);
    });
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await renderSource("chessriddle");
  measure.mockRestore();
  const button = document.querySelector("[data-training-session-open]")!;
  expect(button.getAttribute("aria-label")).toBe("TrainingRun.Title");
  expect(button.textContent).toBe(fits ? "📋TrainingRun.Title" : "📋");
  expect(
    document.querySelector('[aria-label="Puzzle.Source.Label"]')!.getAttribute("data-orientation"),
  ).toBe(fits ? "horizontal" : "vertical");
});

test("ChessRiddle is usable after offline restore fails, and switching keeps both sessions", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.getPuzzle.mockResolvedValue({
    id: 7,
    fen: INITIAL_FEN,
    moves: "e2e4 e7e5",
    rating: 1200,
    rating_deviation: 50,
    popularity: 1,
    nb_plays: 1,
  });
  const restore = vi.spyOn(puzzleSessions, "restorePuzzleSession").mockImplementation(() => {
    throw new Error("offline restore refused");
  });
  const atoms = await renderSource("offline");
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  expect(document.body.textContent).toContain("TreeRecovery.Retry");
  const restoreAttempts = restore.mock.calls.length;
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="chessriddle"]')!.click(),
  );
  expect(document.querySelector("[data-training-panel]")).not.toBeNull();
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledOnce();
  expect(restore).toHaveBeenCalledTimes(restoreAttempts);
  restore.mockRestore();
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  const training = sessions.get("puzzles-test");
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="offline"]')!.click(),
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click(),
  );
  await act(async () => mocks.board!.movable!.events!.after!("e7", "e5", { premove: false }));
  const offline = treeStore.getState().puzzleSession;
  expect(offline?.attempts).toHaveLength(1);
  expect(offline?.attempts[0].puzzle.completion).toBe("correct");
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="chessriddle"]')!.click(),
  );
  expect(atoms.get(tabsAtom)[0].puzzleSource).toBe("chessriddle");
  expect(sessions.get("puzzles-test")).toBe(training);
  expect(treeStore.getState().puzzleSession).toBe(offline);
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="offline"]')!.click(),
  );
  expect(treeStore.getState().puzzleSession).toEqual(offline);
  expect(treeStore.getState().currentNode().san).toBe("e5");
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledOnce();
});

test("an offline puzzle's first result is stored for the Coach once, from the answering side", async () => {
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  mocks.coachPracticeSessionEnd.mockResolvedValue(undefined);
  mocks.getPuzzle.mockResolvedValue({
    id: 7,
    fen: INITIAL_FEN,
    moves: "e2e4 e7e5",
    rating: 1200,
    rating_deviation: 50,
    popularity: 1,
    nb_plays: 1,
  });
  const atoms = await renderSource("offline");
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click(),
  );
  // A wrong answer, then the right one: only the first result is stored.
  await act(async () => mocks.board!.movable!.events!.after!("e7", "e6", { premove: false }));
  await act(async () => mocks.board!.movable!.events!.after!("e7", "e5", { premove: false }));
  await vi.waitFor(() => expect(mocks.coachPracticeSessionAppend).toHaveBeenCalledTimes(1));
  expect(mocks.coachPracticeSessionAppend).toHaveBeenCalledWith(
    expect.objectContaining({ surface: "offlinePuzzles", subject: "Offline puzzles: Tactics.db3" }),
    [
      expect.objectContaining({
        exercise: "puzzle 7, rating 1200",
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        result: "wrong",
        expected: "e5",
        moves: ["e6"],
        hint: false,
        solutionShown: false,
      }),
    ],
  );
  // Leaving the offline puzzles ends their session; a later puzzle starts another one.
  const sessionId = mocks.coachPracticeSessionAppend.mock.calls[0][0].id;
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await act(async () => sessions.available("puzzles-test"));
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="chessriddle"]')!.click(),
  );
  await vi.waitFor(() => expect(mocks.coachPracticeSessionEnd).toHaveBeenCalledWith(sessionId));
});

test("an offline puzzle stores the moves on the board, a hint or the solution, and its session ends with the tab", async () => {
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  mocks.coachPracticeSessionEnd.mockResolvedValue(undefined);
  mocks.getPuzzle.mockResolvedValue({
    id: 8,
    fen: INITIAL_FEN,
    moves: "e2e4 e7e5 g1f3 b8c6",
    rating: 1300,
    rating_deviation: 50,
    popularity: 1,
    nb_plays: 1,
  });
  const atoms = await renderSource("offline");
  await act(async () => {
    atoms.set(jumpToNextPuzzleAtom, false);
    atoms.set(replyPaceAtom, "instant");
  });
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click(),
  );
  await act(async () => mocks.board!.movable!.events!.after!("e7", "e5", { premove: false }));
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  // Stepped back to look again, then a hint: the moves on the board count, not the cursor's.
  await act(async () => treeStore.getState().goToMove([0]));
  await clickTraining("Puzzle.GetAHint");
  await vi.waitFor(() => expect(mocks.coachPracticeSessionAppend).toHaveBeenCalledTimes(1));
  expect(mocks.coachPracticeSessionAppend.mock.calls[0][1]).toEqual([
    expect.objectContaining({
      exercise: "puzzle 8, rating 1300",
      result: "wrong",
      expected: "Nc6",
      moves: ["e5"],
      hint: true,
      solutionShown: false,
    }),
  ]);
  // The next puzzle's solution, shown before any move.
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click(),
  );
  await act(async () => solutionButton().click());
  await vi.waitFor(() => expect(mocks.coachPracticeSessionAppend).toHaveBeenCalledTimes(2));
  expect(mocks.coachPracticeSessionAppend.mock.calls[1][1]).toEqual([
    expect.objectContaining({ moves: [], hint: false, solutionShown: true }),
  ]);
  // One session for both, ended when the session is cleared.
  const sessionId = mocks.coachPracticeSessionAppend.mock.calls[0][0].id;
  expect(mocks.coachPracticeSessionAppend.mock.calls[1][0].id).toBe(sessionId);
  await clickTraining("Puzzle.ClearSession");
  await vi.waitFor(() => expect(mocks.coachPracticeSessionEnd).toHaveBeenCalledWith(sessionId));
  // The next puzzle starts another session, which the tab's close ends.
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click(),
  );
  await act(async () => solutionButton().click());
  await vi.waitFor(() => expect(mocks.coachPracticeSessionAppend).toHaveBeenCalledTimes(3));
  const next = mocks.coachPracticeSessionAppend.mock.calls[2][0].id;
  expect(next).not.toBe(sessionId);
  disposeTabAtoms("puzzles-test");
  await vi.waitFor(() => expect(mocks.coachPracticeSessionEnd).toHaveBeenCalledWith(next));
});

test("an offline puzzle whose result Studio could not save is not stored for the Coach", async () => {
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  mocks.getPuzzle.mockResolvedValue({
    id: 9,
    fen: INITIAL_FEN,
    moves: "e2e4 e7e5",
    rating: 1300,
    rating_deviation: 50,
    popularity: 1,
    nb_plays: 1,
  });
  const atoms = await renderSource("offline");
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click(),
  );
  const refused = refusePuzzleTreeWrites();
  try {
    await act(async () => mocks.board!.movable!.events!.after!("e7", "e6", { premove: false }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(treeStore.getState().puzzleSession?.attempts[0].puzzle.completion).toBe("incomplete");
    expect(mocks.coachPracticeSessionAppend).not.toHaveBeenCalled();
  } finally {
    refused.mockRestore();
  }
  // Saved on retry: stored then.
  await clickTraining("Board.Practice.Retry");
  expect(treeStore.getState().puzzleSession?.attempts[0].puzzle.completion).toBe("incorrect");
  await vi.waitFor(() => expect(mocks.coachPracticeSessionAppend).toHaveBeenCalledTimes(1));
  expect(mocks.coachPracticeSessionAppend.mock.calls[0][1]).toEqual([
    expect.objectContaining({ result: "wrong", moves: ["e6"] }),
  ]);
});

/** Answers a wrong first move while a listener fails once the result is in the store; `clears`
 * makes that listener clear the puzzle session first. Answers whether it threw. */
async function wrongMoveWhileAListenerFails(clears: boolean): Promise<boolean> {
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  mocks.getPuzzle.mockResolvedValue({
    id: 10,
    fen: INITIAL_FEN,
    moves: "e2e4 e7e5",
    rating: 1300,
    rating_deviation: 50,
    popularity: 1,
    nb_plays: 1,
  });
  const atoms = await renderSource("offline");
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await act(async () =>
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click(),
  );
  let thrown = false;
  const unsubscribe = treeStore.subscribe((state) => {
    if (thrown || state.puzzleSession?.attempts[0]?.puzzle.completion === "incomplete") return;
    thrown = true;
    if (clears) treeStore.setState({ puzzleSession: puzzleSessions.emptyPuzzleSession() });
    throw new Error("listener failed");
  });
  try {
    await act(async () => mocks.board!.movable!.events!.after!("e7", "e6", { premove: false }));
  } finally {
    unsubscribe();
  }
  return thrown;
}

test("an offline puzzle saved before a listener failed is still stored for the Coach", async () => {
  expect(await wrongMoveWhileAListenerFails(false)).toBe(true);
  expect(treeStore.getState().puzzleSession?.attempts[0].puzzle.completion).toBe("incorrect");
  await vi.waitFor(() => expect(mocks.coachPracticeSessionAppend).toHaveBeenCalledTimes(1));
  expect(mocks.coachPracticeSessionAppend.mock.calls[0][1]).toEqual([
    expect.objectContaining({ result: "wrong", moves: ["e6"] }),
  ]);
});

test("an offline puzzle whose session a failing listener cleared is not stored for the Coach", async () => {
  expect(await wrongMoveWhileAListenerFails(true)).toBe(true);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(mocks.coachPracticeSessionAppend).not.toHaveBeenCalled();
});

/** Opens the test tab's offline practice session as a stored result does; answers its id. */
async function openOfflineSession(): Promise<string> {
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  mocks.coachPracticeSessionEnd.mockResolvedValue(undefined);
  const before = mocks.coachPracticeSessionAppend.mock.calls.length;
  offlinePuzzleSessions.append("puzzles-test", "Offline puzzles: Tactics.db3", {
    exercise: "puzzle 1, rating 1500",
    fen: INITIAL_FEN,
    result: "right",
    expected: null,
    moves: [],
    retries: 0,
    hint: false,
    solutionShown: false,
    responseMs: 0,
    at: 1,
  });
  await vi.waitFor(() =>
    expect(mocks.coachPracticeSessionAppend.mock.calls.length).toBeGreaterThan(before),
  );
  return mocks.coachPracticeSessionAppend.mock.calls.at(-1)![0].id;
}

test("the rendered source control disables during submission and enables after settlement", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await renderSource("chessriddle");
  const pending = deferred<TrainingVerdict>();
  mocks.chessriddleTrainingSubmit.mockReturnValue(pending.promise);
  await clickTraining("Training.ShowSolution");
  const inputs = () => [
    ...document.querySelectorAll<HTMLInputElement>('[aria-label="Puzzle.Source.Label"] input'),
  ];
  expect(inputs()).toHaveLength(3);
  expect(inputs().every((node) => node.disabled)).toBe(true);
  await act(async () => pending.resolve(wrongVerdict));
  expect(inputs().every((node) => !node.disabled)).toBe(true);
});

test("Feedback from the Coach sends the run's attempts so far; leaving for offline puzzles ends the run", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  const atoms = await renderSource("chessriddle");
  const action = () => document.querySelector<HTMLButtonElement>("[data-training-coach-feedback]");
  // Without the personal Coach there is no action at all.
  expect(action()).toBeNull();
  await act(async () => atoms.set(coachOn.atom as PrimitiveAtom<boolean>, true));
  // Nothing kept yet: the action stands but waits for the first attempt.
  expect(action()?.disabled).toBe(true);
  mocks.chessriddleTrainingSubmit.mockResolvedValue(wrongVerdict);
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  await clickTraining("Training.ShowSolution");
  const session = sessions.get("puzzles-test")?.coachSession;
  expect(session?.attempts).toBe(1);
  // The note about the stored attempt stands beside it, and needs the Coach as well.
  const note = () => document.querySelector("[data-training-note]");
  await vi.waitFor(() => expect(note()).not.toBeNull());
  await act(async () => atoms.set(coachOn.atom as PrimitiveAtom<boolean>, false));
  expect(note()).toBeNull();
  await act(async () => atoms.set(coachOn.atom as PrimitiveAtom<boolean>, true));
  expect(action()?.disabled).toBe(false);
  await act(async () => action()!.click());
  expect(atoms.get(personalStartRequestAtom)).toMatchObject({
    kind: "practiceFeedback",
    practiceSession: session!.id,
    question: "PersonalCoach.PracticeFeedback.FirstMessage",
  });
  // The run stays open after the click.
  expect(sessions.get("puzzles-test")?.coachSession).toEqual(session);
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="offline"]')!.click(),
  );
  expect(sessions.get("puzzles-test")?.coachSession).toBeNull();
});

test("Next asks for the note after a wrong puzzle when the player wants that", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSubmit.mockResolvedValue(wrongVerdict);
  let stored = 0;
  mocks.coachPracticeSessionAppend.mockImplementation(async () => ({
    stored: ++stored,
    cut: false,
    lastNumber: stored,
  }));
  mocks.coachPracticeAttemptNoteRead.mockResolvedValue(null);
  mocks.coachPracticeAttemptNote.mockResolvedValue(null);
  mocks.notebookListMistakeCategories.mockResolvedValue([]);
  const atoms = await renderSource("chessriddle");
  await act(async () => atoms.set(coachOn.atom as PrimitiveAtom<boolean>, true));
  const dialog = () => document.querySelector("[data-training-note-dialog]");
  const asked = () => mocks.chessriddleTrainingNext.mock.calls.length;
  /** Fails the shown puzzle and presses Next. */
  const failAndGoOn = async () => {
    await act(async () => sessions.playEntrance("puzzles-test"));
    await clickTraining("Training.ShowSolution");
    await vi.waitFor(() => expect(document.querySelector("[data-training-note]")).not.toBeNull());
    // Not with the verdict: the solution stays in sight.
    expect(dialog()).toBeNull();
    const before = asked();
    await clickTraining("Training.Next");
    return before;
  };

  // Off by default.
  expect(await failAndGoOn()).toBe(asked() - 1);
  expect(dialog()).toBeNull();

  await act(async () => atoms.set(askPuzzleNoteAtom, true));
  const before = await failAndGoOn();
  expect(dialog()).not.toBeNull();
  expect(asked()).toBe(before);
  // Closing it stays at the puzzle, and the next Next asks again.
  await clickTraining("Common.Close");
  expect(dialog()).toBeNull();
  expect(asked()).toBe(before);
  await clickTraining("Training.Next");
  await clickTraining("TrainingRun.Skip");
  expect(dialog()).toBeNull();
  expect(asked()).toBe(before + 1);
  expect(mocks.coachPracticeAttemptNote).not.toHaveBeenCalled();

  // Saving goes on as well; the next puzzle opens no dialog of its own.
  const saved = await failAndGoOn();
  const words = document.querySelector<HTMLTextAreaElement>('textarea[maxlength="500"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      words,
      "Too fast",
    );
    words.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await clickTraining("Common.Save");
  expect(mocks.coachPracticeAttemptNote).toHaveBeenCalledOnce();
  expect(dialog()).toBeNull();
  expect(asked()).toBe(saved + 1);

  // Without the Coach there is no note, so nothing asks for one.
  await failAndGoOn();
  expect(dialog()).not.toBeNull();
  await act(async () => atoms.set(coachOn.atom as PrimitiveAtom<boolean>, false));
  expect(dialog()).toBeNull();
  const without = asked();
  await clickTraining("Training.Next");
  expect(asked()).toBe(without + 1);
});

test("Next waits for the attempt to be stored, and a later attempt opens no note by itself", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSubmit.mockResolvedValue(wrongVerdict);
  mocks.coachPracticeAttemptNoteRead.mockResolvedValue(null);
  mocks.notebookListMistakeCategories.mockResolvedValue([]);
  const atoms = await renderSource("chessriddle");
  await act(async () => atoms.set(coachOn.atom as PrimitiveAtom<boolean>, true));
  const dialog = () => document.querySelector("[data-training-note-dialog]");
  const nextButton = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === "Training.Next",
    )!;
  const fail = async () => {
    const storing = deferred<{ stored: number; cut: boolean; lastNumber: number }>();
    mocks.coachPracticeSessionAppend.mockReturnValueOnce(storing.promise);
    await act(async () => sessions.playEntrance("puzzles-test"));
    await clickTraining("Training.ShowSolution");
    return storing;
  };
  const first = await fail();
  // Without the setting nothing waits.
  expect(nextButton().disabled).toBe(false);
  await act(async () => atoms.set(askPuzzleNoteAtom, true));
  expect(nextButton().disabled).toBe(true);
  const before = mocks.chessriddleTrainingNext.mock.calls.length;
  await press("Enter");
  expect(mocks.chessriddleTrainingNext.mock.calls.length).toBe(before);
  await act(async () => first.resolve({ stored: 1, cut: false, lastNumber: 1 }));
  expect(nextButton().disabled).toBe(false);
  await press("Enter");
  expect(dialog()).not.toBeNull();

  // The tab moves on while the note is asked for: the next wrong puzzle waits for its own Next,
  // in another session, whose numbers start again, and in the same one.
  const firstSession = sessions.get("puzzles-test")!.coachAttempt!.session;
  await act(async () => sessions.next("puzzles-test", "tactics", "positional"));
  expect(dialog()).toBeNull();
  const second = await fail();
  await act(async () => second.resolve({ stored: 1, cut: false, lastNumber: 1 }));
  expect(sessions.get("puzzles-test")!.coachAttempt!.session).not.toBe(firstSession);
  expect(dialog()).toBeNull();
  await press("Enter");
  expect(dialog()).not.toBeNull();
  await act(async () => sessions.next("puzzles-test"));
  const sameSession = await fail();
  await act(async () => sameSession.resolve({ stored: 2, cut: false, lastNumber: 2 }));
  expect(document.querySelector("[data-training-note]")).not.toBeNull();
  expect(dialog()).toBeNull();

  // A solved puzzle asks for nothing, so nothing waits either.
  await act(async () => sessions.next("puzzles-test"));
  mocks.chessriddleTrainingSubmit.mockResolvedValueOnce({ ...wrongVerdict, isCorrect: true });
  const solved = await fail();
  expect(sessions.get("puzzles-test")!.coachAttemptPending).toBe(true);
  expect(nextButton().disabled).toBe(false);
  await act(async () => solved.resolve({ stored: 3, cut: false, lastNumber: 3 }));

  // An attempt that could not be stored takes no note, so Next goes on.
  await act(async () => sessions.next("puzzles-test"));
  const third = await fail();
  expect(nextButton().disabled).toBe(true);
  await act(async () => third.reject(new Error("disk full")));
  const last = mocks.chessriddleTrainingNext.mock.calls.length;
  await clickTraining("Training.Next");
  expect(dialog()).toBeNull();
  expect(mocks.chessriddleTrainingNext.mock.calls.length).toBe(last + 1);
});

test("in a training session the asked note leads to the next exercise", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSubmit.mockResolvedValue(wrongVerdict);
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  mocks.coachPracticeAttemptNoteRead.mockResolvedValue(null);
  mocks.notebookListMistakeCategories.mockResolvedValue([]);
  const atoms = createStore();
  atoms.set(coachOn.atom as PrimitiveAtom<boolean>, true);
  atoms.set(askPuzzleNoteAtom, true);
  const onNext = vi.fn();
  const step = { nextDisabled: false, skipped: false, onNext, onSkip: () => {} };
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={atoms}>
          <ChessRiddleTraining id="run-tab" lead={null} run={step} />
        </Provider>
      </MantineProvider>,
    ),
  );
  await act(async () => sessions.next("run-tab"));
  await act(async () => sessions.playEntrance("run-tab"));
  await clickTraining("Training.ShowSolution");
  await vi.waitFor(() => expect(sessions.get("run-tab")?.coachAttempt).not.toBeNull());
  const asked = mocks.chessriddleTrainingNext.mock.calls.length;
  await clickTraining("TrainingRun.Next");
  expect(onNext).not.toHaveBeenCalled();
  await clickTraining("TrainingRun.Skip");
  expect(onNext).toHaveBeenCalledOnce();
  // The session decides what comes next; no puzzle of its own is asked for.
  expect(mocks.chessriddleTrainingNext.mock.calls.length).toBe(asked);
  sessions.remove("run-tab");
});

test("Next never asks for a note after a solved puzzle or one that has its note", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.coachPracticeSessionAppend.mockResolvedValue({ stored: 1, cut: false, lastNumber: 1 });
  const atoms = await renderSource("chessriddle");
  await act(async () => {
    atoms.set(coachOn.atom as PrimitiveAtom<boolean>, true);
    atoms.set(askPuzzleNoteAtom, true);
  });
  for (const solved of [true, false]) {
    await act(async () => sessions.playEntrance("puzzles-test"));
    mocks.chessriddleTrainingSubmit.mockResolvedValue({ ...wrongVerdict, isCorrect: solved });
    await clickTraining("Training.ShowSolution");
    await vi.waitFor(() => expect(sessions.get("puzzles-test")?.coachAttempt?.solved).toBe(solved));
    if (!solved)
      await act(async () =>
        sessions.noted("puzzles-test", sessions.get("puzzles-test")!.coachAttempt!, {
          category: null,
          text: "Too fast",
        }),
      );
    const before = mocks.chessriddleTrainingNext.mock.calls.length;
    await clickTraining("Training.Next");
    expect(document.querySelector("[data-training-note-dialog]")).toBeNull();
    expect(mocks.chessriddleTrainingNext.mock.calls.length).toBe(before + 1);
  }
});

test("failed availability renders its typed error, Retry and a working offline escape", async () => {
  mocks.chessriddleTrainingAvailable.mockRejectedValue("server");
  const atoms = await renderSource("chessriddle");
  expect(document.body.textContent).toContain("Training.Error.Server");
  expect(document.body.textContent).toContain("Training.Retry");
  expect(document.querySelector('input[value="chessriddle"]')).toBeNull();
  await clickTraining("Puzzle.Source.UseOffline");
  expect(atoms.get(tabsAtom)[0].puzzleSource).toBe("offline");
  expect(document.querySelector("[data-training-panel]")).toBeNull();
  expect(mocks.chessriddleTrainingAvailable).toHaveBeenCalledOnce();
});

test("an offline tab retries failed availability when its view mounts again", async () => {
  mocks.chessriddleTrainingAvailable.mockRejectedValueOnce("server");
  const atoms = await renderSource("offline");
  expect(document.querySelector('input[value="chessriddle"]')).toBeNull();
  expect(document.body.textContent).not.toContain("Training.Error.Server");
  await act(async () => root.render(null));
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await renderPuzzles({ atoms });
  expect(document.querySelector('input[value="chessriddle"]')).not.toBeNull();
  expect(mocks.chessriddleTrainingAvailable).toHaveBeenCalledTimes(2);
  expect(mocks.chessriddleTrainingNext).not.toHaveBeenCalled();
});

test.each(["notConnected", "authentication", "invalidGrant"])(
  "%s prompt loads after user connect and Try again",
  async (error) => {
    mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
    mocks.chessriddleTrainingNext.mockRejectedValueOnce(error);
    await renderSource("chessriddle");
    expect(document.body.textContent).toContain("Training.ConnectPrompt");
    const panel = document.querySelector("[data-training-panel]")!;
    expect(panel.querySelector("h3")).toBeNull();
    expect(panel.textContent).not.toContain("Training.Tactics");
    expect(panel.textContent).not.toContain("Training.Mistakes");
    const secondary = panel.querySelector("[data-training-secondary-actions]")!;
    expect(
      [...secondary.querySelectorAll("button")].map((button) => button.dataset.variant),
    ).toEqual(["default", "subtle"]);
    expect(panel.querySelectorAll('button[data-variant="filled"]')).toHaveLength(1);
    await clickTraining("Home.ChessRiddle.Connect");
    expect(mocks.chessriddleTrainingNext).toHaveBeenCalledTimes(2);
    expect(mocks.chessriddleMistakeCount).toHaveBeenCalledTimes(2);
    expect(panel.textContent).toContain("Training.VariationTree");
    expect(panel.textContent).toContain("Training.Tactics");
    mocks.chessriddleTrainingNext.mockRejectedValueOnce(error);
    await clickModeMenu("Training.Tactics");
    await clickTraining("Training.TryAgain");
    expect(sessions.get("puzzles-test")?.phase).toBe("solving");
  },
);

test("an uncertain connection keeps its warning until Try again loads a puzzle", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingNext.mockRejectedValueOnce("notConnected");
  mocks.connectChessriddle.mockResolvedValue({ ...connectedAccount, durability_uncertain: true });
  await renderSource("chessriddle");
  const panel = document.querySelector("[data-training-panel]")!;
  await clickTraining("Home.ChessRiddle.Connect");
  expect(panel.textContent).toContain("Home.ChessRiddle.ConnectionDurabilityUncertain");
  expect(panel.textContent).toContain("Training.TryAgain");
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledOnce();
  expect(mocks.chessriddleMistakeCount).toHaveBeenCalledOnce();
  await clickTraining("Training.TryAgain");
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledTimes(2);
  expect(sessions.get("puzzles-test")?.phase).toBe("solving");
  expect(sessions.get("puzzles-test")?.puzzle).toEqual(trainingPuzzle);
});

test("account errors after submission hide the retained puzzle details in the prompt", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSubmit.mockRejectedValue("authentication");
  await renderSource("chessriddle");
  await clickTraining("Training.ShowSolution");
  const panel = document.querySelector("[data-training-panel]")!;
  expect(sessions.get("puzzles-test")?.puzzle).toEqual(trainingPuzzle);
  expect(panel.textContent).toContain("Training.ConnectPrompt");
  expect(panel.textContent).not.toContain("Training.EnterBothSides");
  expect(panel.textContent).not.toContain("Training.MoveCount");
  expect(panel.textContent).not.toContain("Training.PuzzleRating");
  expect(panel.querySelector("h3")).toBeNull();
});

test("Try again after a new sign-in sends the refused solution, and shows its verdict", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleAccount.mockResolvedValue(connectedAccount);
  mocks.chessriddleTrainingSubmit.mockRejectedValueOnce("authentication");
  await renderSource("chessriddle");
  await clickTraining("Training.ShowSolution");
  expect(document.body.textContent).toContain("Training.ConnectPrompt");
  mocks.chessriddleTrainingSubmit.mockResolvedValueOnce(wrongVerdict);
  const counts = mocks.chessriddleMistakeCount.mock.calls.length;
  await clickTraining("Training.TryAgain");
  const [refused, sent] = mocks.chessriddleTrainingSubmit.mock.calls.map(([request]) => request);
  expect(sent).toBe(refused);
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledOnce();
  expect(sessions.get("puzzles-test")?.phase).toBe("verdict");
  expect(mocks.chessriddleMistakeCount.mock.calls.length).toBeGreaterThan(counts);
});

test("the daily limit offers Retry beside Upgrade", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingNext.mockRejectedValueOnce("dailyLimit");
  await renderSource("chessriddle");
  expect(document.body.textContent).toContain("Training.Upgrade");
  await clickTraining("Training.Retry");
  expect(sessions.get("puzzles-test")?.phase).toBe("solving");
});

test("the card initial connected read never loops on training authentication errors", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingNext.mockRejectedValue("authentication");
  mocks.chessriddleAccount.mockResolvedValue(connectedAccount);
  await renderSource("chessriddle");
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledOnce();
  // One profile read seeds the shared summary, the other belongs to the connect card.
  expect(mocks.chessriddleAccount).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("Training.ConnectPrompt");
  await clickTraining("Home.ChessRiddle.Refresh");
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("Training.ConnectPrompt");
});
const otherWorkspace: PuzzleRootDescriptor = {
  root: { id: { id: "other-puzzle-root" }, kind: "puzzleRoot" },
  displayName: "Other puzzles",
};

test("two mounted training tabs share settings and finished-attempt summaries", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  mocks.chessriddleTrainingMotifs.mockResolvedValue(["fork"]);
  mocks.chessriddleSaveTrainingSettings.mockImplementation(async ({ settings }) => settings);
  mocks.chessriddleAccount.mockResolvedValue({
    ...connectedAccount,
    account: { ...connectedAccount.account, tactic_rating: 1500 },
  });
  mocks.chessriddleTrainingSubmit.mockResolvedValue({
    isCorrect: true,
    tooShort: false,
    rated: true,
    ratingChange: 8,
    playerRating: 1508,
    feedback: { code: "correct" },
    correctVariation: ["e7e5", "g1f3", "b8c6"],
  });
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={createStore()}>
          <ChessRiddleTraining id="training-one" lead={null} onOffline={() => {}} />
          <ChessRiddleTraining id="training-two" lead={null} onOffline={() => {}} />
        </Provider>
      </MantineProvider>,
    ),
  );
  expect(document.querySelectorAll("[data-training-panel]")).toHaveLength(2);
  expect(mocks.chessriddleTrainingSettings).toHaveBeenCalledOnce();
  expect(mocks.chessriddleAccount).toHaveBeenCalledOnce();
  await act(async () => trainingSettings.change({ difficulty: 250, motif: "fork" }));
  for (const panel of document.querySelectorAll("[data-training-panel]")) {
    expect(panel.textContent).toContain("Training.Difficulty.Harder");
    expect(panel.textContent).toContain("Training.Motif.fork");
  }
  await act(async () => sessions.submit("training-one", true));
  const chips = document.querySelectorAll("[data-training-rating]");
  expect(chips).toHaveLength(2);
  for (const chip of chips) {
    expect(chip.textContent).toBe("Training.You 1508 (+8)");
    expect(chip.getAttribute("aria-label")).toBe("Training.Session.Rating 1508 (+8)");
  }
});

test("before any finished attempt the session summary shows only the rating, using a dash if unknown", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await renderSource("chessriddle");
  expect(document.querySelector("[data-training-rating]")?.textContent).toBe("Training.You —");
  expect(document.querySelector("[data-training-rating]")?.getAttribute("aria-label")).toBe(
    "Training.Session.Rating —",
  );
});

test("settings refused by the backend hides the control silently", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await renderSource("chessriddle");
  expect(document.querySelector('[aria-label="Training.Settings.Title"]')).toBeNull();
  expect(document.querySelector('[data-training-panel] [role="alert"]')).toBeNull();
});

test.each([false, true])(
  "profile read failure is visible in the training panel and Retry recovers, unreadable=%s",
  async (unreadable) => {
    mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
    if (unreadable)
      mocks.chessriddleAccount.mockResolvedValueOnce({
        status: "statusUnreadable",
        error: "storage",
      });
    else mocks.chessriddleAccount.mockRejectedValueOnce("network");
    await renderSource("chessriddle");
    const panel = document.querySelector("[data-training-panel]")!;
    expect(panel.querySelector("[role=alert]")?.textContent).toBe(
      unreadable ? "Training.Error.Server" : "Training.Error.Network",
    );
    expect(panel.querySelector("[data-training-rating]")?.textContent).toBe("Training.You —");
    mocks.chessriddleAccount.mockResolvedValue({
      ...connectedAccount,
      account: { ...connectedAccount.account, tactic_rating: 1550 },
    });
    await clickTraining("Training.Retry");
    expect(mocks.chessriddleAccount).toHaveBeenCalledTimes(2);
    expect(panel.querySelector("[role=alert]")).toBeNull();
    expect(panel.querySelector("[data-training-rating]")?.textContent).toBe("Training.You 1550");
  },
);

test("the website button invokes the fixed-destination command", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await renderSource("chessriddle");
  await clickModeMenu("Training.Website");
  expect(mocks.chessriddleOpenPage).toHaveBeenCalledExactlyOnceWith({ page: "home" });
  expect(document.querySelector('[data-training-panel] [role="alert"]')).toBeNull();
});

test("a refused website command renders its typed error and can be retried", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleOpenPage.mockRejectedValueOnce("browser");
  await renderSource("chessriddle");
  await clickModeMenu("Training.Website");
  expect(mocks.chessriddleOpenPage).toHaveBeenCalledExactlyOnceWith({ page: "home" });
  expect(document.querySelector('[data-training-panel] [role="alert"]')?.textContent).toBe(
    "Training.Error.Browser",
  );
  await clickModeMenu("Training.Website");
  expect(mocks.chessriddleOpenPage).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[data-training-panel] [role="alert"]')).toBeNull();
});

test("a failed settings read shows one typed error, and its Retry loads the puzzle", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockRejectedValueOnce("network");
  await renderSource("chessriddle");
  expect(document.querySelector('[aria-label="Training.Settings.Title"]')).toBeNull();
  const alerts = [...document.querySelectorAll('[data-training-panel] [role="alert"]')];
  expect(alerts.map((alert) => alert.textContent)).toEqual(["Training.Error.Network"]);
  expect(mocks.chessriddleTrainingNext).not.toHaveBeenCalled();
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  await clickTraining("Training.Retry");
  expect(sessions.get("puzzles-test")?.phase).toBe("solving");
  expect(document.querySelector('[aria-label="Training.Settings.Title"]')).not.toBeNull();
});

test("noMatch explains the filters and opens the settings dialog", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  mocks.chessriddleTrainingNext.mockRejectedValueOnce("noMatch");
  await renderSource("chessriddle");
  expect(document.body.textContent).toContain("Training.Error.NoMatch");
  await clickTraining("Training.Settings.Title");
  await vi.waitFor(() =>
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Training.Settings.Difficulty",
    ),
  );
});

const positionalTrainingPuzzle: TrainingPuzzle = {
  ...trainingPuzzle,
  id: 124,
  puzzleRating: 1610,
  solutionPlyCount: 1,
  kind: "positional",
};
const maskedTrainingPuzzle: TrainingPuzzle = {
  ...positionalTrainingPuzzle,
  puzzleRating: null,
  solutionPlyCount: 0,
  kind: null,
};

test("the mode menu offers Positional and Mixed and loads each item's own source and mode", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    motif: "fork",
    positionalPercentage: 70,
  });
  mocks.chessriddleTrainingMotifs.mockResolvedValue(["fork"]);
  await renderSource("chessriddle");
  const last = () => mocks.chessriddleTrainingNext.mock.calls.at(-1)?.[0];
  expect(last()).toMatchObject({ source: "tactics", mode: "tactic" });
  mocks.chessriddleTrainingNext.mockResolvedValueOnce(positionalTrainingPuzzle);
  await clickModeMenu("Training.Positional");
  expect(mocks.chessriddleTrainingNext).toHaveBeenLastCalledWith(
    nextRequest("tactics", "positional", [], 0, null, null),
  );
  expect(document.querySelector("[data-training-mode]")?.textContent).toContain(
    "Training.Positional",
  );
  mocks.chessriddleTrainingNext.mockResolvedValueOnce(maskedTrainingPuzzle);
  await clickModeMenu("Training.Mixed");
  expect(mocks.chessriddleTrainingNext).toHaveBeenLastCalledWith(
    nextRequest("tactics", "mixed", [], 0, null, 70),
  );
  await clickModeMenu("Training.Mistakes");
  expect(last()).toMatchObject({ source: "mistakes", mode: "tactic" });
  await clickModeMenu("Training.Tactics");
  expect(mocks.chessriddleTrainingNext).toHaveBeenLastCalledWith(
    nextRequest("tactics", "tactic", [], 0, "fork", null),
  );
});

test("the rating chip shows the positional rating for a positional puzzle", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleAccount.mockResolvedValue({
    ...connectedAccount,
    account: { ...connectedAccount.account, tactic_rating: 1500, positional_rating: 1320 },
  });
  await renderSource("chessriddle");
  const chip = () => document.querySelector("[data-training-rating]")?.textContent;
  await vi.waitFor(() => expect(chip()).toBe("Training.You 1500"));
  mocks.chessriddleTrainingNext.mockResolvedValueOnce(positionalTrainingPuzzle);
  await act(async () => sessions.next("puzzles-test", "tactics", "positional"));
  expect(chip()).toBe("Training.You 1320");
});

test("a mixed puzzle asks for its type first and hides hint, solution and move counter", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    showMoveCounter: true,
  });
  mocks.chessriddleTrainingNext.mockResolvedValue(maskedTrainingPuzzle);
  await renderSource("chessriddle");
  await act(async () => sessions.next("puzzles-test", "tactics", "mixed"));
  await act(async () => sessions.playEntrance("puzzles-test"));
  const card = () => document.querySelector("[data-training-tree]")!;
  expect(card().querySelector("[data-training-classify]")?.textContent).toContain(
    "Training.Classify.Question",
  );
  expect(document.querySelector('[aria-label="Training.Hint"]')).toBeNull();
  expect(document.querySelector('[aria-label="Training.ShowSolution"]')).toBeNull();
  expect(document.querySelector("[data-training-move-count]")).toBeNull();
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  expect(document.body.textContent).toContain("Training.ClassifyFirst");
  const classified = deferred<unknown>();
  mocks.chessriddleTrainingClassify.mockReturnValueOnce(classified.promise);
  // The answers stand under the question. The dock keeps its Submit button, which has to wait.
  const dockButtons = [
    ...document.querySelectorAll<HTMLButtonElement>("[data-training-actions] button"),
  ];
  expect(dockButtons.map(({ textContent, disabled }) => ({ textContent, disabled }))).toEqual([
    { textContent: "Training.SubmitSolution", disabled: true },
  ]);
  const choice = (type: string) =>
    document.querySelector<HTMLButtonElement>(
      `[data-training-classify] [data-training-classify-choice="${type}"]`,
    )!;
  await act(async () => choice("tactic").click());
  expect(mocks.chessriddleTrainingClassify).toHaveBeenCalledExactlyOnceWith({
    puzzleId: 124,
    decisionFen: maskedTrainingPuzzle.decisionFen,
    guess: "tactic",
  });
  expect(choice("positional").disabled).toBe(true);
  await act(async () => {
    classified.resolve({
      classifiedAs: "tactic",
      resolvedType: "positional",
      correct: false,
      puzzle: positionalTrainingPuzzle,
    });
    await classified.promise;
  });
  const result = card().querySelector("[data-training-classification]");
  expect(result?.getAttribute("data-training-classification")).toBe("wrong");
  expect(result?.textContent).toContain("Training.Classify.WrongPositional");
  expect(result?.textContent).toContain("Training.Classify.SolveAnyway");
  expect(document.querySelector('[aria-label="Training.Hint"]')).not.toBeNull();
  expect(document.querySelector('[aria-label="Training.ShowSolution"]')).not.toBeNull();
  expect(document.querySelector("[data-training-classify-choice]")).toBeNull();
  expect(document.querySelector("[data-training-actions]")?.textContent).toContain(
    "Training.SubmitSolution",
  );
  expect(document.querySelector("[data-training-move-count]")?.textContent).toBe("0 / 1");
});

test.each([
  ["tactic", "Training.Classify.Tactical", "Training.Classify.FindSequence"],
  ["positional", "Training.Classify.Positional", "Training.Classify.FindMove"],
] as const)("a correct %s guess names the type and what to find", async (type, label, hint) => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingNext.mockResolvedValue(maskedTrainingPuzzle);
  mocks.chessriddleTrainingClassify.mockResolvedValueOnce({
    classifiedAs: type,
    resolvedType: type,
    correct: true,
    puzzle: { ...positionalTrainingPuzzle, kind: type },
  });
  await renderSource("chessriddle");
  await act(async () => sessions.next("puzzles-test", "tactics", "mixed"));
  await act(async () => sessions.classify("puzzles-test", type));
  const result = document.querySelector('[data-training-classification="correct"]');
  expect(result?.textContent).toContain(label);
  expect(result?.textContent).toContain(hint);
});

test("a second move in a positional puzzle shows the one-move notice", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingNext.mockResolvedValue(positionalTrainingPuzzle);
  await renderSource("chessriddle");
  await act(async () => sessions.next("puzzles-test", "tactics", "positional"));
  await act(async () => sessions.playEntrance("puzzles-test"));
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  await act(async () => sessions.append("puzzles-test", "g1f3"));
  expect(document.body.textContent).toContain("Training.OneDecisionMove");
});

test("the settings show the positional share only for Mixed and the motif only for Tactics", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  mocks.chessriddleSaveTrainingSettings.mockImplementation(async ({ settings }) => settings);
  await renderSource("chessriddle");
  await clickTraining("Training.Settings.Title");
  const dialog = () => document.querySelector('[role="dialog"]')!;
  await vi.waitFor(() => expect(dialog()).not.toBeNull());
  expect(dialog().querySelector("[data-training-positional-share]")).toBeNull();
  expect(dialog().querySelector("[data-training-motif-tactics-only]")).toBeNull();
  mocks.chessriddleTrainingNext.mockResolvedValueOnce(maskedTrainingPuzzle);
  await act(async () => sessions.next("puzzles-test", "tactics", "mixed"));
  expect(dialog().querySelector("[data-training-motif-tactics-only]")?.textContent).toBe(
    "Training.Settings.MotifTacticsOnly",
  );
  const slider = dialog().querySelector<HTMLElement>(
    '[data-training-positional-share] [role="slider"]',
  )!;
  expect(slider.getAttribute("aria-valuenow")).toBe("50");
  await act(async () => {
    slider.focus();
    slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(mocks.chessriddleSaveTrainingSettings).toHaveBeenLastCalledWith({
      settings: expect.objectContaining({ positionalPercentage: 60 }),
      fields: ["positionalPercentage"],
    }),
  );
  await vi.waitFor(() =>
    expect(mocks.chessriddleTrainingNext).toHaveBeenLastCalledWith(
      nextRequest("tactics", "mixed", [], 0, null, 60),
    ),
  );
});

test("the English training texts are the website's wording", () => {
  // chessriddle.com frontend/web/src/messages/en/common.json, puzzle.* keys.
  const website = {
    "Training.ClassifyFirst": "Please classify the puzzle type first",
    "Training.OneDecisionMove":
      "Solving this puzzle takes only one move. Delete the existing move to try a different one.",
    "Training.Classify.Question": "What type of puzzle is this?",
    "Training.Classify.Prompt": "Evaluate the position and decide",
    "Training.Classify.Tactical": "Tactical",
    "Training.Classify.Positional": "Positional",
    "Training.Classify.WrongTactic": "Wrong — this was a tactical puzzle",
    "Training.Classify.WrongPositional": "Wrong — this was a positional puzzle",
    "Training.Classify.SolveAnyway": "Try to solve it anyway!",
    "Training.Classify.FindSequence": "Now find the forcing sequence",
    "Training.Classify.FindMove": "Now find the best move",
  };
  const catalogue = enUSCatalogue.translation as Record<string, string>;
  for (const [key, text] of Object.entries(website))
    expect({ key, text: catalogue[key] }).toEqual({ key, text });
});

test("a wrong positional guess for a tactic names the tactic", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingNext.mockResolvedValue(maskedTrainingPuzzle);
  mocks.chessriddleTrainingClassify.mockResolvedValueOnce({
    classifiedAs: "positional",
    resolvedType: "tactic",
    correct: false,
    puzzle: { ...positionalTrainingPuzzle, kind: "tactic" },
  });
  await renderSource("chessriddle");
  await act(async () => sessions.next("puzzles-test", "tactics", "mixed"));
  await act(async () => sessions.classify("puzzles-test", "positional"));
  const result = document.querySelector('[data-training-classification="wrong"]');
  expect(result?.textContent).toContain("Training.Classify.WrongTactic");
  expect(result?.textContent).not.toContain("Training.Classify.WrongPositional");
});

test("a failed type guess shows its error and keeps the answers", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingNext.mockResolvedValue(maskedTrainingPuzzle);
  mocks.chessriddleTrainingClassify.mockRejectedValueOnce("updateRequired");
  await renderSource("chessriddle");
  await act(async () => sessions.next("puzzles-test", "tactics", "mixed"));
  await act(async () => sessions.classify("puzzles-test", "tactic"));
  expect(document.querySelector("[data-training-panel]")?.textContent).toContain(
    "Training.Error.UpdateRequired",
  );
  expect(document.querySelectorAll("[data-training-classify-choice]")).toHaveLength(2);
});

test("the filter summary names only the filters of the fetched mode", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  await renderSource("chessriddle");
  const filters = () => document.querySelector("[data-training-filters]")?.textContent;
  await vi.waitFor(() => expect(filters()).toContain("Training.Settings.AllMotifs"));
  mocks.chessriddleTrainingNext.mockResolvedValueOnce(positionalTrainingPuzzle);
  await act(async () => sessions.next("puzzles-test", "tactics", "positional"));
  expect(filters()).not.toContain("Training.Settings.AllMotifs");
  expect(filters()).not.toContain("Training.Settings.PositionalShare");
  mocks.chessriddleTrainingNext.mockResolvedValueOnce(maskedTrainingPuzzle);
  await act(async () => sessions.next("puzzles-test", "tactics", "mixed"));
  expect(filters()).toContain("Training.Settings.PositionalShare");
  // Mistakes after Mixed: the fetch takes tactic mode, so the summary does too.
  await act(async () => sessions.next("puzzles-test", "mistakes"));
  expect(filters()).toContain("Training.Settings.AllMotifs");
  expect(filters()).not.toContain("Training.Settings.PositionalShare");
});

test("Positional settings disable the motif and show no share; Mistakes after Mixed show the motif", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  await renderSource("chessriddle");
  await clickTraining("Training.Settings.Title");
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const motif = () => dialog().querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
  await vi.waitFor(() => expect(motif()).not.toBeNull());
  expect(motif().disabled).toBe(false);
  mocks.chessriddleTrainingNext.mockResolvedValueOnce(positionalTrainingPuzzle);
  await act(async () => sessions.next("puzzles-test", "tactics", "positional"));
  expect(motif().disabled).toBe(true);
  expect(dialog().querySelector("[data-training-motif-tactics-only]")).not.toBeNull();
  expect(dialog().querySelector("[data-training-positional-share]")).toBeNull();
  mocks.chessriddleTrainingNext.mockResolvedValueOnce(maskedTrainingPuzzle);
  await act(async () => sessions.next("puzzles-test", "tactics", "mixed"));
  expect(dialog().querySelector("[data-training-positional-share]")).not.toBeNull();
  await act(async () => sessions.next("puzzles-test", "mistakes"));
  expect(motif().disabled).toBe(false);
  expect(dialog().querySelector("[data-training-motif-tactics-only]")).toBeNull();
  expect(dialog().querySelector("[data-training-positional-share]")).toBeNull();
});

test("training shortcuts respect bindings, disabled submit, fields, dialogs, modifiers and repeat", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSubmit.mockResolvedValue({
    isCorrect: true,
    tooShort: false,
    rated: true,
    ratingChange: 8,
    playerRating: 1508,
    feedback: { code: "correct" },
    correctVariation: ["e7e5", "g1f3", "b8c6"],
  });
  const atoms = await renderSource("chessriddle");
  const fire = async (
    key: string,
    code: string,
    options: KeyboardEventInit = {},
    target: Element = document.body,
  ) => {
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, ...options }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key, code, bubbles: true, ...options }));
    });
  };
  await fire("Enter", "Enter");
  expect(mocks.chessriddleTrainingSubmit).not.toHaveBeenCalled();
  await act(async () => {
    for (const token of ["e7e5", "g1f3", "b8c6"]) sessions.append("puzzles-test", token);
  });
  for (const options of [{ repeat: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }])
    await fire("a", "KeyA", options);
  const input = document.createElement("input");
  host.append(input);
  input.focus();
  await fire("Enter", "Enter", {}, input);
  input.remove();
  const dialog = document.createElement("div");
  dialog.setAttribute("aria-modal", "true");
  document.body.append(dialog);
  await fire("a", "KeyA");
  await fire("ArrowLeft", "ArrowLeft");
  expect(sessions.get("puzzles-test")?.treeStore?.getState().position.length).toBe(3);
  dialog.remove();
  expect(mocks.chessriddleTrainingSubmit).not.toHaveBeenCalled();
  await act(async () =>
    atoms.set(keyMapAtom, {
      ...atoms.get(keyMapAtom),
      PREVIOUS_MOVE: { name: "Previous", keys: "j" },
      NEXT_MOVE: { name: "Next", keys: "k" },
    }),
  );
  await fire("ArrowLeft", "ArrowLeft");
  expect(sessions.get("puzzles-test")?.treeStore?.getState().position.length).toBe(3);
  await fire("j", "KeyJ");
  expect(sessions.get("puzzles-test")?.treeStore?.getState().position.length).toBe(2);
  await fire("k", "KeyK");
  expect(sessions.get("puzzles-test")?.treeStore?.getState().position.length).toBe(3);
  await fire("h", "KeyH");
  expect(mocks.chessriddleTrainingSubmit).not.toHaveBeenCalled();
  await fire("a", "KeyA");
  expect(sessions.get("puzzles-test")?.phase).toBe("verdict");
  await fire("Enter", "Enter");
  expect(mocks.chessriddleTrainingNext).toHaveBeenCalledTimes(2);
  await fire("?", "Slash", { shiftKey: true });
  await vi.waitFor(() =>
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Training.Shortcuts.Title",
    ),
  );
  // The next puzzle is being solved: its engine and the engine's shortcuts come with the verdict.
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toMatch(
    /PLAY_BEST_ENGINE_MOVE|TOGGLE_THREAT_MODE/,
  );
});

/** The first match, as a control that was reached with the keyboard. */
function keyboardFocused(selector: string) {
  const control = document.querySelector<HTMLElement>(selector)!;
  const matches = control.matches.bind(control);
  vi.spyOn(control, "matches").mockImplementation(
    (query) => query === ":focus-visible" || matches(query),
  );
  return control;
}

/** The moves the open variation chooser points at on the board, the selected one first. */
const chooserShapes = () =>
  (mocks.board?.drawable?.autoShapes ?? [])
    .filter((shape) => shape.brush?.startsWith("continuation"))
    .sort((a) => (a.brush === "continuationSelected" ? -1 : 1))
    .map((shape) => `${shape.orig}${shape.dest}`);

/** 1... e5 with two replies, Nf3 and d4, and the board back after 1... e5. */
async function enterTwoReplies() {
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  for (const reply of ["g1f3", "d2d4"]) {
    await act(async () => sessions.append("puzzles-test", reply));
    await act(async () => sessions.step("puzzles-test", "previous"));
  }
}

test.each(["solving", "verdict"] as const)(
  "at a branch the next move is chosen by key or button, phase %s",
  async (phase) => {
    mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
    mocks.chessriddleTrainingSettings.mockResolvedValue({
      ...defaultTrainingSettings,
      showMoves: true,
    });
    mocks.chessriddleTrainingSubmit.mockResolvedValue(wrongVerdict);
    await renderSource("chessriddle");
    await enterTwoReplies();
    if (phase === "verdict") await act(async () => sessions.submit("puzzles-test", true));
    expect(sessions.get("puzzles-test")?.phase).toBe(phase);
    const tree = () => sessions.get("puzzles-test")!.treeStore!.getState();
    await act(async () => tree().goToMove([0]));
    const submits = mocks.chessriddleTrainingSubmit.mock.calls.length;
    const loads = mocks.chessriddleTrainingNext.mock.calls.length;

    press("ArrowRight");
    expect(tree().position).toEqual([0]);
    expect(chooserShapes()).toEqual(["g1f3", "d2d4"]);
    // The choice stops at both ends of the list.
    press("ArrowUp");
    expect(chooserShapes()[0]).toBe("g1f3");
    press("ArrowDown");
    press("ArrowDown");
    expect(chooserShapes()[0]).toBe("d2d4");
    // Keys of the training wait until the choice is made.
    press("a");
    press("Delete");
    expect(tree().root.children[0].children).toHaveLength(2);
    press("Enter");
    expect(tree().position).toEqual([0, 1]);
    expect(chooserShapes()).toEqual([]);
    expect(mocks.chessriddleTrainingSubmit).toHaveBeenCalledTimes(submits);
    expect(mocks.chessriddleTrainingNext).toHaveBeenCalledTimes(loads);

    press("ArrowLeft");
    for (const key of ["ArrowLeft", "Escape"]) {
      press("ArrowRight");
      expect(chooserShapes()).toHaveLength(2);
      press(key);
      expect(chooserShapes()).toEqual([]);
      expect(tree().position).toEqual([0]);
    }
    await clickTraining("Training.NextPosition");
    expect(chooserShapes()).toHaveLength(2);
    await clickTraining("Training.NextPosition");
    expect(tree().position).toEqual([0, 0]);

    // After the verdict the solver's own move can branch as well. The start position has the same
    // tree position as the puzzle's, and no choice of its own.
    if (phase === "solving") return;
    await act(async () => tree().goToStart());
    await act(async () => sessions.explore("puzzles-test", "c7c5"));
    press("ArrowLeft");
    press("ArrowRight");
    expect(chooserShapes()).toEqual(["e7e5", "c7c5"]);
    await clickTraining("Training.FirstPosition");
    expect(sessions.get("puzzles-test")?.atStart).toBe(true);
    expect(chooserShapes()).toEqual([]);
  },
);

test("Enter plays the choice even from a button the keyboard has focused", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    showMoves: true,
  });
  await renderSource("chessriddle");
  await enterTwoReplies();
  const button = keyboardFocused("[data-training-actions] button");
  press("ArrowRight");
  expect(chooserShapes()).toHaveLength(2);
  expect(press("Enter", { target: button }).defaultPrevented).toBe(true);
  expect(sessions.get("puzzles-test")!.treeStore!.getState().position).toEqual([0, 0]);
});

test("submitting closes an open choice, and the help key waits for it", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    showMoves: true,
  });
  const pending = deferred<TrainingVerdict>();
  mocks.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
  await renderSource("chessriddle");
  await enterTwoReplies();
  press("ArrowRight");
  expect(chooserShapes()).toHaveLength(2);
  await fireKey("?", "Slash", { shiftKey: true });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => void sessions.submit("puzzles-test", true));
  expect(sessions.get("puzzles-test")?.phase).toBe("submitting");
  expect(chooserShapes()).toEqual([]);
  await act(async () => pending.resolve(wrongVerdict));
});

test("a board that keeps the puzzle position shows no arrows of the choice", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  await renderSource("chessriddle");
  await enterTwoReplies();
  const tree = () => sessions.get("puzzles-test")!.treeStore!.getState();
  press("ArrowRight");
  expect(tree().position).toEqual([0]);
  expect(chooserShapes()).toEqual([]);
  press("ArrowDown");
  press("ArrowRight");
  expect(tree().position).toEqual([0, 1]);
});

test("with the choice at branches turned off, the next move follows the first line", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  const atoms = await renderSource("chessriddle");
  await act(async () => atoms.set(chooseVariationAtom, false));
  await enterTwoReplies();
  press("ArrowRight");
  expect(sessions.get("puzzles-test")!.treeStore!.getState().position).toEqual([0, 0]);
  await act(async () => atoms.set(chooseVariationAtom, true));
});

test("the Rated choice saves the account default, locks after the first move and is hidden for mistakes", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  mocks.chessriddleSaveTrainingSettings.mockImplementation(async ({ settings }) => settings);
  await renderSource("chessriddle");
  const option = (value: string) =>
    document.querySelector<HTMLInputElement>(`[data-training-rated] input[value="${value}"]`);
  expect(option("rated")?.checked).toBe(true);
  await act(async () => option("unrated")!.click());
  expect(sessions.get("puzzles-test")?.rated).toBe(false);
  await vi.waitFor(() =>
    expect(mocks.chessriddleSaveTrainingSettings).toHaveBeenLastCalledWith({
      settings: expect.objectContaining({ ratedDefault: false }),
      fields: ["ratedDefault"],
    }),
  );
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  expect(option("rated")?.disabled).toBe(true);
  await act(async () => option("rated")!.click());
  expect(sessions.get("puzzles-test")?.rated).toBe(false);
  await act(async () => sessions.next("puzzles-test", "mistakes"));
  expect(document.querySelector("[data-training-rated]")).toBeNull();
});

test("a choice the website has fixed stays shown until it has recorded Studio's own hint", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  mocks.chessriddleTrainingNext.mockResolvedValue({ ...openingBlunderPuzzle, ratedPin: true });
  let record!: () => void;
  mocks.chessriddleTrainingSolvingAid.mockReturnValueOnce(
    new Promise<null>((resolve) => {
      record = () => resolve(null);
    }),
  );
  await renderSource("chessriddle");
  await act(async () => sessions.hint("puzzles-test"));
  const rated = document.querySelector<HTMLInputElement>(
    '[data-training-rated] input[value="rated"]',
  )!;
  expect([rated.checked, rated.disabled]).toEqual([true, true]);
  expect(document.querySelector("[data-training-blunder-hint]")).not.toBeNull();
  expect(document.querySelector("[data-training-hint-used]")).toBeNull();
  await act(async () => record());
  expect([rated.checked, rated.disabled]).toEqual([false, true]);
  expect(document.querySelector("[data-training-hint-used]")).not.toBeNull();
  // Where the choice was still open, the same hint makes the attempt unrated and says so.
  mocks.chessriddleTrainingNext.mockResolvedValue(openingBlunderPuzzle);
  await act(async () => sessions.next("puzzles-test"));
  await act(async () => sessions.hint("puzzles-test"));
  expect(sessions.get("puzzles-test")?.rated).toBe(false);
  expect(document.querySelector("[data-training-hint-used]")).not.toBeNull();
});

test("Undo waits for a move to take back", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await renderSource("chessriddle");
  const undo = () => document.querySelector<HTMLButtonElement>('[aria-label="Training.Undo"]')!;
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  expect(undo().disabled).toBe(false);
  await act(async () => sessions.toDecision("puzzles-test"));
  expect(undo().disabled).toBe(true);
});

test("a failed save of the Rated choice shows its error in the training panel", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  mocks.chessriddleSaveTrainingSettings.mockRejectedValue("network");
  await renderSource("chessriddle");
  const panel = document.querySelector("[data-training-panel]")!;
  expect(panel.querySelector('[role="alert"]')).toBeNull();
  await act(async () =>
    document
      .querySelector<HTMLInputElement>('[data-training-rated] input[value="unrated"]')!
      .click(),
  );
  await vi.waitFor(() =>
    expect(panel.querySelector('[role="alert"]')?.textContent).toBe("Training.Error.Network"),
  );
});

test("after the verdict a board move joins the tree as a variation", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSubmit.mockResolvedValue({
    isCorrect: true,
    tooShort: false,
    rated: true,
    ratingChange: 8,
    playerRating: 1508,
    feedback: { code: "correct" },
    correctVariation: ["e7e5", "g1f3", "b8c6"],
  });
  await renderSource("chessriddle");
  await act(async () => {
    for (const token of ["e7e5", "g1f3", "b8c6"]) sessions.append("puzzles-test", token);
  });
  await act(async () => sessions.submit("puzzles-test"));
  expect(sessions.get("puzzles-test")?.phase).toBe("verdict");
  const tree = () => sessions.get("puzzles-test")!.treeStore!.getState();
  await act(async () => tree().goToStart());
  expect(mocks.board?.movable?.color).not.toBeUndefined();
  await humanMove("d7", "d5");
  expect(tree().root.children.map((child) => child.san)).toEqual(["e5", "d5"]);
});

test("the board keeps the puzzle position while solving unless Show moves is on", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  mocks.chessriddleSaveTrainingSettings.mockImplementation(async ({ settings }) => settings);
  await renderSource("chessriddle");
  const boards = () =>
    [...document.querySelectorAll('[data-testid="actual-puzzle-board"]')].map((board) =>
      board.getAttribute("data-fen"),
    );
  const depth = () => sessions.get("puzzles-test")?.treeStore?.getState().position.length;
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  // The visible board keeps the puzzle position, the invisible one on top follows the line.
  expect(boards()).toHaveLength(2);
  expect(boards()[0]).toBe(trainingPuzzle.decisionFen);
  expect(boards()[1]).toContain("4p3");
  expect(document.querySelector("[data-puzzle-input-layer]")).not.toBeNull();
  await humanMove("g1", "f3");
  expect(depth()).toBe(2);
  expect(boards()[0]).toBe(trainingPuzzle.decisionFen);
  // The same still board shows the position before the entrance move.
  await act(async () => sessions.step("puzzles-test", "first"));
  expect(boards()).toEqual([INITIAL_FEN, INITIAL_FEN]);
  await act(async () => sessions.step("puzzles-test", "last"));
  expect(boards()).toHaveLength(2);
  // The board stays still while the answer is being checked.
  const pending = deferred<TrainingVerdict>();
  mocks.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
  const submitting = act(async () => {
    void sessions.submit("puzzles-test", true);
  });
  await submitting;
  expect(sessions.get("puzzles-test")?.phase).toBe("submitting");
  expect(boards()[0]).toBe(trainingPuzzle.decisionFen);
  await act(async () => pending.resolve(wrongVerdict));
  // After the verdict the board follows the line again.
  expect(boards()).toHaveLength(1);
  await act(async () => sessions.next("puzzles-test"));
  await act(async () => sessions.playEntrance("puzzles-test"));
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  expect(boards()).toHaveLength(2);
  await act(async () => trainingSettings.change({ showMoves: true }));
  await act(async () => trainingSettings.settled());
  expect(mocks.chessriddleSaveTrainingSettings).toHaveBeenLastCalledWith({
    settings: expect.objectContaining({ showMoves: true }),
    fields: ["showMoves"],
  });
  expect(boards()).toHaveLength(1);
  expect(boards()[0]).toContain("4p3");
  expect(document.querySelector("[data-puzzle-input-layer]")).toBeNull();
});

test.each([false, true])(
  "the entrance move is played on the board that showed the start position, showMoves=%s",
  async (showMoves) => {
    vi.useFakeTimers();
    try {
      mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
      mocks.chessriddleTrainingSettings.mockResolvedValue({
        ...defaultTrainingSettings,
        showMoves,
      });
      await renderSource("chessriddle", { entranceDue: true });
      // The first board in the document is the visible one.
      const board = () => document.querySelector('[data-testid="actual-puzzle-board"]');
      const shown = board();
      expect(shown?.getAttribute("data-fen")).toBe(INITIAL_FEN);
      expect(mocks.board?.movable?.color).toBeUndefined();
      await act(async () => vi.advanceTimersByTime(999));
      expect(shown?.getAttribute("data-fen")).toBe(INITIAL_FEN);
      await act(async () => vi.advanceTimersByTime(1));
      // The same element: a new board would show the piece on its square without a slide.
      expect(board()).toBe(shown);
      expect(shown?.getAttribute("data-fen")).toBe(trainingPuzzle.decisionFen);
      expect(mocks.board?.movable?.color).toBe("black");
    } finally {
      vi.useRealTimers();
    }
  },
);

test("leaving the tab stops a due entrance move; coming back waits the full pause again", async () => {
  vi.useFakeTimers();
  try {
    mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
    mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
    const atoms = await renderSource("chessriddle", { entranceDue: true });
    await act(async () => vi.advanceTimersByTime(600));
    await act(async () => root.render(null));
    await act(async () => vi.advanceTimersByTime(5000));
    expect(sessions.get("puzzles-test")?.entrancePending).toBe(true);
    await renderPuzzles({ atoms });
    await act(async () => vi.advanceTimersByTime(999));
    expect(sessions.get("puzzles-test")?.entrancePending).toBe(true);
    await act(async () => vi.advanceTimersByTime(1));
    expect(sessions.get("puzzles-test")?.entrancePending).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test("an account that hides the entrance move shows no trace of it until the verdict", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    showMoves: true,
    showEntranceMove: false,
  });
  mocks.chessriddleTrainingSubmit.mockResolvedValue({
    isCorrect: true,
    tooShort: false,
    rated: true,
    ratingChange: 8,
    playerRating: 1508,
    feedback: { code: "correct" },
    correctVariation: ["e7e5", "g1f3", "b8c6"],
  });
  await renderSource("chessriddle", { entranceDue: true });
  const row = () => document.querySelector("[data-training-entrance]");
  expect(mocks.board?.fen).toBe(trainingPuzzle.decisionFen);
  expect(mocks.board?.lastMove).toBeUndefined();
  expect(row()).toBeNull();
  // The solver's own move keeps its highlight.
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  expect(mocks.board?.lastMove).toEqual(["e7", "e5"]);
  await act(async () => sessions.submit("puzzles-test", true));
  await act(async () => sessions.toDecision("puzzles-test"));
  expect(row()).not.toBeNull();
  expect(mocks.board?.lastMove).toEqual(["e2", "e4"]);
});

test("hiding the entrance move on the website leaves the start position without its sound", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  await renderSource("chessriddle", { entranceDue: true });
  expect(sessions.get("puzzles-test")?.entrancePending).toBe(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    showEntranceMove: false,
  });
  mocks.playSound.mockClear();
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await vi.waitFor(() => expect(sessions.get("puzzles-test")?.atStart).toBe(false));
  expect(mocks.playSound).not.toHaveBeenCalled();
});

test("opening the training tab rereads settings that were already loaded", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  await trainingSettings.load();
  expect(trainingSettings.get().status).toBe("ready");
  const reads = mocks.chessriddleTrainingSettings.mock.calls.length;
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    showMoves: true,
  });
  await renderSource("chessriddle");
  await vi.waitFor(() => expect(trainingSettings.get().values.showMoves).toBe(true));
  expect(mocks.chessriddleTrainingSettings.mock.calls.length).toBe(reads + 1);
});

test("coming back to the window picks up a Show moves change made on the website", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  mocks.chessriddleTrainingSettings.mockResolvedValue(defaultTrainingSettings);
  await renderSource("chessriddle");
  await act(async () => sessions.append("puzzles-test", "e7e5"));
  const boards = () => document.querySelectorAll('[data-testid="actual-puzzle-board"]').length;
  expect(boards()).toBe(2);
  const reads = mocks.chessriddleTrainingSettings.mock.calls.length;
  mocks.chessriddleTrainingSettings.mockResolvedValue({
    ...defaultTrainingSettings,
    showMoves: true,
  });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await vi.waitFor(() => expect(boards()).toBe(1));
  expect(mocks.chessriddleTrainingSettings.mock.calls.length).toBe(reads + 1);
});

test("training arrow keys leave a focused slider and an open engine-line preview alone", async () => {
  mocks.chessriddleTrainingAvailable.mockResolvedValue(true);
  await renderSource("chessriddle");
  await act(async () => {
    for (const token of ["e7e5", "g1f3", "b8c6"]) sessions.append("puzzles-test", token);
  });
  const depth = () => sessions.get("puzzles-test")?.treeStore?.getState().position.length;
  const press = async (target: Element) =>
    act(async () => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", code: "ArrowLeft", bubbles: true }),
      );
      target.dispatchEvent(
        new KeyboardEvent("keyup", { key: "ArrowLeft", code: "ArrowLeft", bubbles: true }),
      );
    });
  const slider = document.createElement("div");
  slider.setAttribute("role", "slider");
  slider.tabIndex = 0;
  host.append(slider);
  slider.focus();
  await press(slider);
  expect(depth()).toBe(3);
  slider.remove();
  const preview = document.createElement("div");
  preview.setAttribute("data-engine-line-preview", "");
  document.body.append(preview);
  await press(document.body);
  expect(depth()).toBe(3);
  preview.remove();
  await press(document.body);
  expect(depth()).toBe(2);
});

function solutionButton() {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Puzzle.ViewSolution",
  )!;
}

function previousButton() {
  return document.querySelector<HTMLButtonElement>('[aria-label="Common.MoveControls.Previous"]')!;
}

function nextButton() {
  return document.querySelector<HTMLButtonElement>('[aria-label="Common.MoveControls.Next"]')!;
}

function hintButton() {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Puzzle.GetAHint",
  )!;
}

function analyzeButton() {
  return document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.AnalyzePosition"]')!;
}

function puzzleRow(overrides: Partial<Puzzle> = {}): Puzzle {
  return {
    id: 10,
    fen: INITIAL_FEN,
    moves: ["e2e4", "e7e5"],
    completion: "incomplete",
    rating: 1200,
    rating_deviation: 50,
    popularity: 1,
    nb_plays: 1,
    ...overrides,
  };
}

/** `database: null` seeds attempts of unknown source, as legacy migration produces. */
function testSession(
  rows: Puzzle[],
  index = 0,
  database: PathRef | null = selectedDb,
): PuzzleSession {
  return {
    version: 1,
    attempts: rows
      .filter((row) => puzzleSchema.safeParse(row).success)
      .map((puzzle, i) => ({
        attemptId: `test-${i}`,
        puzzle,
        ...(database ? { database } : {}),
      })),
    selectedAttemptId:
      rows[index] && puzzleSchema.safeParse(rows[index]).success ? `test-${index}` : null,
  };
}

function storedPuzzles(): Puzzle[] {
  const bytes = sessionStorage.getItem("puzzles-test");
  if (bytes)
    return (
      deserializeStorageValue<{ state: TreeState }>(bytes)?.state.puzzleSession?.attempts.map(
        (attempt) => attempt.puzzle,
      ) ?? []
    );
  return JSON.parse(sessionStorage.getItem("puzzles-test-puzzles") ?? "[]");
}

function storedHistoryBytes() {
  const bytes = sessionStorage.getItem("puzzles-test");
  return serializeStorageValue(
    bytes ? deserializeStorageValue<{ state: TreeState }>(bytes)?.state.puzzleSession : null,
  );
}

function ownedTimer(
  startedAt: number,
  attemptId = treeStore.getState().puzzleSession?.selectedAttemptId ?? "previous-attempt",
) {
  return { attemptId, startedAt };
}

async function newPuzzle() {
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click();
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

async function humanMove(from: Key, to: Key) {
  await act(async () => mocks.board!.movable!.events!.after!(from, to, { premove: false }));
}

async function selectIncomplete(index: number) {
  await act(async () => {
    document
      .querySelectorAll<HTMLButtonElement>('[aria-label="ChallengeHistory.Incomplete"]')
      [index]!.click();
  });
}

const puzzleB = () => puzzleRow({ moves: ["g1f3", "d7d5"] });

function trackingSwitch() {
  return [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((input) =>
    [...(input.labels ?? [])].some((label) =>
      label.textContent?.includes("Puzzle.TrackPuzzleTime"),
    ),
  )!;
}

test.each([
  {
    language: "en-US",
    expectedTime: "2.5s",
    expectedAvgSeconds: "Common.SecondsShort:2.5",
  },
  {
    language: "de-DE",
    expectedTime: "2,5 Sek.",
    expectedAvgSeconds: "Common.SecondsShort:2,5",
  },
])(
  "Avg time and stopwatch in $language include only tracked correct solves",
  async ({ language, expectedTime, expectedAvgSeconds }) => {
    mocks.language = language;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(10_000);
    mocks.getPuzzle
      .mockResolvedValueOnce({ ...puzzleRow(), moves: "e2e4 e7e5" })
      .mockResolvedValueOnce({ ...puzzleB(), moves: "g1f3 d7d5" });
    const atoms = await renderPuzzles();
    await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
    expect(trackingSwitch().checked).toBe(false);
    await newPuzzle();
    await humanMove("e7", "e5");
    expect(storedPuzzles()[0].completion).toBe("correct");
    expect(storedPuzzles()[0].timeSpent).toBeUndefined();

    await act(async () => trackingSwitch().click());
    await newPuzzle();
    vi.setSystemTime(12_500);
    await humanMove("d7", "d5");
    expect(storedPuzzles().map(({ completion }) => completion)).toEqual(["correct", "correct"]);
    expect(storedPuzzles()[1].timeSpent).toBe(2500);
    const timeLabel = [...document.querySelectorAll("p")].find(
      (element) => element.textContent === "Puzzle.Time",
    );
    expect(timeLabel?.parentElement?.textContent).toBe(`Puzzle.Time${expectedTime}`);
    const avgTimeLabel = [...document.querySelectorAll("p")].find(
      (element) => element.textContent === "Puzzle.AvgTime",
    );
    expect(avgTimeLabel?.parentElement?.textContent).toBe(`Puzzle.AvgTime${expectedAvgSeconds}`);
  },
);

test.each(["correct", "incorrect"] as const)(
  "timer cleanup cannot overwrite the first %s completion after the clock advances",
  async (completion) => {
    const query = deferred<string[]>();
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    await act(async () => {
      atoms.set(jumpToNextPuzzleAtom, false);
      atoms.set(trackPuzzleTimeAtom, true);
      atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
    });
    mocks.getThemesForPuzzle.mockImplementationOnce(() => {
      expect(storedPuzzles()[0].completion).toBe(completion);
      expect(storedPuzzles()[0].timeSpent).toBe(1000);
      vi.setSystemTime(10_100);
      return query.promise;
    });
    await humanMove(completion === "correct" ? "e7" : "c7", completion === "correct" ? "e5" : "c5");
    expect(Date.now()).toBe(10_100);
    expect(storedPuzzles()[0].completion).toBe(completion);
    expect(storedPuzzles()[0].timeSpent).toBe(1000);
    expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
    vi.setSystemTime(12_000);
    await act(async () => query.resolve(["fork"]));
    expect(storedPuzzles()[0].timeSpent).toBe(1000);
    await act(async () => root.unmount());
    expect(storedPuzzles()[0].timeSpent).toBe(1000);
    expect(storedPuzzles()[0].completion).toBe(completion);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test.each(["incomplete", "correct", "removed"] as const)(
  "timer cleanup cannot write over a %s record at its reused index",
  async (replacement) => {
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    await act(async () => {
      atoms.set(trackPuzzleTimeAtom, true);
      atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
    });
    vi.setSystemTime(10_100);
    const rows =
      replacement === "removed" ? [] : [puzzleRow({ completion: replacement, timeSpent: 4321 })];
    await act(async () => {
      treeStore.getState().transitionPuzzleSession((draft) => {
        draft.puzzleSession = {
          ...testSession(rows),
          attempts: testSession(rows).attempts.map((attempt) => ({
            ...attempt,
            attemptId: `replacement-${attempt.attemptId}`,
          })),
          selectedAttemptId: rows.length ? "replacement-test-0" : null,
        };
      });
      atoms.set(trackPuzzleTimeAtom, false);
    });
    expect(storedPuzzles()).toEqual(rows);
    await act(async () => root.unmount());
    expect(storedPuzzles()).toEqual(rows);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test.each(["tracking", "selection", "unmount"] as const)(
  "incomplete timer cleanup preserves elapsed time on %s",
  async (exit) => {
    const atoms = await renderPriorPuzzle([puzzleRow(), puzzleB()], 0, ["e4"]);
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    await act(async () => {
      atoms.set(trackPuzzleTimeAtom, true);
      atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
    });
    vi.setSystemTime(10_100);
    if (exit === "tracking") await act(async () => trackingSwitch().click());
    else if (exit === "selection") await selectIncomplete(1);
    else await act(async () => root.unmount());
    expect(storedPuzzles()[0].completion).toBe("incomplete");
    expect(storedPuzzles()[0].timeSpent).toBe(1100);
    expect(storedPuzzles()[1].timeSpent).toBeUndefined();
    expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test("timer cleanup resumes a replacement's own elapsed time without reusing the previous owner's start", async () => {
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  await act(async () => {
    atoms.set(trackPuzzleTimeAtom, true);
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
  });
  const replacement = puzzleRow({ timeSpent: 4321 });
  await act(async () => {
    treeStore.getState().transitionPuzzleSession((draft) => {
      draft.puzzleSession = {
        version: 1,
        attempts: [{ attemptId: "replacement", puzzle: replacement }],
        selectedAttemptId: "replacement",
      };
    });
  });
  expect(storedPuzzles()[0]).toEqual(replacement);
  vi.setSystemTime(10_100);
  await act(async () => root.unmount());
  expect(storedPuzzles()[0]).toEqual({ ...replacement, timeSpent: 4421 });
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

const castlingFen = "4k3/8/8/8/8/8/8/4K2R b K - 0 1";
test.each([
  ["g1", false],
  ["h1", false],
  ["g1", true],
  ["h1", true],
] as const)(
  "castling to %s is accepted and retains its move with immediate advance %s",
  async (destination, advance) => {
    sessionStorage.setItem("puzzles-test-puzzles", JSON.stringify([puzzleB()]));
    const atoms = await loadPlaybackPuzzle("e8e7 e1g1", castlingFen);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, advance));
    expect(validateMoveSequence(castlingFen, ["e8e7", "e1g1"]).success).toBe(true);
    expect(mocks.board?.orientation).toBe("white");
    expect(treeStore.getState().currentNode().san).toBe("Ke7");
    const states: ReturnType<TreeStore["getState"]>[] = [];
    const unsubscribe = treeStore.subscribe((state) => states.push(state));
    mocks.playSound.mockClear();
    try {
      await humanMove("e1", destination);
    } finally {
      unsubscribe();
    }
    const castled = states[0];
    const castledNode = getNodeAtPath(castled.root, castled.position);
    expect(castled.position).toEqual([0, 0]);
    expect(castledNode.san).toBe("O-O");
    expect(makeUci(castledNode.move!)).toBe(`e1${destination}`);
    const [pos] = positionFromFen(castledNode.fen);
    expect(pos?.board.get(parseSquare("g1")!)).toMatchObject({ role: "king", color: "white" });
    expect(pos?.board.get(parseSquare("f1")!)).toMatchObject({ role: "rook", color: "white" });
    expect(storedPuzzles()[1].completion).toBe("correct");
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(advance ? 0 : 1);
    expect(treeStore.getState().currentNode().san).toBe(advance ? "Nf3" : "O-O");
    expect(mocks.board?.lastMove).toEqual(advance ? ["g1", "f3"] : ["e1", "g1"]);
    expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
    expect(mocks.playSound).toHaveBeenCalledTimes(advance ? 2 : 1);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test.each([
  ["e1g1", "e1h1"],
  ["e1h1", "e1g1"],
] as const)(
  "normalized recorded castling %s matches solution %s for frontier and hints",
  async (actual, expected) => {
    const atoms = await loadPlaybackPuzzle(`e8e7 ${expected} e7e6 f1e1`, castlingFen);
    await act(async () => {
      atoms.set(jumpToNextPuzzleAtom, false);
      expect(
        treeStore.getState().makeMoves({ payload: [actual, "e7e6"], changeHeaders: false }).success,
      ).toBe(true);
    });
    expect(makeUci(treeStore.getState().root.children[0].children[0].move!)).toBe(actual);
    expect(treeStore.getState().position).toEqual([0, 0, 0]);
    expect(mocks.board?.movable?.color).toBe("white");
    expect(hintButton().disabled).toBe(false);
    await act(async () => hintButton().click());
    expect(treeStore.getState().currentNode().shapes).toEqual([
      { orig: "f1", dest: undefined, brush: "green" },
    ]);
    await act(async () => hintButton().click());
    expect(treeStore.getState().currentNode().shapes).toEqual([
      { orig: "f1", dest: "e1", brush: "green" },
    ]);
    await humanMove("f1", "e1");
    expect(treeStore.getState().position).toEqual([0, 0, 0, 0]);
    expect(treeStore.getState().currentNode().san).toBe("Re1+");
    expect(storedPuzzles()[0].completion).toBe("incorrect");
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test.each(["e1g1", "e1h1"])(
  "the hint for a castling solution %s points at the king's square",
  async (uci) => {
    await loadPlaybackPuzzle(`e8e7 ${uci}`, castlingFen);
    await act(async () => hintButton().click());
    await act(async () => hintButton().click());
    expect(treeStore.getState().currentNode().shapes).toEqual([
      { orig: "e1", dest: "g1", brush: "green" },
    ]);
  },
);

test("a legal ordinary king step does not satisfy a castling solution", async () => {
  await loadPlaybackPuzzle("e8e7 e1g1", castlingFen);
  await humanMove("e1", "f1");
  expect(treeStore.getState().position).toEqual([0]);
  expect(treeStore.getState().root.children[0].children[0].san).toBe("Kf1");
  expect(storedPuzzles()[0].completion).toBe("incorrect");
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each(["queen", "rook"] as const)(
  "normalized %s promotion retains its completion against the stored queen promotion",
  async (role) => {
    const fen = "7k/P7/8/8/8/8/8/7K b - - 0 1";
    const atoms = await loadPlaybackPuzzle("h8g8 a7a8q", fen);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
    await humanMove("a7", "a8");
    const dialog = document.querySelector<HTMLElement>(
      '[aria-label="Board.Promotion.DialogLabel"]',
    )!;
    expect(dialog).not.toBeNull();
    await act(async () =>
      dialog.querySelectorAll<HTMLButtonElement>("button")[role === "queen" ? 0 : 2].click(),
    );
    const node = treeStore.getState().root.children[0].children[0];
    expect(makeUci(node.move!)).toBe(role === "queen" ? "a7a8q" : "a7a8r");
    expect(treeStore.getState().position).toEqual(role === "queen" ? [0, 0] : [0]);
    expect(storedPuzzles()[0].completion).toBe(role === "queen" ? "correct" : "incorrect");
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test.each(["resolve", "cancel", "error"] as const)(
  "first wrong c5 then d5 preserve elapsed time while metadata is pending and after %s",
  async (outcome) => {
    const completion = deferred<string[]>();
    mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    await act(async () => {
      atoms.set(trackPuzzleTimeAtom, true);
      atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(Date.now() - 1000));
    });
    await humanMove("c7", "c5");
    const firstTime = storedPuzzles()[0].timeSpent;
    expect(firstTime).toBe(1000);
    expect(storedPuzzles()[0].completion).toBe("incorrect");
    expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await humanMove("d7", "d5");
    expect(treeStore.getState().position).toEqual([0]);
    expect(treeStore.getState().root.children[0].children.map((node) => node.san)).toEqual([
      "c5",
      "d5",
    ]);
    expect(storedPuzzles()[0].timeSpent).toBe(firstTime);
    expect(storedPuzzles()[0].completion).toBe("incorrect");
    expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
    const before = treeStore.getState();
    const rows = storedHistoryBytes();
    mocks.playSound.mockClear();
    await act(async () => {
      if (outcome === "resolve") completion.resolve(["fork"]);
      else
        completion.reject(
          commandError(
            outcome === "cancel" ? "cancellation" : "database",
            "old wrong metadata failed",
          ),
        );
    });
    expect(treeStore.getState()).toBe(before);
    expect(storedHistoryBytes()).toBe(rows);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    expect(mocks.playSound).not.toHaveBeenCalled();
    await humanMove("c7", "c6");
    expect(storedPuzzles()[0].timeSpent).toBe(firstTime);
    expect(storedPuzzles()[0].completion).toBe("incorrect");
    expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
  },
);

test("previously incorrect reopened puzzles retain their first time across wrong inputs", async () => {
  const atoms = await renderPriorPuzzle(
    [puzzleRow({ completion: "incorrect", timeSpent: 4321 })],
    0,
    ["e4"],
  );
  await act(async () => atoms.set(puzzleTimerFamily("puzzles-test"), null));
  await humanMove("c7", "c5");
  await humanMove("d7", "d5");
  expect(storedPuzzles()[0].completion).toBe("incorrect");
  expect(storedPuzzles()[0].timeSpent).toBe(4321);
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
  expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("different puzzles each retain their own first wrong attempt", async () => {
  const oldCompletion = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(oldCompletion.promise);
  const atoms = await renderPriorPuzzle([puzzleRow(), puzzleB()], 0, ["e4"]);
  await act(async () =>
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(Date.now() - 1000)),
  );
  await humanMove("c7", "c5");
  const firstTime = storedPuzzles()[0].timeSpent;
  expect(firstTime).toBeGreaterThanOrEqual(1000);
  await selectIncomplete(0);
  await act(async () =>
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(Date.now() - 2000)),
  );
  await humanMove("e7", "e5");
  const secondTime = storedPuzzles()[1].timeSpent;
  expect(secondTime).toBeGreaterThanOrEqual(2000);
  await humanMove("c7", "c5");
  await act(async () => oldCompletion.resolve(["old fork"]));
  expect(storedPuzzles().map((puzzle) => puzzle.completion)).toEqual(["incorrect", "incorrect"]);
  expect(storedPuzzles().map((puzzle) => puzzle.timeSpent)).toEqual([firstTime, secondTime]);
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledTimes(2);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("a still-owned first wrong metadata failure reports once without losing elapsed time", async () => {
  const completion = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () =>
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(Date.now() - 1000)),
  );
  await humanMove("c7", "c5");
  const timeSpent = storedPuzzles()[0].timeSpent;
  await act(async () => completion.reject(commandError("database", "owned wrong metadata failed")));
  expect(storedPuzzles()[0].timeSpent).toBe(timeSpent);
  expect(storedPuzzles()[0].completion).toBe("incorrect");
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    title: "Common.Error",
    message: "Common.ConfirmationError.unexpected",
    color: "danger",
  });
  await humanMove("d7", "d5");
  expect(storedPuzzles()[0].timeSpent).toBe(timeSpent);
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
});

async function replaceCurrentPuzzle(row: Puzzle) {
  await act(async () => {
    treeStore.getState().transitionPuzzleSession((draft) => {
      draft.puzzleSession = {
        version: 1,
        attempts: [{ attemptId: crypto.randomUUID(), puzzle: row }],
        selectedAttemptId: null,
      };
      draft.puzzleSession.selectedAttemptId = draft.puzzleSession.attempts[0].attemptId;
    });
    treeStore.getState().setFen(row.fen);
    expect(
      treeStore.getState().makeMoves({ payload: [row.moves[0]], changeHeaders: false }).success,
    ).toBe(true);
  });
}

test.each(["history", "cached"] as const)(
  "database themes publish the saved fork filter across %s selection",
  async (selection) => {
    const themes = deferred<string[]>();
    mocks.getPuzzleThemes.mockReturnValue(themes.promise);
    const atoms = await renderPriorPuzzle([puzzleRow(), puzzleB()], 0, ["e4"]);
    await act(async () => {
      atoms.set(puzzleThemeAtom, "fork");
      atoms.set(jumpToNextPuzzleAtom, selection === "cached");
    });
    if (selection === "history") await selectIncomplete(1);
    else await humanMove("e7", "e5");
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
    expect(treeStore.getState().currentNode().san).toBe("Nf3");
    await act(async () => themes.resolve(["fork"]));
    expect(mocks.getPuzzleThemes).toHaveBeenCalledOnce();
    expect(atoms.get(puzzleThemeAtom)).toBe("fork");
    await newPuzzle();
    expect(mocks.getPuzzle).toHaveBeenCalledWith(
      selectedDb,
      expect.any(Number),
      expect.any(Number),
      "fork",
      "pooled",
      null,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test.each(["resolve", "cancel", "error"] as const)(
  "puzzle B survives A completion %s with the same FEN and id",
  async (outcome) => {
    const completion = deferred<string[]>();
    mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
    const atoms = await renderPriorPuzzle([puzzleRow(), puzzleB()], 0, ["e4"]);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
    await humanMove("e7", "e5");
    expect(storedPuzzles()[0].completion).toBe("correct");
    await selectIncomplete(0);
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
    const before = treeStore.getState();
    const rows = storedHistoryBytes();
    const timer = atoms.get(puzzleTimerFamily("puzzles-test"));
    mocks.playSound.mockClear();
    await act(async () => {
      if (outcome === "resolve") completion.resolve(["fork"]);
      else
        completion.reject(
          commandError(outcome === "cancel" ? "cancellation" : "database", "old completion failed"),
        );
    });
    expect(treeStore.getState()).toBe(before);
    expect(storedHistoryBytes()).toBe(rows);
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
    expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBe(timer);
    expect(storedPuzzles()[1].completion).toBe("incomplete");
    expect(mocks.board?.movable?.color).toBe("black");
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    await humanMove("e7", "e5");
    expect(storedPuzzles()[1].completion).toBe("incorrect");
    expect(mocks.getThemesForPuzzle).toHaveBeenCalledTimes(2);
    await humanMove("c7", "c5");
    expect(mocks.getThemesForPuzzle).toHaveBeenCalledTimes(2);
  },
);

test.each(["position", "tree", "unmount"] as const)(
  "a final completion cannot continue after %s replacement",
  async (replacement) => {
    const completion = deferred<string[]>();
    mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
    await humanMove("e7", "e5");
    await act(async () => {
      if (replacement === "position")
        treeStore.getState().goToMove([...treeStore.getState().position]);
      else if (replacement === "tree") treeStore.getState().reset();
      else root.unmount();
    });
    const before = treeStore.getState();
    const rows = storedHistoryBytes();
    mocks.playSound.mockClear();
    await act(async () => completion.resolve(["fork"]));
    expect(treeStore.getState()).toBe(before);
    expect(storedHistoryBytes()).toBe(rows);
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    expect(mocks.getPuzzle).not.toHaveBeenCalled();
  },
);

test("a stale wrong completion preserves the recorded first attempt after tree replacement", async () => {
  const completion = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await humanMove("c7", "c5");
  expect(storedPuzzles()[0].completion).toBe("incorrect");
  await act(async () => {
    treeStore.getState().setFen(INITIAL_FEN);
    treeStore.getState().makeMove({ payload: "e4" });
  });
  const before = treeStore.getState();
  const rows = storedHistoryBytes();
  const timeSpent = storedPuzzles()[0].timeSpent;
  mocks.playSound.mockClear();
  await act(async () => completion.resolve(["fork"]));
  expect(treeStore.getState()).toBe(before);
  expect(storedHistoryBytes()).toBe(rows);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  expect(mocks.playSound).not.toHaveBeenCalled();
  await humanMove("c7", "c5");
  expect(storedPuzzles()[0].completion).toBe("incorrect");
  expect(storedPuzzles()[0].timeSpent).toBe(timeSpent);
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
});

test.each(["resolve", "cancel"] as const)(
  "a stale correct continuation cannot restart replacement puzzle timing after %s",
  async (outcome) => {
    const completion = deferred<string[]>();
    mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
    await humanMove("e7", "e5");
    expect(treeStore.getState().currentNode().san).toBe("e5");
    const committed = treeStore.getState();
    await replaceCurrentPuzzle(puzzleB());
    expect(treeStore.getState()).not.toBe(committed);
    expect(treeStore.getState().currentNode().san).toBe("Nf3");
    await humanMove("e7", "e5");
    expect(storedPuzzles()[0].completion).toBe("incorrect");
    const timeSpent = storedPuzzles()[0].timeSpent;
    await act(async () =>
      atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(Date.now() - 100)),
    );
    const timer = atoms.get(puzzleTimerFamily("puzzles-test"));
    const before = treeStore.getState();
    const rows = storedHistoryBytes();
    mocks.playSound.mockClear();
    await act(async () => {
      if (outcome === "resolve") completion.resolve(["mate"]);
      else completion.reject(commandError("cancellation", "old completion cancelled"));
    });
    expect(treeStore.getState()).toBe(before);
    expect(storedHistoryBytes()).toBe(rows);
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    await humanMove("c7", "c5");
    expect(storedPuzzles()[0].completion).toBe("incorrect");
    expect(storedPuzzles()[0].timeSpent).toBe(timeSpent);
    expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBe(timer);
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(0);
  },
);

test("a captured old-board human callback cannot commit to the replacement puzzle", async () => {
  const atoms = await renderPriorPuzzle([puzzleRow(), puzzleB()], 0, ["e4"]);
  const after = mocks.board!.movable!.events!.after!;
  await selectIncomplete(1);
  const before = treeStore.getState();
  const rows = storedHistoryBytes();
  const timer = atoms.get(puzzleTimerFamily("puzzles-test"));
  mocks.playSound.mockClear();
  await act(async () => after("e7", "e5", { premove: false }));
  expect(treeStore.getState()).toBe(before);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(storedHistoryBytes()).toBe(rows);
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBe(timer);
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
  expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
  expect(mocks.playSound).not.toHaveBeenCalled();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each(["resolve", "error"] as const)(
  "still-owned final completion %s keeps the move committed while metadata is pending",
  async (outcome) => {
    const completion = deferred<string[]>();
    mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
    const before = treeStore.getState();
    await humanMove("e7", "e5");
    expect(treeStore.getState()).not.toBe(before);
    expect(treeStore.getState().position).toEqual([0, 0]);
    expect(treeStore.getState().currentNode().san).toBe("e5");
    expect(treeStore.getState().headers).toEqual(before.headers);
    expect(storedPuzzles()[0].completion).toBe("correct");
    expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
    expect(mocks.playSound).toHaveBeenCalledOnce();
    const committed = treeStore.getState();
    await act(async () => {
      if (outcome === "resolve") completion.resolve(["fork"]);
      else completion.reject(commandError("database", "owned metadata failed"));
    });
    expect(treeStore.getState().position).toEqual([0, 0]);
    expect(treeStore.getState().root).toEqual(committed.root);
    expect(treeStore.getState().currentNode().san).toBe("e5");
    expect(storedPuzzles()[0].completion).toBe("correct");
    expect(mocks.playSound).toHaveBeenCalledOnce();
    expect(mocks.notificationShow.mock.calls).toEqual(
      outcome === "error"
        ? [
            [
              {
                title: "Common.Error",
                message: "Common.ConfirmationError.unexpected",
                color: "danger",
              },
            ],
          ]
        : [],
    );
  },
);

test("theme completion reports structured cancellation with a noncanonical message", async () => {
  const completion = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await humanMove("e7", "e5");
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();

  await act(async () => completion.reject(commandError("cancellation", "Analysis cancelled")));

  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    title: "Common.Error",
    message: "Analysis cancelled",
    color: "danger",
  });
});

test("theme completion stays silent for the exact Cancellation message", async () => {
  const completion = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await humanMove("e7", "e5");
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();

  await act(async () => completion.reject(new Error("Cancellation")));

  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("theme completion reports the puzzle-domain missing-root message", async () => {
  const completion = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await humanMove("e7", "e5");
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();

  await act(async () =>
    completion.reject(
      new TauriCommandError({
        tag: "backend-error",
        category: "io",
        message: "raw missing root diagnostic",
        rootFailure: "missing",
      }),
    ),
  );

  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    title: "Common.Error",
    message: "Puzzle.LoadError.RootMissing",
    color: "danger",
  });
});

test.each([
  ["position", "resolve"],
  ["tree", "resolve"],
  ["position", "error"],
  ["tree", "error"],
] as const)(
  "stale immediate advance after %s replacement has quiet query %s",
  async (replacement, outcome) => {
    const query = deferred<NativePuzzle>();
    mocks.getPuzzle.mockReturnValueOnce(query.promise);
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, true));
    const original = treeStore.getState();
    await humanMove("e7", "e5");
    expect(mocks.getPuzzle).toHaveBeenCalledOnce();
    expect(treeStore.getState()).not.toBe(original);
    expect(treeStore.getState().currentNode().san).toBe("e5");
    expect(mocks.playSound).toHaveBeenCalledOnce();
    mocks.playSound.mockClear();
    await act(async () => {
      if (replacement === "position")
        treeStore.getState().goToMove([...treeStore.getState().position]);
      else treeStore.getState().setFen(INITIAL_FEN);
    });
    const before = treeStore.getState();
    const rows = storedHistoryBytes();
    const timer = atoms.get(puzzleTimerFamily("puzzles-test"));
    await act(async () => {
      if (outcome === "resolve") query.resolve({ ...puzzleB(), moves: "g1f3 d7d5" });
      else query.reject(commandError("database", "stale advance failed"));
    });
    expect(treeStore.getState()).toBe(before);
    expect(storedHistoryBytes()).toBe(rows);
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(0);
    expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBe(timer);
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test("an earlier accepted mate stops timing and immediately advances through the terminal branch", async () => {
  const moves = ["h7h8", "g5e5", "h8h7", "e5h5"];
  expect(validateMoveSequence(mateFen, moves).success).toBe(true);
  sessionStorage.setItem("puzzles-test-puzzles", JSON.stringify([puzzleB()]));
  mocks.getPuzzle.mockResolvedValue({ ...puzzleRow(), fen: mateFen, moves: moves.join(" ") });
  const completion = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
  const atoms = await renderPuzzles({ trackTime: true });
  await act(async () => atoms.set(jumpToNextPuzzleAtom, true));
  await newPuzzle();
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
  mocks.playSound.mockClear();
  await humanMove("g5", "h5");
  expect(treeStore.getState().currentNode().san).toBe("Qh5#");
  expect(treeStore.getState().currentNode().children).toEqual([]);
  expect(storedPuzzles()[1].completion).toBe("correct");
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
  expect(mocks.playSound).toHaveBeenCalledOnce();
  await act(async () => completion.resolve(["mate"]));
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(0);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(storedPuzzles()[1].completion).toBe("correct");
  expect(storedPuzzles()[1].themes).toEqual(["mate"]);
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).not.toBeNull();
  expect(mocks.playSound).toHaveBeenCalledTimes(2);
  expect(mocks.getPuzzle).toHaveBeenCalledOnce();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each(["resolve", "error"] as const)(
  "a stale immediate advance query cannot publish or notify after remount %s",
  async (outcome) => {
    const query = deferred<NativePuzzle>();
    mocks.getPuzzle.mockReturnValueOnce(query.promise);
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, true));
    await humanMove("e7", "e5");
    const oldStore = treeStore;
    const oldCommitted = oldStore.getState();
    expect(oldCommitted.currentNode().san).toBe("e5");
    await act(async () => root.unmount());
    root = createRoot(host);
    closeTreeStore("puzzles-test");
    tabStorage.remove("puzzles-test");
    sessionStorage.setItem("puzzles-test-puzzles", JSON.stringify([puzzleB()]));
    const replacementAtoms = await renderPuzzles();
    await act(async () => {
      expect(treeStore.getState().makeMoves({ payload: ["g1f3"] }).success).toBe(true);
      replacementAtoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(Date.now() - 1000));
    });
    expect(treeStore).not.toBe(oldStore);
    const before = treeStore.getState();
    const rows = storedHistoryBytes();
    const timer = replacementAtoms.get(puzzleTimerFamily("puzzles-test"));
    mocks.playSound.mockClear();
    await act(async () => {
      if (outcome === "resolve") query.resolve({ ...puzzleRow(), moves: "e2e4 e7e5" });
      else query.reject(commandError("database", "old advance failed after remount"));
    });
    expect(oldStore.getState()).toBe(oldCommitted);
    expect(treeStore.getState()).toBe(before);
    expect(storedHistoryBytes()).toBe(rows);
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(0);
    expect(replacementAtoms.get(puzzleTimerFamily("puzzles-test"))).toBe(timer);
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    await humanMove("e7", "e5");
    expect(storedPuzzles()[0].completion).toBe("incorrect");
    expect(replacementAtoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
    expect(storedPuzzles()[0].timeSpent).toBeGreaterThanOrEqual(1000);
  },
);

test.each([false, true])(
  "an earlier accepted mate retains incorrect classification with immediate advance %s",
  async (advance) => {
    const moves = ["h7h8", "g5e5", "h8h7", "e5h5"];
    expect(validateMoveSequence(mateFen, moves).success).toBe(true);
    const failed = puzzleRow({ fen: mateFen, moves, completion: "incorrect", timeSpent: 4321 });
    sessionStorage.setItem("puzzles-test-puzzles", JSON.stringify([failed, puzzleB()]));
    const atoms = await renderPuzzles({ initial: defaultTree(mateFen) });
    await act(async () => {
      atoms.set(jumpToNextPuzzleAtom, advance);
      treeStore.getState().makeMove({ payload: "Kh8", changeHeaders: false });
    });
    expect(treeStore.getState().currentNode().san).toBe("Kh8");
    const headers = treeStore.getState().headers;
    const changes: string[] = [];
    const unsubscribe = treeStore.subscribe((state) => changes.push(state.currentNode().san!));
    mocks.playSound.mockClear();
    try {
      await humanMove("g5", "h5");
    } finally {
      unsubscribe();
    }
    expect(changes[0]).toBe("Qh5#");
    expect(storedPuzzles()[0].completion).toBe("incorrect");
    expect(storedPuzzles()[0].timeSpent).toBe(4321);
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(advance ? 1 : 0);
    expect(treeStore.getState().currentNode().san).toBe(advance ? "Nf3" : "Qh5#");
    expect(treeStore.getState().headers.result).toBe(headers.result);
    expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
    expect(mocks.playSound).toHaveBeenCalledTimes(advance ? 2 : 1);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

const mateFen = "8/5K1k/8/6Q1/8/8/8/8 b - - 0 1";
test("a still-owned human move installs the normal stored reply through the actual parent", async () => {
  const atoms = await renderPriorPuzzle(
    [puzzleRow({ moves: ["e2e4", "e7e5", "g1f3", "b8c6"] })],
    0,
    ["e4"],
  );
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await humanMove("e7", "e5");
  expect(treeStore.getState().position).toEqual([0, 0, 0]);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(storedPuzzles()[0].completion).toBe("incomplete");
  expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
  expect(mocks.playSound).toHaveBeenCalledOnce();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

async function renderPausedReply() {
  const atoms = await renderPriorPuzzle(
    [puzzleRow({ moves: ["e2e4", "e7e5", "g1f3", "b8c6"] })],
    0,
    ["e4"],
  );
  await act(async () => {
    atoms.set(jumpToNextPuzzleAtom, false);
    atoms.set(replyPaceAtom, "normal");
  });
  vi.useFakeTimers();
  return atoms;
}

/** The reply's own timers, told apart from sound and storage timers by their delay. */
function watchReplyTimers(delay = 700) {
  const set = vi.spyOn(globalThis, "setTimeout");
  const clear = vi.spyOn(globalThis, "clearTimeout");
  const scheduled = () =>
    set.mock.calls.flatMap((call, index) =>
      call[1] === delay ? [set.mock.results[index]!.value as unknown] : [],
    );
  return {
    scheduled: () => scheduled().length,
    cancelled: () => scheduled().filter((id) => clear.mock.calls.some(([c]) => c === id)).length,
  };
}

test("at Normal reply speed the move stands 0.7 s before the reply and the board takes no move meanwhile", async () => {
  await renderPausedReply();
  const timers = watchReplyTimers();
  await humanMove("e7", "e5");
  expect(timers.scheduled()).toBe(1);
  expect(treeStore.getState().currentNode().san).toBe("e5");
  expect(mocks.board!.movable!.color).toBeUndefined();
  // The next stored move is the opponent's, so there is no hint to give yet.
  expect(hintButton().disabled).toBe(true);
  await act(async () => vi.advanceTimersByTime(699));
  expect(treeStore.getState().currentNode().san).toBe("e5");
  await act(async () => vi.advanceTimersByTime(1));
  expect(treeStore.getState().position).toEqual([0, 0, 0]);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(mocks.board!.movable!.color).toBe("black");
  expect(hintButton().disabled).toBe(false);
  expect(storedPuzzles()[0].completion).toBe("incomplete");
  // Stepping back to a position whose reply already stands schedules nothing.
  await act(async () => treeStore.getState().goToMove([0, 0]));
  expect(timers.scheduled()).toBe(1);
  await act(async () => treeStore.getState().goToMove([0, 0, 0]));
  await humanMove("b8", "c6");
  expect(treeStore.getState().currentNode().san).toBe("Nc6");
  expect(storedPuzzles()[0].completion).toBe("correct");
  expect(timers.scheduled()).toBe(1);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("stepping back during the pause drops the reply and coming back plays it after a new pause", async () => {
  await renderPausedReply();
  const timers = watchReplyTimers();
  await humanMove("e7", "e5");
  expect(timers.scheduled()).toBe(1);
  await act(async () => treeStore.getState().goToPrevious());
  expect(timers.cancelled()).toBe(1);
  await act(async () => vi.advanceTimersByTime(1500));
  expect(treeStore.getState().position).toEqual([0]);
  expect(getNodeAtPath(treeStore.getState().root, [0, 0]).children).toHaveLength(0);
  await act(async () => treeStore.getState().goToMove([0, 0]));
  await act(async () => vi.advanceTimersByTime(699));
  expect(treeStore.getState().currentNode().san).toBe("e5");
  await act(async () => vi.advanceTimersByTime(1));
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
});

test("a puzzle closed during the pause never receives its reply", async () => {
  await renderPausedReply();
  const timers = watchReplyTimers();
  await humanMove("e7", "e5");
  await act(async () => root.unmount());
  root = createRoot(host);
  expect(timers.cancelled()).toBe(1);
  await act(async () => vi.advanceTimersByTime(1500));
  expect(getNodeAtPath(treeStore.getState().root, [0, 0]).children).toHaveLength(0);
});

test("after a wrong move the next correct move still waits for its reply", async () => {
  await renderPausedReply();
  await humanMove("d7", "d5");
  expect(storedPuzzles()[0].completion).toBe("incorrect");
  expect(treeStore.getState().position).toEqual([0]);
  const timers = watchReplyTimers();
  await humanMove("e7", "e5");
  expect(timers.scheduled()).toBe(1);
  expect(treeStore.getState().currentNode().san).toBe("e5");
  await act(async () => vi.advanceTimersByTime(700));
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
});

test("a Slow speed stored earlier, as in the Endgames tab, waits 1.5 s", async () => {
  localStorage.setItem("endgame-reply-pace", JSON.stringify("slow"));
  const atoms = await renderPriorPuzzle(
    [puzzleRow({ moves: ["e2e4", "e7e5", "g1f3", "b8c6"] })],
    0,
    ["e4"],
    selectedDb,
    "stored",
  );
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  vi.useFakeTimers();
  const timers = watchReplyTimers(1500);
  await humanMove("e7", "e5");
  expect(timers.scheduled()).toBe(1);
  await act(async () => vi.advanceTimersByTime(1499));
  expect(treeStore.getState().currentNode().san).toBe("e5");
  await act(async () => vi.advanceTimersByTime(1));
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
});

test("a new puzzle during the pause never receives the old reply", async () => {
  await renderPausedReply();
  await humanMove("e7", "e5");
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click();
  });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  const replaced = treeStore.getState();
  expect(getBoardState(replaced.root.fen)).toBe(getBoardState("8/8/8/8/8/8/8/K6k w - - 0 1"));
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(treeStore.getState()).toBe(replaced);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("View Solution during the pause plays the line once, without a second reply", async () => {
  const atoms = await loadPlaybackPuzzle("e2e4 e7e5 g1f3 b8c6");
  await act(async () => atoms.set(replyPaceAtom, "normal"));
  vi.useFakeTimers();
  await humanMove("e7", "e5");
  await act(async () => solutionButton().click());
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  const state = treeStore.getState();
  expect(getNodeAtPath(state.root, [0, 0]).children).toHaveLength(1);
  expect(getNodeAtPath(state.root, [0, 0, 0]).san).toBe("Nf3");
  expect(getNodeAtPath(state.root, [0, 0, 0]).children).toHaveLength(1);
  expect(getNodeAtPath(state.root, [0, 0, 0, 0]).san).toBe("Nc6");
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("the opening move a puzzle loads with is never played as a reply", async () => {
  await renderPausedReply();
  const timers = watchReplyTimers();
  await act(async () => treeStore.getState().setFen(INITIAL_FEN));
  expect(timers.scheduled()).toBe(0);
  await act(async () => vi.advanceTimersByTime(1500));
  expect(treeStore.getState().root.children).toHaveLength(0);
});

test("still-owned immediate advance keeps the final move visible until admitting a fetched successor", async () => {
  const query = deferred<NativePuzzle>();
  mocks.getPuzzle.mockReturnValueOnce(query.promise);
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, true));
  const before = treeStore.getState();
  await humanMove("e7", "e5");
  expect(treeStore.getState()).not.toBe(before);
  expect(treeStore.getState().position).toEqual([0, 0]);
  expect(treeStore.getState().currentNode().san).toBe("e5");
  expect(storedPuzzles()[0].completion).toBe("correct");
  expect(mocks.playSound).toHaveBeenCalledOnce();
  await act(async () => query.resolve({ ...puzzleB(), moves: "g1f3 d7d5" }));
  expect(storedPuzzles()).toHaveLength(2);
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
  expect(treeStore.getState().position).toEqual([0]);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(treeStore.getState().root.children[0].children).toEqual([]);
  expect(mocks.playSound).toHaveBeenCalledTimes(2);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each([
  ["final alternative", ["h7h8", "g5g7"], "correct"],
  ["earlier alternative", ["h7h8", "g5e5", "h8h7", "e5h5"], "correct"],
] as const)(
  "accepted %s mate installs Qh5# without a synthetic reply",
  async (_name, moves, completion) => {
    expect(validateMoveSequence(mateFen, [...moves]).success).toBe(true);
    mocks.getPuzzle.mockResolvedValue({ ...puzzleRow(), fen: mateFen, moves: moves.join(" ") });
    const atoms = await renderPuzzles();
    await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
    await newPuzzle();
    expect(treeStore.getState().currentNode().san).toBe("Kh8");
    mocks.playSound.mockClear();
    const completionQuery = deferred<string[]>();
    mocks.getThemesForPuzzle.mockReturnValueOnce(completionQuery.promise);
    await act(async () =>
      atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(Date.now() - 1000)),
    );
    await humanMove("g5", "h5");
    const state = treeStore.getState();
    expect(state.position).toEqual([0, 0]);
    expect(state.currentNode().san).toBe("Qh5#");
    expect(makeUci(state.currentNode().move!)).toBe("g5h5");
    expect(state.currentNode().children).toEqual([]);
    const [pos] = positionFromFen(state.currentNode().fen);
    expect(pos?.board.get(parseSquare("h5")!)).toEqual({
      role: "queen",
      color: "white",
      promoted: false,
    });
    expect(pos?.isCheckmate()).toBe(true);
    expect(storedPuzzles()[0].completion).toBe(completion);
    expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
    expect(storedPuzzles()[0].timeSpent).toBeGreaterThanOrEqual(1000);
    expect(mocks.getThemesForPuzzle).toHaveBeenCalledTimes(completion === "correct" ? 1 : 0);
    expect(mocks.playSound).toHaveBeenCalledOnce();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    expect(state.headers.result).toBe("*");
    expect(mocks.board?.movable?.color).toBeUndefined();
    expect(mocks.board?.movable?.dests?.size).toBe(0);
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(0);
    expect(mocks.getPuzzle).toHaveBeenCalledOnce();
    await act(async () => completionQuery.resolve(["mate"]));
    expect(treeStore.getState().root).toEqual(state.root);
    expect(treeStore.getState().position).toEqual(state.position);
    expect(storedPuzzles()[0].themes).toEqual(["mate"]);
    tabStorage.flush();
    const saved = deserializeStorageValue<{ state: TreeState }>(
      sessionStorage.getItem("puzzles-test")!,
    )!.state;
    const selectedIdentity = saved.puzzleSession!.selectedAttemptId;
    const firstResult = { ...saved.puzzleSession!.attempts[0].puzzle };
    await act(async () => root.unmount());
    closeTreeStore("puzzles-test");
    root = createRoot(host);
    const reopenedAtoms = await renderPuzzles({ trackTime: true });
    const reopened = treeStore.getState();
    expect(reopened.puzzleSession!.selectedAttemptId).toBe(selectedIdentity);
    expect(selectedPuzzleIndex(reopened.puzzleSession)).toBe(0);
    expect(reopened.root).toEqual(saved.root);
    expect(reopened.position).toEqual(saved.position);
    expect(reopened.currentNode().san).toBe("Qh5#");
    expect(positionFromFen(reopened.currentNode().fen)[0]?.isCheckmate()).toBe(true);
    expect(getPuzzleProgress(firstResult, reopened.root, reopened.position).nextMove).toBeNull();
    expect(reopened.puzzleSession!.attempts[0].puzzle).toEqual(firstResult);
    expect(reopenedAtoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
    expect(mocks.board?.fen).toBe(reopened.currentNode().fen);
    expect(mocks.board?.movable?.color).toBeUndefined();
    await humanMove("h8", "h7");
    expect(treeStore.getState()).toBe(reopened);
    expect(storedPuzzles()[0]).toEqual(firstResult);
  },
);

async function loadPlaybackPuzzle(moves = "e2e4 e7e5 g1f3", fen = INITIAL_FEN) {
  const initialCount = storedPuzzles().length;
  mocks.getPuzzle.mockResolvedValue({
    id: 10,
    fen,
    moves,
    rating: 1200,
    rating_deviation: 50,
    popularity: 1,
    nb_plays: 1,
  });
  const atoms = await renderPuzzles();
  await act(async () => atoms.set(trackPuzzleTimeAtom, false));
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click();
  });
  expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-count")).toBe(
    String(initialCount + 1),
  );
  return atoms;
}

test.each([
  ["promoteToMainline", "replay"],
  ["promoteVariation", "replay"],
  ["promoteToMainline", "current branch"],
  ["promoteVariation", "current branch"],
] as const)("reordered solution remains usable after %s at %s", async (promotion, navigation) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10000);
  const atoms = await loadPlaybackPuzzle("e2e4 e7e5 g1f3 b8c6");
  await act(async () => {
    atoms.set(jumpToNextPuzzleAtom, false);
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
  });
  await humanMove("c7", "c5");
  const firstAttempt = storedPuzzles()[0];
  expect(firstAttempt.completion).toBe("incorrect");
  expect(firstAttempt.timeSpent).toBe(1000);
  const wrongBranch = treeStore.getState().root.children[0].children[0];
  expect(wrongBranch.san).toBe("c5");
  await humanMove("e7", "e5");
  expect(treeStore.getState().position).toEqual([0, 0, 0]);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  const headers = treeStore.getState().headers;
  await act(async () => treeStore.getState()[promotion]([0, 1]));
  expect(treeStore.getState().position).toEqual([0, 1, 0]);
  if (navigation === "replay") {
    await act(async () => treeStore.getState().goToMove([0]));
  }
  expect(mocks.board?.movable?.color).toBe("black");
  if (navigation === "replay") await humanMove("e7", "e5");
  expect(treeStore.getState().position).toEqual([0, 1, 0]);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(mocks.board?.movable?.color).toBe("black");
  expect(hintButton().disabled).toBe(false);
  await act(async () => hintButton().click());
  expect(treeStore.getState().currentNode().shapes).toEqual([
    { orig: "b8", dest: undefined, brush: "green" },
  ]);
  vi.setSystemTime(15000);
  await humanMove("b8", "c6");
  const state = treeStore.getState();
  expect(state.position).toEqual([0, 1, 0, 0]);
  expect(state.currentNode().san).toBe("Nc6");
  expect(state.root.children[0].children.map((node) => node.san)).toEqual(["c5", "e5"]);
  expect(state.root.children[0].children[0]).toEqual(wrongBranch);
  expect(state.headers).toEqual(headers);
  expect(state.headers.result).toBe("*");
  expect(storedPuzzles()[0]).toEqual(firstAttempt);
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(0);
  expect(hintButton().disabled).toBe(true);
  expect(mocks.board?.movable?.color).toBe("white");
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each(["earlier solution", "wrong branch", "invalid path"] as const)(
  "reordered %s cursor blocks play while preserving only matched hints",
  async (mode) => {
    await loadPlaybackPuzzle("e2e4 e7e5 g1f3 b8c6");
    await humanMove("c7", "c5");
    await humanMove("e7", "e5");
    await act(async () => {
      treeStore.getState().promoteToMainline([0, 1]);
      treeStore
        .getState()
        .goToMove(
          mode === "earlier solution" ? [0, 1] : mode === "wrong branch" ? [0, 0] : [0, 99],
        );
    });
    const before = treeStore.getState();
    const progress = getPuzzleProgress(storedPuzzles()[0], before.root, before.position);
    expect(progress.step).toBe(mode === "earlier solution" ? 2 : null);
    expect(progress.atFrontier).toBe(false);
    expect(mocks.board?.movable?.color).toBeUndefined();
    expect(hintButton().disabled).toBe(mode !== "earlier solution");
    mocks.playSound.mockClear();
    await humanMove("g1", "f3");
    expect(treeStore.getState()).toBe(before);
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    await act(async () => hintButton().click());
    expect(treeStore.getState().currentNode().shapes).toEqual(
      mode === "earlier solution" ? [{ orig: "g1", dest: undefined, brush: "green" }] : [],
    );
  },
);

test("a terminal alternate mate offers no hint or bogus shape", async () => {
  const atoms = await loadPlaybackPuzzle("h7h8 g5g7", mateFen);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await humanMove("g5", "h5");
  expect(treeStore.getState().currentNode().san).toBe("Qh5#");
  const before = treeStore.getState();
  const rows = storedHistoryBytes();
  expect(hintButton().disabled).toBe(true);
  await act(async () => hintButton().click());
  expect(treeStore.getState()).toBe(before);
  expect(treeStore.getState().currentNode().shapes).toEqual([]);
  expect(storedHistoryBytes()).toBe(rows);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("puzzle drawings stay editable through progressive hints", async () => {
  await loadPlaybackPuzzle();
  const marks: DrawShape[] = [
    { orig: "c4", brush: "green" },
    { orig: "d4", brush: "green" },
    { orig: "a3", dest: "a5", brush: "green" },
  ];
  expect(mocks.board?.drawable?.onChange).toEqual(expect.any(Function));
  await act(async () => mocks.board!.drawable!.onChange!(marks));
  expect(treeStore.getState().currentNode().shapes).toEqual(marks);
  for (const hint of [
    [{ orig: "e7", dest: undefined, brush: "green" }],
    [{ orig: "e7", dest: "e5", brush: "green" }],
    [],
  ]) {
    await act(async () => hintButton().click());
    expect(mocks.board?.drawable?.shapes).toEqual([...marks, ...hint]);
    expect(mocks.board?.drawable?.autoShapes).toEqual([]);
    expect(treeStore.getState().currentNode().shapes).toEqual([...marks, ...hint]);
  }
  // Chessground reports its complete remaining editable layer when toggling or clearing.
  await act(async () => mocks.board!.drawable!.onChange!(marks.slice(1)));
  expect(treeStore.getState().currentNode().shapes).toEqual(marks.slice(1));
  expect(mocks.board?.drawable?.shapes).toEqual(marks.slice(1));
  await act(async () => mocks.board!.drawable!.onChange!([]));
  expect(treeStore.getState().currentNode().shapes).toEqual([]);
  expect(mocks.board?.drawable?.shapes).toEqual([]);
});

test("the second Nf3 occurrence hints d7-d5 from the live cursor with progressive shapes", async () => {
  const moves = "e2e4 g8f6 g1f3 f6g8 f3g1 g8f6 g1f3 d7d5";
  expect(validateMoveSequence(INITIAL_FEN, moves.split(" ")).success).toBe(true);
  await loadPlaybackPuzzle(moves);
  await act(async () => {
    expect(
      treeStore.getState().makeMoves({ payload: moves.split(" ").slice(1), changeHeaders: false })
        .success,
    ).toBe(true);
    treeStore.getState().goToMove([0, 0, 0]);
  });
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(hintButton().disabled).toBe(false);
  await act(async () => {
    treeStore.getState().goToMove([0, 0, 0, 0, 0, 0, 0]);
    hintButton().click();
  });
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(treeStore.getState().currentNode().shapes).toEqual([
    { orig: "d7", dest: undefined, brush: "green" },
  ]);
  await act(async () => hintButton().click());
  expect(treeStore.getState().currentNode().shapes).toEqual([
    { orig: "d7", dest: "d5", brush: "green" },
  ]);
  await act(async () => hintButton().click());
  expect(treeStore.getState().currentNode().shapes).toEqual([]);
  expect(mocks.board?.movable?.color).toBeUndefined();
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("hints use relative progress at a Black-to-move nonstandard initial ply", async () => {
  const atoms = await loadPlaybackPuzzle("e7e5 g1f3", blackPuzzleFen);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  expect(treeStore.getState().root.halfMoves).toBe(45);
  expect(treeStore.getState().currentNode().halfMoves).toBe(46);
  expect(mocks.board?.movable?.color).toBe("white");
  expect(hintButton().disabled).toBe(false);
  await act(async () => hintButton().click());
  expect(treeStore.getState().currentNode().shapes).toEqual([
    { orig: "g1", dest: undefined, brush: "green" },
  ]);
  await act(async () => hintButton().click());
  expect(treeStore.getState().currentNode().shapes).toEqual([
    { orig: "g1", dest: "f3", brush: "green" },
  ]);
  await humanMove("g1", "f3");
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(storedPuzzles()[0].completion).toBe("incorrect");
  expect(hintButton().disabled).toBe(true);
});

test("root and no-last-move positions offer no continuation hint", async () => {
  await loadPlaybackPuzzle();
  await act(async () => treeStore.getState().goToMove([]));
  const before = treeStore.getState();
  expect(before.currentNode().move).toBeNull();
  expect(hintButton().disabled).toBe(true);
  await act(async () => hintButton().click());
  expect(treeStore.getState()).toBe(before);
  expect(storedPuzzles()[0].completion).toBe("incomplete");
  expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
});

test.each(["earlier", "variation", "prefix mismatch", "root mismatch"] as const)(
  "puzzle play remains frontier-only at %s and unmatched cursors offer no hint",
  async (mode) => {
    await loadPlaybackPuzzle();
    await act(async () => {
      treeStore.getState().makeMoves({ payload: ["e7e5", "g1f3"], changeHeaders: false });
      if (mode === "earlier") treeStore.getState().goToMove([0]);
      else if (mode === "variation") {
        treeStore.getState().goToMove([0]);
        treeStore.getState().makeMove({ payload: "c5" });
      } else if (mode === "prefix mismatch") {
        treeStore.getState().setFen(INITIAL_FEN);
        treeStore.getState().makeMove({ payload: "d4" });
      } else {
        treeStore.getState().setFen(blackPuzzleFen);
        treeStore.getState().makeMove({ payload: "e5" });
      }
    });
    const before = treeStore.getState();
    expect(mocks.board?.movable?.color).toBeUndefined();
    expect(hintButton().disabled).toBe(mode !== "earlier");
    mocks.playSound.mockClear();
    await humanMove(
      mode === "variation" || mode === "root mismatch" ? "g1" : "e7",
      mode === "variation" || mode === "root mismatch" ? "f3" : "e6",
    );
    expect(treeStore.getState()).toBe(before);
    expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test("atomic pair rejection reports a malformed live suffix through the real store result", async () => {
  await loadPlaybackPuzzle("e2e4 e7e5 g1f3");
  expect(validateMoveSequence(INITIAL_FEN, ["e2e4", "e7e5", "g1f3"]).success).toBe(true);
  await act(async () => {
    const state = treeStore.getState();
    treeStore.getState().setState({
      ...state,
      root: {
        ...state.root,
        children: [
          {
            ...state.root.children[0],
            fen: "rnbqkbnr/pppppppp/8/8/4P3/7N/PPPP1PPP/RNBQKB1R b KQkq - 1 1",
          },
        ],
      },
    });
  });
  expect(mocks.board?.movable?.color).toBe("black");
  const before = treeStore.getState();
  const rows = storedHistoryBytes();
  mocks.playSound.mockClear();
  await humanMove("e7", "e5");
  expect(treeStore.getState()).toBe(before);
  expect(storedHistoryBytes()).toBe(rows);
  expect(mocks.playSound).not.toHaveBeenCalled();
  expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
  expect(mocks.getPuzzle).toHaveBeenCalledOnce();
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    title: "Common.Error",
    message: "MoveInput.InvalidMove (2)",
    color: "danger",
  });
});

test("Previous during solution playback preserves e4 and prevents a wrong promoted mainline", async () => {
  await loadPlaybackPuzzle("e2e4 e7e5 g1f3 b8c6");
  vi.useFakeTimers();
  await act(async () => solutionButton().click());
  const committed = treeStore.getState();
  expect(committed.currentNode().san).toBe("e4");
  await act(async () => previousButton().click());
  const navigated = treeStore.getState();
  expect(navigated).not.toBe(committed);
  expect(navigated.position).not.toBe(committed.position);
  expect(navigated.position).toEqual([]);
  mocks.playSound.mockClear();
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(treeStore.getState()).toBe(navigated);
  expect(treeStore.getState().root.children.map((node) => node.san)).toEqual(["e4"]);
  expect(treeStore.getState().root.children[0].children).toEqual([]);
  expect(mocks.playSound).not.toHaveBeenCalled();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  await act(async () => nextButton().click());
  expect(treeStore.getState().currentNode().san).toBe("e4");
  expect(hintButton().disabled).toBe(false);
});

test("a playback metadata failure after Previous is quiet and cannot change the navigated tree", async () => {
  await loadPlaybackPuzzle("e2e4 e7e5 g1f3 b8c6");
  const completion = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(completion.promise);
  vi.useFakeTimers();
  await act(async () => solutionButton().click());
  await act(async () => previousButton().click());
  const before = treeStore.getState();
  const rows = storedHistoryBytes();
  mocks.playSound.mockClear();
  await act(async () =>
    completion.reject(commandError("database", "stale playback metadata failed")),
  );
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(treeStore.getState()).toBe(before);
  expect(storedHistoryBytes()).toBe(rows);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  expect(mocks.playSound).not.toHaveBeenCalled();
  await act(async () => nextButton().click());
  expect(hintButton().disabled).toBe(false);
});

test.each(["same cursor", "tree", "selection", "clear"] as const)(
  "%s replacement during playback stops late moves and settles only its owner",
  async (replacement) => {
    sessionStorage.setItem("puzzles-test-puzzles", JSON.stringify([puzzleB()]));
    await loadPlaybackPuzzle("e2e4 e7e5 g1f3 b8c6");
    vi.useFakeTimers();
    await act(async () => solutionButton().click());
    const committed = treeStore.getState();
    await act(async () => {
      if (replacement === "same cursor") treeStore.getState().goToMove([...committed.position]);
      else if (replacement === "tree") treeStore.getState().setFen(INITIAL_FEN);
      else if (replacement === "selection")
        document
          .querySelector<HTMLButtonElement>('[aria-label="ChallengeHistory.Incomplete"]')!
          .click();
      else document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.ClearSession"]')!.click();
    });
    const replaced = treeStore.getState();
    expect(replaced).not.toBe(committed);
    const rows = storedHistoryBytes();
    mocks.playSound.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(treeStore.getState()).toBe(replaced);
    expect(storedHistoryBytes()).toBe(rows);
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  },
);

test.each(["declared start", "invalid path", "unrelated root"] as const)(
  "solution playback rejects %s without resetting or publishing the tree",
  async (mismatch) => {
    await loadPlaybackPuzzle("e2e4 e7e5 g1f3 b8c6");
    await act(async () => {
      if (mismatch === "declared start") treeStore.getState().setStart([0]);
      else if (mismatch === "invalid path") treeStore.getState().setStart([99]);
      else treeStore.getState().setFen(blackPuzzleFen);
    });
    const before = treeStore.getState();
    const rows = storedHistoryBytes();
    mocks.playSound.mockClear();
    await act(async () => solutionButton().click());
    expect(treeStore.getState()).toBe(before);
    expect(storedHistoryBytes()).toBe(rows);
    expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test("still-owned playback preserves an existing variation and its comment", async () => {
  await loadPlaybackPuzzle("e2e4 e7e5 g1f3 b8c6");
  await act(async () => {
    treeStore.getState().goToMove([]);
    treeStore.getState().makeMove({ payload: "d4" });
    treeStore.getState().setComment("retained variation");
    treeStore.getState().goToMove([0]);
  });
  const variation = treeStore.getState().root.children[1];
  expect(variation.san).toBe("d4");
  vi.useFakeTimers();
  await act(async () => solutionButton().click());
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(treeStore.getState().position).toEqual([0, 0, 0, 0]);
  expect(treeStore.getState().currentNode().san).toBe("Nc6");
  expect(treeStore.getState().root.children[1]).toEqual(variation);
  expect(variation.comment).toBe("retained variation");
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  ["malformed middle", "e2e4 g7z5 g1f3", 2, "g7z5"],
  ["malformed suffix", "e2e4 e7e5 g1z3", 3, "g1z3"],
  ["illegal middle", "e2e4 e7e4 g1f3", 2, "e7e4"],
  ["illegal suffix", "e2e4 e7e5 g1g3", 3, "g1g3"],
] as const)(
  "View solution rejects persisted %s without mutation or sound",
  async (_name, moves, _index, _token) => {
    sessionStorage.setItem(
      "puzzles-test-puzzles",
      JSON.stringify([puzzleRow({ moves: moves.split(" ") })]),
    );
    await renderPuzzles();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    expect(treeStore.getState().root.children).toEqual([]);
    expect(treeStore.getState().dirty).toBe(false);
    const before = treeStore.getState();
    mocks.notificationShow.mockClear();
    mocks.playSound.mockClear();
    await act(async () => solutionButton().click());
    expect(treeStore.getState()).toBe(before);
    expect(treeStore.getState()).toEqual(before);
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(storedPuzzles()).toEqual([]);
    expect(solutionButton().disabled).toBe(true);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
    await act(async () => solutionButton().click());
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    expect(treeStore.getState()).toBe(before);
  },
);

test("View solution preserves 500 ms playback and normal completion", async () => {
  await loadPlaybackPuzzle();
  vi.useFakeTimers();
  mocks.playSound.mockClear();
  await act(async () => solutionButton().click());
  expect(treeStore.getState().position).toEqual([0]);
  expect(hintButton().disabled).toBe(true);
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
  await act(async () => vi.advanceTimersByTimeAsync(499));
  expect(treeStore.getState().position).toEqual([0]);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(treeStore.getState().position).toEqual([0, 0]);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(treeStore.getState().position).toEqual([0, 0, 0]);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(mocks.playSound).toHaveBeenCalledTimes(3);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test("View solution reports a thrown store subscriber and releases playing ownership", async () => {
  await loadPlaybackPuzzle();
  const unsubscribe = treeStore.subscribe((state) => {
    if (state.currentNode().move) throw new Error("playback subscriber failed");
  });
  try {
    await act(async () => solutionButton().click());
    expect(mocks.notificationShow).toHaveBeenCalledWith(
      expect.objectContaining({
        color: "danger",
        message: "playback subscriber failed",
      }),
    );
    expect(hintButton().disabled).toBe(false);
  } finally {
    unsubscribe();
  }
});

test("a superseded View solution cannot clear or advance its successor", async () => {
  await loadPlaybackPuzzle();
  vi.useFakeTimers();
  await act(async () => solutionButton().click());
  await act(async () => vi.advanceTimersByTimeAsync(250));
  await act(async () => solutionButton().click());
  const successor = treeStore.getState();
  mocks.playSound.mockClear();
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(treeStore.getState()).toBe(successor);
  expect(mocks.playSound).not.toHaveBeenCalled();
  expect(hintButton().disabled).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(treeStore.getState().position).toEqual([0, 0]);
  expect(hintButton().disabled).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(treeStore.getState().position).toEqual([0, 0, 0]);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("a stale thrown playback cannot notify or clear its replacement's playing state", async () => {
  await loadPlaybackPuzzle();
  vi.useFakeTimers();
  let replaced = false;
  const previousPlaybackPosition = treeStore.getState().position;
  const unsubscribe = treeStore.subscribe((state) => {
    if (
      !replaced &&
      state.position.length === 1 &&
      state.puzzleSession?.attempts[0].puzzle.completion === "incorrect" &&
      state.position !== previousPlaybackPosition
    ) {
      replaced = true;
      solutionButton().dispatchEvent(new MouseEvent("click", { bubbles: true }));
      throw new Error("stale playback subscriber failed");
    }
  });
  try {
    await act(async () => solutionButton().click());
    expect(replaced).toBe(true);
    expect(hintButton().disabled).toBe(true);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(treeStore.getState().position).toEqual([0, 0]);
    expect(hintButton().disabled).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(treeStore.getState().position).toEqual([0, 0, 0]);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
});

test.each(["new puzzle", "database", "unmount"] as const)(
  "%s cancels View solution without late moves or errors",
  async (replacement) => {
    const atoms = await loadPlaybackPuzzle();
    vi.useFakeTimers();
    await act(async () => solutionButton().click());
    await act(async () => {
      if (replacement === "new puzzle") {
        document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')!.click();
      } else if (replacement === "database") {
        atoms.set(selectedPuzzleDbAtom, otherDb);
      } else {
        root.unmount();
      }
    });
    const before = treeStore.getState();
    mocks.playSound.mockClear();
    mocks.notificationShow.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(treeStore.getState()).toBe(before);
    expect(mocks.playSound).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

function commandError(category: ErrorCategory, message: string) {
  return new TauriCommandError({
    tag: "backend-error",
    category,
    message,
  });
}

const blackPuzzleFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23";
const rejectedCandidates = [
  ["malformed FEN", { fen: "invalid", moves: ["e2e4"] }, "Board.Analysis.InvalidPosition"],
  [
    "invalid setup",
    { fen: "8/8/8/8/8/8/8/8 w - - 0 1", moves: ["e2e4"] },
    "Board.Analysis.InvalidPosition",
  ],
  [
    "Black-to-move illegal suffix",
    { fen: blackPuzzleFen, moves: ["e7e5", "g1g3"] },
    "MoveInput.InvalidMove (2)",
  ],
  [
    "Black-to-move malformed suffix",
    { fen: blackPuzzleFen, moves: ["e7e5", "g1z3"] },
    "MoveInput.InvalidMove (2)",
  ],
] as const;

async function renderPriorPuzzle(
  rows: Puzzle[],
  index = 0,
  line = ["e4", "e5", "Nf3"],
  database: PathRef | null = selectedDb,
  replyPace: ReplyPace | "stored" = "instant",
) {
  const initial = defaultTree();
  initial.puzzleSession = testSession(rows, index, database);
  const atoms = await renderPuzzles({ initial, replyPace });
  await act(async () => {
    treeStore.getState().transitionPuzzleSession((draft) => {
      draft.puzzleSession!.selectedAttemptId =
        draft.puzzleSession!.attempts[index]?.attemptId ?? null;
    });
    treeStore.getState().makeMoves({ payload: line });
    treeStore.getState().goToMove([0]);
    treeStore.getState().setStart([0]);
    treeStore.getState().setPracticePath(line.length > 1 ? [0, 0] : [0]);
    treeStore.getState().setResult("1-0");
    treeStore.getState().save();
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(1234));
  });
  mocks.playSound.mockClear();
  mocks.notificationShow.mockClear();
  return atoms;
}

test.each(rejectedCandidates)(
  "admission rejects fetched %s before any publication with the real PuzzleBoard",
  async (_name, candidate, message) => {
    const rows = [
      puzzleRow({ id: 1, completion: "correct" }),
      puzzleRow({ id: 2, completion: "correct" }),
    ];
    const atoms = await renderPriorPuzzle(rows, 1);
    const before = treeStore.getState();
    const previousRows = storedHistoryBytes();
    const previousBoard = mocks.board;
    const treeChanged = vi.fn();
    const indexChanged = vi.fn();
    const timerChanged = vi.fn();
    const unsubscribeTree = treeStore.subscribe(treeChanged);
    const unsubscribeIndex = treeStore.subscribe((next, prior) => {
      if (next.puzzleSession?.selectedAttemptId !== prior.puzzleSession?.selectedAttemptId)
        indexChanged();
    });
    const unsubscribeTimer = atoms.sub(puzzleTimerFamily("puzzles-test"), timerChanged);
    const write = vi.spyOn(Storage.prototype, "setItem");
    mocks.getPuzzle.mockResolvedValue({
      ...puzzleRow(),
      ...candidate,
      moves: candidate.moves.join(" "),
    });
    try {
      await newPuzzle();
      expect(storedHistoryBytes()).toBe(previousRows);
      expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
      expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toEqual(ownedTimer(1234));
      expect(treeStore.getState()).toBe(before);
      expect(treeStore.getState()).toEqual(before);
      expect(treeChanged).not.toHaveBeenCalled();
      expect(indexChanged).not.toHaveBeenCalled();
      expect(timerChanged).not.toHaveBeenCalled();
      expect(write.mock.calls.filter(([key]) => key === "puzzles-test-puzzles")).toEqual([]);
      expect(mocks.board?.fen).toBe(previousBoard?.fen);
      expect(mocks.board?.orientation).toBe(previousBoard?.orientation);
      expect(mocks.playSound).not.toHaveBeenCalled();
      expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
      expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
        color: "danger",
        title: "Common.Error",
        message,
      });
      await act(async () => Promise.resolve());
      expect(mocks.notificationShow).toHaveBeenCalledOnce();
    } finally {
      unsubscribeTree();
      unsubscribeIndex();
      unsubscribeTimer();
      write.mockRestore();
    }
  },
);

test.each(rejectedCandidates)(
  "legacy history independently drops %s while preserving valid neighbors",
  async (_name, candidate) => {
    sessionStorage.setItem(
      "puzzles-test-puzzles",
      JSON.stringify([
        puzzleRow({ completion: "correct" }),
        { ...puzzleRow(), ...candidate },
        puzzleB(),
      ]),
    );
    await renderPuzzles({ legacy: true });
    expect(storedPuzzles()).toEqual([puzzleRow({ completion: "correct" }), puzzleB()]);
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(-1);
    expect(treeStore.getState().root.children).toEqual([]);
    expect(mocks.board?.movable?.color).toBeUndefined();
    expect(solutionButton().disabled).toBe(true);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test.each(rejectedCandidates)(
  "admission rejects fetched next %s without erasing the committed current move",
  async (_name, candidate, message) => {
    const query = deferred<NativePuzzle>();
    mocks.getPuzzle.mockReturnValueOnce(query.promise);
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, true));
    const before = treeStore.getState();
    await humanMove("e7", "e5");
    const committed = treeStore.getState();
    expect(committed).not.toBe(before);
    expect(committed.position).toEqual([0, 0]);
    expect(committed.currentNode().san).toBe("e5");
    expect(committed.headers).toEqual(before.headers);
    expect(mocks.playSound).toHaveBeenCalledOnce();
    const rows = storedHistoryBytes();
    const treeChanged = vi.fn();
    const unsubscribe = treeStore.subscribe(treeChanged);
    try {
      await act(async () =>
        query.resolve({ ...puzzleRow(), ...candidate, moves: candidate.moves.join(" ") }),
      );
      expect(treeStore.getState()).toBe(committed);
      expect(treeChanged).not.toHaveBeenCalled();
      expect(storedHistoryBytes()).toBe(rows);
      expect(storedPuzzles()).toHaveLength(1);
      expect(storedPuzzles()[0].completion).toBe("correct");
      expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(0);
      expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
      expect(mocks.playSound).toHaveBeenCalledOnce();
      expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
        color: "danger",
        title: "Common.Error",
        message,
      });
    } finally {
      unsubscribe();
    }
  },
);

test("admission suppresses a stale malformed fetched row after valid history selection", async () => {
  const valid = puzzleRow({ id: 99, fen: blackPuzzleFen, moves: ["e7e5", "g1f3"] });
  await renderPriorPuzzle([puzzleRow({ completion: "correct" }), valid]);
  let resolvePuzzle!: (puzzle: NativePuzzle) => void;
  let signal!: AbortSignal;
  mocks.getPuzzle.mockImplementation(
    (
      _db: unknown,
      _min: unknown,
      _max: unknown,
      _theme: unknown,
      _pick: unknown,
      _exclude: unknown,
      options: { signal: AbortSignal },
    ) => {
      signal = options.signal;
      return new Promise<NativePuzzle>((resolve) => {
        resolvePuzzle = resolve;
      });
    },
  );
  await newPuzzle();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[aria-label="ChallengeHistory.Incomplete"]')!
      .click(),
  );
  expect(signal.aborted).toBe(true);
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
  expect(treeStore.getState().root.fen).toBe(blackPuzzleFen);
  expect(treeStore.getState().currentNode().san).toBe("e5");
  expect(mocks.board?.orientation).toBe("white");
  expect(mocks.board?.movable?.color).toBe("white");
  const before = treeStore.getState();
  const previousRows = storedHistoryBytes();
  mocks.playSound.mockClear();
  await act(async () => resolvePuzzle({ ...valid, fen: "invalid", moves: "e2e4" }));
  expect(treeStore.getState()).toBe(before);
  expect(storedHistoryBytes()).toBe(previousRows);
  expect(mocks.playSound).not.toHaveBeenCalled();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("database dropdown cancels a fetched malformed candidate without stale notification", async () => {
  mocks.listPuzzleDatabases.mockResolvedValue(listing([selectedDatabase, otherDatabase]));
  const atoms = await renderPriorPuzzle([puzzleRow({ completion: "correct" })]);
  let resolvePuzzle!: (puzzle: NativePuzzle) => void;
  let signal!: AbortSignal;
  mocks.getPuzzle.mockImplementation(
    (
      _db: unknown,
      _min: unknown,
      _max: unknown,
      _theme: unknown,
      _pick: unknown,
      _exclude: unknown,
      options: { signal: AbortSignal },
    ) => {
      signal = options.signal;
      return new Promise<NativePuzzle>((resolve) => {
        resolvePuzzle = resolve;
      });
    },
  );
  await newPuzzle();
  const sessionId = await openOfflineSession();
  await act(async () =>
    document.querySelector<HTMLInputElement>('[placeholder="Puzzle.SelectDatabase"]')!.click(),
  );
  await act(async () => {
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent === "Other")!
      .click();
  });
  expect(atoms.get(selectedPuzzleDbAtom)).toEqual(otherDb);
  // Another database is another practice session.
  await vi.waitFor(() => expect(mocks.coachPracticeSessionEnd).toHaveBeenCalledWith(sessionId));
  expect(signal.aborted).toBe(true);
  const before = treeStore.getState();
  const previousRows = storedHistoryBytes();
  await act(async () => resolvePuzzle({ ...puzzleRow(), fen: "invalid", moves: "e2e4" }));
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(0);
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toEqual(ownedTimer(1234));
  expect(treeStore.getState()).toBe(before);
  expect(storedHistoryBytes()).toBe(previousRows);
  expect(mocks.playSound).not.toHaveBeenCalled();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("admission installs a valid fetched Black-to-move puzzle and preserves normal completion", async () => {
  const atoms = await renderPriorPuzzle([puzzleRow({ completion: "correct" })]);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  const candidate = puzzleRow({ id: 99, fen: blackPuzzleFen, moves: ["e7e5", "g1f3"] });
  mocks.getPuzzle.mockResolvedValue({ ...candidate, moves: candidate.moves.join(" ") });
  await newPuzzle();
  expect(storedPuzzles()).toHaveLength(2);
  expect(storedPuzzles()[1]).toEqual(candidate);
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
  expect(treeStore.getState().root.fen).toBe(blackPuzzleFen);
  expect(treeStore.getState().root.halfMoves).toBe(45);
  expect(treeStore.getState().currentNode().halfMoves).toBe(46);
  expect(treeStore.getState().currentNode().san).toBe("e5");
  expect(treeStore.getState().position).toEqual([0]);
  expect(mocks.board?.orientation).toBe("white");
  expect(mocks.board?.movable?.color).toBe("white");
  expect(mocks.playSound).toHaveBeenCalledOnce();
  await act(async () => mocks.board!.movable!.events!.after!("g1", "f3", { premove: false }));
  expect(storedPuzzles()[1].completion).toBe("correct");
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
  expect(treeStore.getState().position).toEqual([0, 0]);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(mocks.playSound).toHaveBeenCalledTimes(2);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("admission installs a valid cached next puzzle through immediate advance", async () => {
  const cached = puzzleRow({ id: 99, fen: blackPuzzleFen, moves: ["e7e5", "g1f3"] });
  const atoms = await renderPriorPuzzle([puzzleRow(), cached], 0, ["e4"]);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, true));
  await act(async () => mocks.board!.movable!.events!.after!("e7", "e5", { premove: false }));
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
  expect(storedPuzzles()[0].completion).toBe("correct");
  expect(storedPuzzles()[1]).toEqual(cached);
  expect(treeStore.getState().root.fen).toBe(blackPuzzleFen);
  expect(treeStore.getState().currentNode().san).toBe("e5");
  expect(treeStore.getState().position).toEqual([0]);
  expect(mocks.board?.orientation).toBe("white");
  expect(mocks.playSound).toHaveBeenCalledTimes(2);
  expect(mocks.getPuzzle).not.toHaveBeenCalled();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("a malformed persisted FEN renders safely and cannot record an incorrect attempt", async () => {
  const row = puzzleRow({ fen: "invalid", moves: ["e7e5", "g1z3"] });
  const atoms = await renderPriorPuzzle([row], 0, ["e4"]);
  const before = treeStore.getState();
  const previousRows = storedHistoryBytes();
  expect(mocks.board?.movable?.color).toBeUndefined();
  expect(analyzeButton().disabled).toBe(true);
  // No result can come here, so the button does not promise one.
  expect(analyzeButton().hasAttribute("aria-description")).toBe(false);
  await act(async () => mocks.board!.movable!.events!.after!("e7", "e5", { premove: false }));
  expect(treeStore.getState()).toBe(before);
  expect(storedHistoryBytes()).toBe(previousRows);
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toEqual(ownedTimer(1234));
  expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
  expect(mocks.playSound).not.toHaveBeenCalled();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  expect(hintButton().disabled).toBe(true);
  await act(async () => hintButton().click());
  expect(treeStore.getState()).toBe(before);
  expect(storedHistoryBytes()).toBe(previousRows);
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toEqual(ownedTimer(1234));
  expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

function outdatedAlert() {
  return [...document.querySelectorAll('[role="alert"]')].find((element) =>
    element.textContent?.includes("Puzzle.DatabaseOutdated"),
  );
}

let treeStore: TreeStore;
function CaptureTreeStore() {
  treeStore = useContext(TreeStateContext)!;
  return null;
}

let root: Root;
let host: HTMLDivElement;
let portals: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.waitingChessriddleSignIn.mockResolvedValue(null);
  mocks.language = "en-US";
  trainingSettings.reset();
  trainingSummary.reset();
  mocks.chessriddleTrainingSettings.mockRejectedValue("updateRequired");
  mocks.chessriddleTrainingMotifs.mockResolvedValue([]);
  sessions.remove("puzzles-test");
  mocks.chessriddleTrainingAvailable.mockResolvedValue(false);
  mocks.chessriddleTrainingNext.mockResolvedValue(trainingPuzzle);
  mocks.chessriddleMistakeCount.mockResolvedValue(2);
  mocks.chessriddleOpenPage.mockResolvedValue(undefined);
  mocks.chessriddleAccount.mockResolvedValue({ status: "disconnected" });
  mocks.connectChessriddle.mockResolvedValue(connectedAccount);
  mocks.board = null;
  mocks.selectedDatabase = null;
  mocks.addPuzzleProps = null;
  mocks.realAddPuzzle = false;
  mocks.getDefaultPuzzleDatabases.mockResolvedValue([]);
  mocks.getProgress.mockResolvedValue(null);
  mocks.clearProgress.mockResolvedValue(1n);
  mocks.cancelDownload.mockResolvedValue(true);
  mocks.cancelDownloadForProgress.mockResolvedValue(true);
  mocks.subscribeProgress.mockResolvedValue(vi.fn());
  mocks.withDownloadTicket.mockImplementation((run: (ticket: string) => Promise<unknown>) =>
    run("prepared-ticket"),
  );
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("puzzle-db", JSON.stringify(selectedDb));
  mocks.getPuzzleWorkspace.mockResolvedValue(workspace);
  mocks.listPuzzleDatabases.mockResolvedValue(listing([selectedDatabase]));
  mocks.getPuzzleThemes.mockResolvedValue([]);
  mocks.getPuzzle.mockResolvedValue({
    id: 1,
    fen: "8/8/8/8/8/8/8/K6k w - - 0 1",
    moves: "a1a2",
    rating: 1200,
    rating_deviation: 50,
    popularity: 1,
    nb_plays: 1,
  });
  mocks.getThemesForPuzzle.mockResolvedValue([]);
  mocks.deletePuzzleDatabase.mockResolvedValue(undefined);
  mocks.getSoundServerPort.mockRejectedValue(new Error("sound disabled in test"));
  host = document.createElement("div");
  portals = document.createElement("div");
  portals.innerHTML = `<div id="left"></div><div id="topRight"></div><div id="bottomRight"></div>`;
  document.body.append(portals, host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  sessions.remove("puzzles-test");
  lessonSessions.remove("puzzles-test");
  offlinePuzzleSessions.end("puzzles-test");
  sessions.remove("training-one");
  sessions.remove("training-two");
  closeTreeStore("puzzles-test");
  vi.restoreAllMocks();
  vi.useRealTimers();
  host.remove();
  portals.remove();
  localStorage.clear();
  sessionStorage.clear();
});

async function renderPuzzles({
  initial,
  trackTime = false,
  legacy = false,
  atoms,
  replyPace = "instant",
}: {
  initial?: TreeState;
  trackTime?: boolean;
  legacy?: boolean;
  atoms?: ReturnType<typeof createStore>;
  /** Instant unless a test is about the pause: most tests read the reply right after the move.
   * "stored" leaves the value the app reads from storage. */
  replyPace?: ReplyPace | "stored";
} = {}) {
  const store = atoms ?? createStore();
  if (!atoms) {
    store.set(selectedPuzzleDbAtom, selectedDb);
    store.set(trackPuzzleTimeAtom, trackTime);
    if (replyPace !== "stored") store.set(replyPaceAtom, replyPace);
  }
  if (!legacy && !initial && sessionStorage.getItem("puzzles-test-puzzles")) {
    initial = defaultTree();
    initial.puzzleSession = testSession(
      JSON.parse(sessionStorage.getItem("puzzles-test-puzzles")!),
      0,
    );
  }
  if (initial) tabStorage.seed("puzzles-test", initial);
  await act(async () => {
    root.render(
      <MantineProvider
        env={mocks.realAddPuzzle ? "test" : undefined}
        theme={{ respectReducedMotion: true }}
      >
        <Provider store={store}>
          <WorkspaceTabScope tabId="puzzles-test">
            <TreeStateProvider id="puzzles-test" initial={initial}>
              <CaptureTreeStore />
              <BoardNotationVisibilityContext.Provider value={setAreaHidden}>
                <Puzzles id="puzzles-test" />
              </BoardNotationVisibilityContext.Provider>
            </TreeStateProvider>
          </WorkspaceTabScope>
        </Provider>
      </MantineProvider>,
    );
    await Promise.resolve();
  });
  await act(async () => {
    const settings = document.querySelector<HTMLButtonElement>('[aria-label="SideBar.Settings"]');
    settings?.click();
  });
  return store;
}

async function openAndConfirmDeletion() {
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.DeleteDatabase"]')?.click();
  });
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="confirm-delete"]')?.click();
    await Promise.resolve();
  });
}

test("durable consumers restore selected B after A with duplicate row IDs, played progress and annotated variations", async () => {
  await renderPuzzles();
  mocks.getPuzzle.mockResolvedValueOnce({ ...puzzleB(), moves: "g1f3 d7d5" });
  await newPuzzle();
  mocks.getPuzzle.mockResolvedValueOnce({ ...puzzleRow(), moves: "e2e4 e7e5 g1f3 b8c6" });
  await newPuzzle();
  await humanMove("c7", "c5");
  await humanMove("e7", "e5");
  await act(async () => {
    treeStore.getState().setComment("selected B progress");
    treeStore.getState().setShapes([{ orig: "b8", dest: "c6", brush: "green" }]);
  });
  tabStorage.flush();
  const saved = deserializeStorageValue<{ state: TreeState }>(
    sessionStorage.getItem("puzzles-test")!,
  )!.state;
  expect(saved.puzzleSession!.attempts.map(({ puzzle }) => puzzle.id)).toEqual([10, 10]);
  expect(new Set(saved.puzzleSession!.attempts.map(({ attemptId }) => attemptId)).size).toBe(2);
  expect(saved.root.children[0].children.map((node) => node.san)).toEqual(["e5", "c5"]);
  await act(async () => root.unmount());
  closeTreeStore("puzzles-test");
  root = createRoot(host);
  await renderPuzzles();
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
  expect(treeStore.getState().root).toEqual(saved.root);
  expect(treeStore.getState().position).toEqual([0, 0, 0]);
  expect(mocks.board?.fen).toBe(saved.root.children[0].children[0].children[0].fen);
  expect(mocks.board?.movable?.color).toBe("black");
  expect(sessionStorage.getItem("puzzles-test-puzzles")).toBeNull();
});

test.each(["unique", "ambiguous", "missing", "incompatible"] as const)(
  "real persisted restoration preserves the played tree with %s ownership",
  async (ownership) => {
    const memory = (await import("@/state/store/tree")).createTreeStore();
    memory.getState().makeMove({ payload: "e4" });
    memory.getState().setComment("never reset this tree");
    const saved = { ...memory.getState() };
    if (ownership === "incompatible")
      saved.puzzleSession = testSession([
        puzzleRow({ fen: blackPuzzleFen, moves: ["e7e5", "g1f3"] }),
      ]);
    tabStorage.seed("puzzles-test", saved);
    if (ownership === "unique" || ownership === "ambiguous")
      sessionStorage.setItem(
        "puzzles-test-puzzles",
        JSON.stringify(
          ownership === "unique"
            ? [null, puzzleB(), puzzleRow(), { id: "bad" }]
            : [puzzleRow(), puzzleRow()],
        ),
      );
    await renderPuzzles({ legacy: true });
    expect(treeStore.getState().root).toEqual(saved.root);
    expect(treeStore.getState().position).toEqual([0]);
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(
      ownership === "unique" ? 1 : -1,
    );
    expect(mocks.board?.movable?.color).toBe(ownership === "unique" ? "black" : undefined);
    if (ownership === "ambiguous") {
      await selectIncomplete(1);
    }
    expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(
      ownership === "ambiguous" || ownership === "unique" ? 1 : -1,
    );
    expect(treeStore.getState().currentNode().comment).toBe(
      ownership === "ambiguous" ? "" : "never reset this tree",
    );
    expect(sessionStorage.getItem("puzzles-test-puzzles")).toBeNull();
  },
);

function refusePuzzleTreeWrites() {
  const original = Storage.prototype.setItem;
  return vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (key === "puzzles-test") throw new DOMException("puzzle quota", "QuotaExceededError");
      original.call(this, key, value);
    });
}

function retentionBoundarySession(cachedSuccessor: boolean): PuzzleSession {
  // Deterministic, schema-valid metadata fills the real compressed budget.
  let seed = 123456789;
  const noise = Array.from({ length: 32_768 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return String.fromCharCode(33 + ((seed >>> 16) % 94));
  }).join("");
  const candidate = (length: number, completed = false) => {
    const rows = [
      puzzleRow({ id: 11, themes: noise.slice(0, length).match(/.{1,256}/g) ?? [] }),
      ...(cachedSuccessor ? [puzzleB()] : []),
      puzzleRow({
        id: 22,
        ...(completed ? { completion: "correct", timeSpent: 1000 } : {}),
      }),
    ];
    return testSession(rows, rows.length - 1);
  };
  let low = 0;
  let high = noise.length;
  expect(puzzleSessionBytes(candidate(high))).toBeGreaterThan(MAX_PUZZLE_SESSION_BYTES);
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (puzzleSessionBytes(candidate(middle)) <= MAX_PUZZLE_SESSION_BYTES) low = middle;
    else high = middle;
  }
  for (let length = low; length >= low - 64; length--) {
    const session = candidate(length);
    if (
      puzzleSessionBytes(session) <= MAX_PUZZLE_SESSION_BYTES &&
      puzzleSessionBytes(candidate(length, true)) > MAX_PUZZLE_SESSION_BYTES
    )
      return session;
  }
  throw new Error("Could not stage the completion retention boundary");
}

async function completePuzzleWithRetention(cachedSuccessor: boolean) {
  const session = retentionBoundarySession(cachedSuccessor);
  const selectedIndex = selectedPuzzleIndex(session);
  const selected = session.selectedAttemptId;
  const evicted = session.attempts[0];
  const cached = cachedSuccessor ? session.attempts[selectedIndex - 1] : null;
  const atoms = await renderPriorPuzzle(
    session.attempts.map(({ puzzle }) => puzzle),
    selectedIndex,
    ["e4"],
  );
  expect(treeStore.getState().puzzleSession!.attempts).toHaveLength(cachedSuccessor ? 3 : 2);
  expect(puzzleSessionBytes(treeStore.getState().puzzleSession!)).toBeLessThanOrEqual(
    MAX_PUZZLE_SESSION_BYTES,
  );
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe(selected);
  const boardElement = document.querySelector('[data-testid="actual-puzzle-board"]');
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  await act(async () => {
    atoms.set(jumpToNextPuzzleAtom, true);
    atoms.set(trackPuzzleTimeAtom, true);
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
  });
  const themes = deferred<string[]>();
  const successor = deferred<NativePuzzle>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(themes.promise);
  mocks.getPuzzle.mockReturnValueOnce(successor.promise);
  await humanMove("e7", "e5");
  const completed = treeStore.getState();
  expect(completed.puzzleSession!.attempts.map(({ attemptId }) => attemptId)).toEqual(
    session.attempts
      .filter(({ attemptId }) => attemptId !== evicted.attemptId)
      .map(({ attemptId }) => attemptId),
  );
  expect(completed.puzzleSession!.selectedAttemptId).toBe(selected);
  expect(selectedPuzzleIndex(completed.puzzleSession)).toBe(selectedIndex - 1);
  expect(completed.currentNode().san).toBe("e5");
  expect(completed.position).toEqual([0, 0]);
  expect(
    completed.puzzleSession!.attempts.find(({ attemptId }) => attemptId === selected)?.puzzle,
  ).toMatchObject({
    id: 22,
    completion: "correct",
    timeSpent: 1000,
  });
  expect(document.querySelector('[data-testid="actual-puzzle-board"]')).toBe(boardElement);
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
  const themeSignal = mocks.getThemesForPuzzle.mock.calls[0][2].signal as AbortSignal;
  expect(themeSignal.aborted).toBe(false);
  expect(mocks.getPuzzle).not.toHaveBeenCalled();
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
  vi.setSystemTime(15_000);
  await act(async () => themes.resolve(["fork"]));
  const history = treeStore.getState().puzzleSession!;
  expect(history.attempts.find(({ attemptId }) => attemptId === selected)?.puzzle).toMatchObject({
    id: 22,
    completion: "correct",
    timeSpent: 1000,
    themes: ["fork"],
  });
  return { history, completed, selected, cached, evicted, successor };
}

function expectRetainedPuzzleSession(evicted: PuzzleSession["attempts"][number]) {
  const finalSession = treeStore.getState().puzzleSession!;
  expect(
    finalSession.attempts.some(
      ({ attemptId, puzzle }) => attemptId === evicted.attemptId || puzzle.id === evicted.puzzle.id,
    ),
  ).toBe(false);
  expect(finalSession.attempts).toHaveLength(2);
  expect(finalSession.attempts.length).toBeLessThanOrEqual(MAX_PUZZLE_ATTEMPTS);
  expect(puzzleSessionBytes(finalSession)).toBeLessThanOrEqual(MAX_PUZZLE_SESSION_BYTES);
  expect(storedPuzzles()).toEqual(finalSession.attempts.map(({ puzzle }) => puzzle));
  expect(mocks.notificationShow).not.toHaveBeenCalled();
}

test("completion retention keeps B's board and fetches a native successor after A eviction", async () => {
  const { history, completed, selected, evicted, successor } =
    await completePuzzleWithRetention(false);
  expect(mocks.getPuzzle).toHaveBeenCalledOnce();
  expect(history.selectedAttemptId).toBe(selected);
  expect(treeStore.getState().root).toEqual(completed.root);
  expect(treeStore.getState().position).toEqual(completed.position);
  await act(async () => successor.resolve({ ...puzzleB(), moves: "g1f3 d7d5" }));
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).not.toBe(selected);
  expectRetainedPuzzleSession(evicted);
});

test("completion retention keeps B's board and selects cached previous C after A eviction", async () => {
  const { history, cached, evicted } = await completePuzzleWithRetention(true);
  expect(mocks.getPuzzle).not.toHaveBeenCalled();
  expect(history.selectedAttemptId).toBe(cached!.attemptId);
  expect(selectedPuzzleIndex(history)).toBe(0);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expectRetainedPuzzleSession(evicted);
});

test("real storage admission refusal preserves selection and queued progress then retries without stale overwrite", async () => {
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => treeStore.getState().setComment("pending latest edit"));
  const previous = treeStore.getState();
  const previousTimer = atoms.get(puzzleTimerFamily("puzzles-test"));
  const bytes = sessionStorage.getItem("puzzles-test");
  const refuse = refusePuzzleTreeWrites();
  mocks.getPuzzle.mockResolvedValue({ ...puzzleB(), moves: "g1f3 d7d5" });
  await newPuzzle();
  expect(treeStore.getState()).toBe(previous);
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBe(previousTimer);
  expect(sessionStorage.getItem("puzzles-test")).toBe(bytes);
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(0);
  refuse.mockRestore();
  await newPuzzle();
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
  tabStorage.flush();
  const saved = deserializeStorageValue<{ state: TreeState }>(
    sessionStorage.getItem("puzzles-test")!,
  )!.state;
  expect(saved.puzzleSession!.attempts).toHaveLength(2);
  expect(saved.root.children[0].san).toBe("Nf3");
  expect(saved.root.children[0].comment).toBe("");
});

test("real completion refusal retains accepted move and reply without successor admission", async () => {
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, true));
  const refuse = refusePuzzleTreeWrites();
  await humanMove("e7", "e5");
  expect(treeStore.getState().currentNode().san).toBe("e5");
  expect(treeStore.getState().puzzleSession!.attempts[0].puzzle.completion).toBe("incomplete");
  expect(mocks.getThemesForPuzzle).not.toHaveBeenCalled();
  expect(mocks.getPuzzle).not.toHaveBeenCalled();
  refuse.mockRestore();
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Board.Practice.Retry")!
      .click(),
  );
  expect(treeStore.getState().puzzleSession!.attempts[0].puzzle.completion).toBe("correct");
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
  expect(mocks.getPuzzle).toHaveBeenCalledOnce();
});

test("refused theme metadata can retry its own immutable owner before admitting a successor", async () => {
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => atoms.set(jumpToNextPuzzleAtom, true));
  const themes = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(themes.promise);
  await humanMove("e7", "e5");
  const refuse = refusePuzzleTreeWrites();
  await act(async () => themes.resolve(["fork"]));
  expect(storedPuzzles()[0].completion).toBe("correct");
  expect(storedPuzzles()[0].themes).toBeUndefined();
  expect(mocks.getPuzzle).not.toHaveBeenCalled();
  refuse.mockRestore();
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Board.Practice.Retry")!
      .click(),
  );
  expect(storedPuzzles()[0].themes).toEqual(["fork"]);
  expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce();
  expect(mocks.getPuzzle).toHaveBeenCalledOnce();
  expect(selectedPuzzleIndex(treeStore.getState().puzzleSession)).toBe(1);
});

test.each(["hint", "playback"] as const)(
  "a refused %s completion keeps the first incorrect time stable through retry",
  async (action) => {
    const atoms = await renderPriorPuzzle(
      [puzzleRow({ moves: ["e2e4", "e7e5", "g1f3", "b8c6"] })],
      0,
      ["e4"],
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(10_000);
    await act(async () => {
      atoms.set(trackPuzzleTimeAtom, true);
      atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
    });
    await act(async () => treeStore.getState().setStart([]));
    const beforeAttempt = treeStore.getState();
    const refuse = refusePuzzleTreeWrites();
    await act(async () => (action === "hint" ? hintButton() : solutionButton()).click());
    expect(treeStore.getState()).toBe(beforeAttempt);
    expect(storedPuzzles()[0].completion).toBe("incomplete");
    expect(mocks.board?.movable?.dests?.get("e7")).toContain("e5");
    const refusedBytes = sessionStorage.getItem("puzzles-test");
    vi.setSystemTime(10_500);
    await humanMove("e7", "e5");
    expect(treeStore.getState()).toBe(beforeAttempt);
    expect(treeStore.getState().root).toBe(beforeAttempt.root);
    expect(treeStore.getState().position).toEqual([0]);
    expect(mocks.board?.movable?.color).toBeUndefined();
    expect(sessionStorage.getItem("puzzles-test")).toBe(refusedBytes);
    expect(storedPuzzles()[0].timeSpent).toBeUndefined();
    refuse.mockRestore();
    vi.setSystemTime(11_000);
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Board.Practice.Retry")!
        .click(),
    );
    expect(storedPuzzles()[0].completion).toBe("incorrect");
    expect(storedPuzzles()[0].timeSpent).toBe(1000);
  },
);

test("legacy migration read and save refusals preserve sources until existing retry succeeds", async () => {
  const raw = JSON.stringify([puzzleRow()]);
  sessionStorage.setItem("puzzles-test-puzzles", raw);
  const read = Storage.prototype.getItem;
  const deniedRead = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation(function (this: Storage, key) {
      if (key === "puzzles-test-puzzles") throw new Error("history unavailable");
      return read.call(this, key);
    });
  await renderPuzzles({ legacy: true });
  expect(document.querySelector('[data-testid="actual-puzzle-board"]')).toBeNull();
  deniedRead.mockRestore();
  const deniedWrite = refusePuzzleTreeWrites();
  const retry = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "TreeRecovery.Retry",
    )!;
  await act(async () => retry().click());
  expect(sessionStorage.getItem("puzzles-test-puzzles")).toBe(raw);
  expect(document.querySelector('[data-testid="actual-puzzle-board"]')).toBeNull();
  deniedWrite.mockRestore();
  await act(async () => retry().click());
  expect(storedPuzzles()).toEqual([puzzleRow()]);
  expect(document.querySelector('[data-testid="actual-puzzle-board"]')).not.toBeNull();
  expect(sessionStorage.getItem("puzzles-test-puzzles")).toBeNull();
});

test("timer close cleanup cannot recreate a retired physical tree", async () => {
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => {
    atoms.set(trackPuzzleTimeAtom, true);
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(Date.now() - 1000));
  });
  closeTreeStore("puzzles-test");
  tabStorage.remove("puzzles-test");
  const newerTimer = ownedTimer(Date.now(), "replacement-owner");
  await act(async () => atoms.set(puzzleTimerFamily("puzzles-test"), newerTimer));
  await act(async () => root.unmount());
  tabStorage.flush();
  expect(sessionStorage.getItem("puzzles-test")).toBeNull();
  expect(sessionStorage.getItem("puzzles-test-puzzles")).toBeNull();
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBe(newerTimer);
});

test("UI refused tracking stop excludes the paused interval after resume", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(9000);
  const initial = defaultTree();
  initial.puzzleSession = testSession([puzzleRow()], -1);
  await renderPuzzles({ initial, trackTime: true });
  await selectIncomplete(0);
  const selected = treeStore.getState().puzzleSession!.selectedAttemptId;
  const selectedTree = treeStore.getState().root;
  vi.setSystemTime(10_000);
  const previous = treeStore.getState();
  const bytes = sessionStorage.getItem("puzzles-test");
  const refuse = refusePuzzleTreeWrites();
  await act(async () => trackingSwitch().click());
  expect(trackingSwitch().checked).toBe(false);
  expect(treeStore.getState()).toBe(previous);
  expect(sessionStorage.getItem("puzzles-test")).toBe(bytes);
  refuse.mockRestore();
  vi.setSystemTime(20_000);
  await act(async () => trackingSwitch().click());
  vi.setSystemTime(21_000);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles()[0].timeSpent).toBe(2000);
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe(selected);
  expect(treeStore.getState().root).toEqual(selectedTree);
  expect(treeStore.getState().position).toEqual([0]);
});

test.each(["paused", "resumed while refused"] as const)(
  "UI refused tracking stop recovers while %s without charging disabled time",
  async (recovery) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(9000);
    const initial = defaultTree();
    initial.puzzleSession = testSession([puzzleRow()], -1);
    await renderPuzzles({ initial, trackTime: true });
    await selectIncomplete(0);
    const selectedTree = treeStore.getState().root;
    vi.setSystemTime(10_000);
    const refuse = refusePuzzleTreeWrites();
    await act(async () => trackingSwitch().click());
    const previous = treeStore.getState();
    const bytes = sessionStorage.getItem("puzzles-test");
    vi.setSystemTime(20_000);
    if (recovery === "resumed while refused") {
      await act(async () => trackingSwitch().click());
    }
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    expect(trackingSwitch().checked).toBe(recovery === "resumed while refused");
    expect(treeStore.getState()).toBe(previous);
    expect(sessionStorage.getItem("puzzles-test")).toBe(bytes);
    refuse.mockRestore();
    vi.setSystemTime(21_000);
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    expect(storedPuzzles()[0].timeSpent).toBe(recovery === "paused" ? 1000 : 2000);
    expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe("test-0");
    expect(treeStore.getState().root).toEqual(selectedTree);
    expect(treeStore.getState().position).toEqual([0]);
  },
);

test("paused admission saves the previous owner's held elapsed before selection", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(9000);
  const initial = defaultTree();
  initial.puzzleSession = testSession([puzzleRow(), puzzleB()], -1);
  await renderPuzzles({ initial, trackTime: true });
  await selectIncomplete(0);
  vi.setSystemTime(10_000);
  const refuse = refusePuzzleTreeWrites();
  await act(async () => trackingSwitch().click());
  const previous = treeStore.getState();
  const bytes = sessionStorage.getItem("puzzles-test");
  vi.setSystemTime(20_000);
  await selectIncomplete(1);
  expect(treeStore.getState()).toBe(previous);
  expect(sessionStorage.getItem("puzzles-test")).toBe(bytes);
  refuse.mockRestore();
  await selectIncomplete(1);
  expect(trackingSwitch().checked).toBe(false);
  expect(storedPuzzles().map(({ timeSpent }) => timeSpent)).toEqual([1000, undefined]);
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe("test-1");
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
});

test("paused first completion retains held time through refusal and retry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(9000);
  const initial = defaultTree();
  initial.puzzleSession = testSession([puzzleRow({ moves: ["e2e4", "e7e5", "g1f3", "b8c6"] })], -1);
  const atoms = await renderPuzzles({ initial, trackTime: true });
  await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
  await selectIncomplete(0);
  vi.setSystemTime(10_000);
  const refuse = refusePuzzleTreeWrites();
  await act(async () => trackingSwitch().click());
  const previous = treeStore.getState();
  const bytes = sessionStorage.getItem("puzzles-test");
  vi.setSystemTime(20_000);
  await act(async () => hintButton().click());
  expect(treeStore.getState()).toBe(previous);
  expect(sessionStorage.getItem("puzzles-test")).toBe(bytes);
  refuse.mockRestore();
  vi.setSystemTime(30_000);
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Board.Practice.Retry")!
      .click(),
  );
  expect(storedPuzzles()[0]).toMatchObject({ completion: "incorrect", timeSpent: 1000 });
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe("test-0");
  expect(treeStore.getState().root).toEqual(previous.root);
  expect(treeStore.getState().position).toEqual(previous.position);
});

function OtherTrackingView() {
  const [tracking, setTracking] = useAtom(trackPuzzleTimeAtom);
  return (
    <input
      aria-label="Other view tracking"
      type="checkbox"
      checked={tracking}
      onChange={(event) => setTracking(event.currentTarget.checked)}
    />
  );
}

test.each(["enabled", "disabled in another view"] as const)(
  "actual refused unmount retains elapsed across a cached remount with tracking %s",
  async (preference) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(9000);
    const initial = defaultTree();
    initial.puzzleSession = testSession([puzzleRow()], -1);
    const atoms = await renderPuzzles({ initial, trackTime: true });
    await selectIncomplete(0);
    const cachedTree = treeStore;
    const previous = treeStore.getState();
    const bytes = sessionStorage.getItem("puzzles-test");
    vi.setSystemTime(10_000);
    const refuse = refusePuzzleTreeWrites();
    await act(async () =>
      root.render(
        <Provider store={atoms}>
          <OtherTrackingView />
        </Provider>,
      ),
    );
    expect(document.querySelector('[data-testid="actual-puzzle-board"]')).toBeNull();
    expect(cachedTree.getState()).toBe(previous);
    expect(sessionStorage.getItem("puzzles-test")).toBe(bytes);
    vi.setSystemTime(15_000);
    if (preference === "disabled in another view") {
      await act(async () =>
        document.querySelector<HTMLInputElement>('[aria-label="Other view tracking"]')!.click(),
      );
    }
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="Other view tracking"]')!.checked,
    ).toBe(preference === "enabled");
    refuse.mockRestore();
    vi.setSystemTime(20_000);
    expect(await renderPuzzles({ atoms })).toBe(atoms);
    expect(treeStore).toBe(cachedTree);
    expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe("test-0");
    expect(treeStore.getState().root).toEqual(previous.root);
    expect(treeStore.getState().position).toEqual(previous.position);
    expect(trackingSwitch().checked).toBe(preference === "enabled");
    expect(storedPuzzles()[0].timeSpent).toBe(preference === "enabled" ? undefined : 1000);
    if (preference === "disabled in another view") {
      await act(async () => trackingSwitch().click());
    }
    vi.setSystemTime(21_000);
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    expect(storedPuzzles()[0].timeSpent).toBe(2000);
    expect(treeStore.getState().root).toEqual(previous.root);
    expect(treeStore.getState().position).toEqual(previous.position);
  },
);

test("cold reopen after a refused unmount restores only durable elapsed", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(9000);
  const initial = defaultTree();
  initial.puzzleSession = testSession([puzzleRow({ timeSpent: 500 })], -1);
  await renderPuzzles({ initial, trackTime: true });
  await selectIncomplete(0);
  const selectedTree = treeStore.getState().root;
  const bytes = sessionStorage.getItem("puzzles-test");
  vi.setSystemTime(10_000);
  const refuse = refusePuzzleTreeWrites();
  await act(async () => root.unmount());
  expect(sessionStorage.getItem("puzzles-test")).toBe(bytes);
  expect(storedPuzzles()[0].timeSpent).toBe(500);
  refuse.mockRestore();
  closeTreeStore("puzzles-test");
  root = createRoot(host);
  vi.setSystemTime(100_000);
  await renderPuzzles({ trackTime: true });
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe("test-0");
  expect(treeStore.getState().root).toEqual(selectedTree);
  expect(storedPuzzles()[0].timeSpent).toBe(500);
  vi.setSystemTime(100_500);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles()[0].timeSpent).toBe(1000);
});

test("cold mount honors persisted tracking off before publishing a resumed timer", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(9000);
  localStorage.setItem("track-puzzle-time", "false");
  const atoms = createStore();
  const memory = (await import("@/state/store/tree")).createTreeStore();
  expect(memory.getState().makeMoves({ payload: ["e4"], changeHeaders: false }).success).toBe(true);
  const initial = {
    ...memory.getState(),
    puzzleSession: testSession([puzzleRow({ timeSpent: 500 })]),
  };
  await renderPuzzles({ initial, atoms });
  expect(trackingSwitch().checked).toBe(false);
  expect(storedPuzzles()[0].timeSpent).toBe(500);
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe("test-0");
  expect(treeStore.getState().root).toEqual(initial.root);
  expect(treeStore.getState().position).toEqual([0]);
  const bytes = sessionStorage.getItem("puzzles-test");
  vi.setSystemTime(20_000);
  expect(trackingSwitch().checked).toBe(false);
  expect(storedPuzzles()[0].timeSpent).toBe(500);
  expect(sessionStorage.getItem("puzzles-test")).toBe(bytes);
  await act(async () => trackingSwitch().click());
  expect(trackingSwitch().checked).toBe(true);
  vi.setSystemTime(21_000);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles()[0].timeSpent).toBe(1500);
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe("test-0");
  expect(treeStore.getState().root).toEqual(initial.root);
  expect(treeStore.getState().position).toEqual([0]);
});

test("UI history selection starts elapsed timing only when tracking is enabled", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  const initial = defaultTree();
  initial.puzzleSession = testSession([puzzleRow(), { ...puzzleB(), timeSpent: 1000 }], -1);
  await renderPuzzles({ initial });
  expect(trackingSwitch().checked).toBe(false);
  await selectIncomplete(1);
  const selected = treeStore.getState().puzzleSession!.selectedAttemptId;
  const selectedTree = treeStore.getState().root;
  expect(selected).toBe("test-1");
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(storedPuzzles()[1].timeSpent).toBe(1000);
  vi.setSystemTime(20_000);
  await act(async () => trackingSwitch().click());
  expect(trackingSwitch().checked).toBe(true);
  vi.setSystemTime(21_000);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles()[1].timeSpent).toBe(2000);
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe(selected);
  expect(treeStore.getState().root).toEqual(selectedTree);
  expect(treeStore.getState().position).toEqual([0]);
});

test("untracked B-to-A-to-B history revisits discard a retained running start", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  const initial = defaultTree();
  initial.puzzleSession = testSession([puzzleRow(), { ...puzzleB(), timeSpent: 1000 }], -1);
  const atoms = await renderPuzzles({ initial });
  await selectIncomplete(1);
  // A retained transient value must not resume when its owner is revisited untracked.
  await act(async () => atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000)));
  vi.setSystemTime(12_000);
  await selectIncomplete(0);
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
  vi.setSystemTime(15_000);
  await selectIncomplete(1);
  const selected = treeStore.getState().puzzleSession!.selectedAttemptId;
  const selectedTree = treeStore.getState().root;
  expect(selected).toBe("test-1");
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
  expect(trackingSwitch().checked).toBe(false);
  expect(storedPuzzles().map(({ timeSpent }) => timeSpent)).toEqual([undefined, 1000]);
  vi.setSystemTime(20_000);
  await act(async () => trackingSwitch().click());
  vi.setSystemTime(21_000);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles().map(({ timeSpent }) => timeSpent)).toEqual([undefined, 2000]);
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe(selected);
  expect(treeStore.getState().root).toEqual(selectedTree);
  expect(treeStore.getState().position).toEqual([0]);
});

test("deferred native admission uses tracking disabled before its response", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  const query = deferred<NativePuzzle>();
  mocks.getPuzzle.mockReturnValueOnce(query.promise);
  await renderPuzzles({ trackTime: true });
  await newPuzzle();
  expect(mocks.getPuzzle).toHaveBeenCalledOnce();
  vi.setSystemTime(12_000);
  await act(async () => trackingSwitch().click());
  expect(trackingSwitch().checked).toBe(false);
  vi.setSystemTime(15_000);
  await act(async () => query.resolve({ ...puzzleB(), moves: "g1f3 d7d5" }));
  const selected = treeStore.getState().puzzleSession!.selectedAttemptId;
  const selectedTree = treeStore.getState().root;
  expect(selected).not.toBeNull();
  expect(storedPuzzles()).toHaveLength(1);
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(storedPuzzles()[0].timeSpent).toBeUndefined();
  vi.setSystemTime(20_000);
  await act(async () => trackingSwitch().click());
  vi.setSystemTime(21_000);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles()[0].timeSpent).toBe(1000);
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe(selected);
  expect(treeStore.getState().root).toEqual(selectedTree);
  expect(treeStore.getState().position).toEqual([0]);
});

test("cached successor admission uses tracking disabled during completion metadata", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  const initial = defaultTree();
  initial.puzzleSession = testSession([puzzleRow(), { ...puzzleB(), timeSpent: 1000 }], -1);
  const atoms = await renderPuzzles({ initial, trackTime: true });
  await act(async () => atoms.set(jumpToNextPuzzleAtom, true));
  await selectIncomplete(0);
  const themes = deferred<string[]>();
  mocks.getThemesForPuzzle.mockReturnValueOnce(themes.promise);
  vi.setSystemTime(11_000);
  await humanMove("e7", "e5");
  expect(storedPuzzles()[0]).toMatchObject({ completion: "correct", timeSpent: 1000 });
  vi.setSystemTime(12_000);
  await act(async () => trackingSwitch().click());
  expect(trackingSwitch().checked).toBe(false);
  vi.setSystemTime(15_000);
  await act(async () => themes.resolve(["fork"]));
  const selected = treeStore.getState().puzzleSession!.selectedAttemptId;
  const selectedTree = treeStore.getState().root;
  expect(selected).toBe("test-1");
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(mocks.getPuzzle).not.toHaveBeenCalled();
  expect(storedPuzzles()[0]).toMatchObject({
    completion: "correct",
    timeSpent: 1000,
    themes: ["fork"],
  });
  expect(storedPuzzles()[1].timeSpent).toBe(1000);
  vi.setSystemTime(20_000);
  await act(async () => trackingSwitch().click());
  vi.setSystemTime(21_000);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles()[1].timeSpent).toBe(2000);
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe(selected);
  expect(treeStore.getState().root).toEqual(selectedTree);
  expect(treeStore.getState().position).toEqual([0]);
});

test("UI history selection preserves elapsed across equal timer starts and a cold reopen", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(9000);
  const initial = defaultTree();
  initial.puzzleSession = testSession([puzzleRow(), { ...puzzleB(), timeSpent: 1000 }], -1);
  await renderPuzzles({ initial, trackTime: true });
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBeNull();
  await selectIncomplete(0);
  expect(treeStore.getState().currentNode().san).toBe("e4");
  vi.setSystemTime(10_000);
  await selectIncomplete(1);
  const selected = treeStore.getState().puzzleSession!.selectedAttemptId;
  const selectedTree = treeStore.getState().root;
  expect(selected).toBe("test-1");
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(storedPuzzles().map(({ timeSpent }) => timeSpent)).toEqual([1000, 1000]);
  vi.setSystemTime(11_000);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles()[0].timeSpent).toBe(1000);
  expect(storedPuzzles()[1].timeSpent).toBe(2000);
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe(selected);
  expect(treeStore.getState().root).toEqual(selectedTree);
  expect(treeStore.getState().position).toEqual([0]);
  await act(async () => root.unmount());
  closeTreeStore("puzzles-test");
  root = createRoot(host);
  vi.setSystemTime(110_000);
  await renderPuzzles({ trackTime: true });
  expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe(selected);
  expect(treeStore.getState().root).toEqual(selectedTree);
  expect(treeStore.getState().position).toEqual([0]);
  expect(storedPuzzles().map(({ timeSpent }) => timeSpent)).toEqual([1000, 2000]);
  vi.setSystemTime(110_500);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles().map(({ timeSpent }) => timeSpent)).toEqual([1000, 2500]);
});

test.each([
  { outcome: "subscriber throw", startedAt: 9000, elapsed: 2000 },
  { outcome: "subscriber retarget and throw", startedAt: 5000, elapsed: 6000 },
])(
  "admission retains the selected timer owner after $outcome",
  async ({ outcome, startedAt, elapsed }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(9000);
    const initial = defaultTree();
    initial.puzzleSession = testSession([puzzleRow(), { ...puzzleB(), timeSpent: 1000 }], -1);
    const atoms = await renderPuzzles({ initial, trackTime: true });
    await selectIncomplete(0);
    const previousTimer = atoms.get(puzzleTimerFamily("puzzles-test"));
    let observedTimer: typeof previousTimer = null;
    let notified = false;
    let physical = "puzzles-test";
    const newerTimer = ownedTimer(startedAt, "test-1");
    const unsubscribe = treeStore.subscribe((state) => {
      if (notified || state.puzzleSession?.selectedAttemptId !== "test-1") return;
      notified = true;
      observedTimer = atoms.get(puzzleTimerFamily("puzzles-test"));
      if (outcome === "subscriber retarget and throw") {
        physical = crypto.randomUUID();
        const replacement = {
          ...defaultTree(),
          root: state.root,
          position: state.position,
          puzzleSession: state.puzzleSession,
        };
        tabStorage.seed(physical, replacement);
        retargetTreeStore("puzzles-test", physical, replacement);
        atoms.set(puzzleTimerFamily("puzzles-test"), newerTimer);
      }
      throw new Error("admission subscriber failed");
    });
    vi.setSystemTime(10_000);
    try {
      await selectIncomplete(1);
    } finally {
      unsubscribe();
    }
    expect(notified).toBe(true);
    expect(observedTimer).toBe(previousTimer);
    expect(observedTimer).toEqual(ownedTimer(9000, "test-0"));
    expect(treeStore.getState().puzzleSession!.selectedAttemptId).toBe("test-1");
    expect(treeStore.getState().currentNode().san).toBe("Nf3");
    expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toEqual(newerTimer);
    expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
      color: "danger",
      title: "Common.Error",
      message: "admission subscriber failed",
    });
    vi.setSystemTime(11_000);
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    expect(
      treeStore.getState().puzzleSession!.attempts.map(({ puzzle }) => puzzle.timeSpent),
    ).toEqual([1000, elapsed]);
    expect(
      tabStorage
        .read<TreeState>(physical)!
        .state.puzzleSession!.attempts.map(({ puzzle }) => puzzle.timeSpent),
    ).toEqual([1000, elapsed]);
  },
);

test("elapsed cleanup cannot clear a newer timer installed by its save subscriber", async () => {
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  await act(async () => {
    atoms.set(trackPuzzleTimeAtom, true);
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
  });
  const newerTimer = ownedTimer(10_000);
  let replaced = false;
  const unsubscribe = treeStore.subscribe((state) => {
    if (replaced || state.puzzleSession!.attempts[0].puzzle.timeSpent !== 2000) return;
    replaced = true;
    atoms.set(puzzleTimerFamily("puzzles-test"), newerTimer);
  });
  vi.setSystemTime(11_000);
  try {
    await act(async () => window.dispatchEvent(new Event("pagehide")));
  } finally {
    unsubscribe();
  }
  expect(replaced).toBe(true);
  expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toBe(newerTimer);
  expect(storedPuzzles()[0].timeSpent).toBe(2000);
  vi.setSystemTime(15_000);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(storedPuzzles()[0].timeSpent).toBe(5000);
});

test("incomplete elapsed time resumes after a cold reload without application downtime", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(10_000);
  const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  await act(async () => {
    atoms.set(trackPuzzleTimeAtom, true);
    atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
  });
  vi.setSystemTime(10_100);
  await act(async () => root.unmount());
  expect(storedPuzzles()[0].timeSpent).toBe(1100);
  closeTreeStore("puzzles-test");
  vi.setSystemTime(110_100);
  root = createRoot(host);
  const reloaded = await renderPuzzles({ trackTime: true });
  expect(reloaded.get(puzzleTimerFamily("puzzles-test"))).toEqual(ownedTimer(109_000));
  await humanMove("c7", "c5");
  expect(storedPuzzles()[0].timeSpent).toBe(1100);
});

test.each(["beforeunload", "pagehide"] as const)(
  "%s saves elapsed duration through a real refusal and retry without requiring React unmount",
  async (event) => {
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(10_000);
    await act(async () => {
      atoms.set(trackPuzzleTimeAtom, true);
      atoms.set(puzzleTimerFamily("puzzles-test"), ownedTimer(9000));
    });
    const previous = treeStore.getState();
    const refuse = refusePuzzleTreeWrites();
    await act(async () => window.dispatchEvent(new Event(event)));
    expect(treeStore.getState()).toBe(previous);
    expect(atoms.get(puzzleTimerFamily("puzzles-test"))).toEqual(ownedTimer(9000));
    refuse.mockRestore();
    vi.setSystemTime(10_100);
    await act(async () => window.dispatchEvent(new Event(event)));
    expect(storedPuzzles()[0].timeSpent).toBe(1100);
    expect(document.querySelector('[data-testid="actual-puzzle-board"]')).not.toBeNull();
  },
);

test("legacy inference retains an old selected attempt before bounding more than 100 rows", async () => {
  const memory = (await import("@/state/store/tree")).createTreeStore();
  memory.getState().makeMove({ payload: "e4" });
  tabStorage.seed("puzzles-test", memory.getState());
  sessionStorage.setItem(
    "puzzles-test-puzzles",
    JSON.stringify([puzzleRow(), ...Array.from({ length: 105 }, () => puzzleB())]),
  );
  await renderPuzzles({ legacy: true });
  const session = treeStore.getState().puzzleSession!;
  expect(session.attempts).toHaveLength(100);
  expect(session.selectedAttemptId).toBe(session.attempts[0].attemptId);
  expect(session.attempts[0].puzzle.moves).toEqual(["e2e4", "e7e5"]);
  expect(treeStore.getState().position).toEqual([0]);
});

test("an oversized incoming puzzle reports the German quota message and leaves the current owner and tree intact", async () => {
  const translator = await catalogueI18n("de-DE");
  vi.spyOn(i18n, "t").mockImplementation(translator.t);
  await renderPriorPuzzle([puzzleRow()], 0, ["e4"]);
  const before = treeStore.getState();
  let entropy = 42;
  const themes = Array.from({ length: 128 }, () =>
    Array.from({ length: 256 }, () => {
      entropy = (Math.imul(entropy, 1664525) + 1013904223) >>> 0;
      return String.fromCharCode(32 + ((entropy >>> 16) % 90));
    }).join(""),
  );
  mocks.getPuzzle.mockResolvedValue({ ...puzzleB(), themes, moves: "g1f3 d7d5" });
  // Snapshot the completed setup write, not a value awaiting the storage debounce.
  tabStorage.flush();
  const bytes = sessionStorage.getItem("puzzles-test");
  await newPuzzle();
  expect(treeStore.getState()).toBe(before);
  expect(sessionStorage.getItem("puzzles-test")).toBe(bytes);
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    color: "danger",
    title: deDECatalogue.translation["Common.Error"],
    message: deDECatalogue.translation["Common.StorageQuotaExceeded"],
  });
  expect(mocks.playSound).not.toHaveBeenCalled();
});

test.each(["workspace", "listing"] as const)(
  "%s refusal clears the puzzle list and preserves unlabelled diagnostics",
  async (surface) => {
    const store = await renderPuzzles();
    await vi.waitFor(() =>
      expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe(
        "1",
      ),
    );
    for (const labelled of [true, false]) {
      const failure = new TauriCommandError({
        tag: "backend-error",
        category: "io",
        message: "native failure",
        ...(labelled ? { rootFailure: "missing" as const } : {}),
      });
      mocks[
        surface === "workspace" ? "getPuzzleWorkspace" : "listPuzzleDatabases"
      ].mockRejectedValue(failure);
      mocks.notificationShow.mockClear();
      await act(async () =>
        store.set(puzzleWorkspaceGenerationAtom, (generation) => generation + 1),
      );
      await vi.waitFor(() =>
        expect(mocks.notificationShow).toHaveBeenCalledWith({
          color: "danger",
          title: "Common.Error",
          message: labelled
            ? "Puzzle.LoadError.RootMissing"
            : "Common.ConfirmationError.unexpected",
        }),
      );
      expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe(
        "0",
      );
    }
  },
);

test.each(["structured", "exact"] as const)(
  "listing %s cancellation uses the exact-message notification contract",
  async (outcome) => {
    const store = await renderPriorPuzzle([puzzleRow()]);
    const selection = localStorage.getItem("puzzle-db");
    const history = storedHistoryBytes();
    mocks.notificationShow.mockClear();
    mocks.listPuzzleDatabases.mockRejectedValue(
      outcome === "structured"
        ? commandError("cancellation", "Analysis cancelled")
        : new Error("Cancellation"),
    );

    await act(async () => store.set(puzzleWorkspaceGenerationAtom, (generation) => generation + 1));

    expect(mocks.listPuzzleDatabases).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("0");
    expect(mocks.notificationShow.mock.calls).toEqual(
      outcome === "structured"
        ? [[{ color: "danger", title: "Common.Error", message: "Analysis cancelled" }]]
        : [],
    );
    expect(localStorage.getItem("puzzle-db")).toBe(selection);
    expect(storedHistoryBytes()).toBe(history);
  },
);

test.each(["permission", "child", "cancellation"] as const)(
  "listing %s keeps saved selection and puzzle history",
  async (outcome) => {
    const store = await renderPriorPuzzle([puzzleRow()]);
    const selection = localStorage.getItem("puzzle-db");
    const history = storedHistoryBytes();
    mocks.notificationShow.mockClear();
    mocks.listPuzzleDatabases.mockRejectedValue(
      new TauriCommandError({
        tag: "backend-error",
        category: outcome === "cancellation" ? "cancellation" : "permission",
        message: outcome === "cancellation" ? "Cancellation" : "I/O failure",
        ...(outcome === "permission" ? { rootFailure: "permission" as const } : {}),
      }),
    );
    await act(async () => store.set(puzzleWorkspaceGenerationAtom, (generation) => generation + 1));
    expect(mocks.notificationShow.mock.calls).toEqual(
      outcome === "cancellation"
        ? []
        : [
            [
              {
                color: "danger",
                title: "Common.Error",
                message:
                  outcome === "permission"
                    ? "Puzzle.LoadError.RootPermission"
                    : "Files.Refusal.Permission",
              },
            ],
          ],
    );
    expect(localStorage.getItem("puzzle-db")).toBe(selection);
    expect(storedHistoryBytes()).toBe(history);
  },
);

test("shows the outdated-database alert for puzzle-themes-unavailable", async () => {
  // Message is neither the old Diesel substring nor the variant Display.
  mocks.getPuzzleThemes.mockRejectedValue(
    commandError("puzzle-themes-unavailable", "native failed"),
  );
  await renderPuzzles();
  await vi.waitFor(() => {
    expect(outdatedAlert()).toBeTruthy();
  });
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each(["settled", "pending"] as const)(
  "completing a legacy puzzle stays quiet with the theme list %s",
  async (listState) => {
    const list = deferred<string[]>();
    const unavailable = commandError("puzzle-themes-unavailable", "native failed");
    if (listState === "pending") mocks.getPuzzleThemes.mockReturnValue(list.promise);
    else mocks.getPuzzleThemes.mockRejectedValue(unavailable);
    mocks.getThemesForPuzzle.mockRejectedValue(unavailable);
    mocks.getPuzzle.mockResolvedValue({ ...puzzleRow(), moves: "e2e4 e7e5" });
    const atoms = await renderPuzzles();
    await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
    await newPuzzle();
    await humanMove("e7", "e5");

    expect(storedPuzzles()[0].completion).toBe("correct");
    expect(mocks.getThemesForPuzzle).toHaveBeenCalledTimes(listState === "pending" ? 1 : 0);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    if (listState === "pending") await act(async () => list.reject(unavailable));
    expect(outdatedAlert()).toBeTruthy();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test("reports a current theme database failure without showing the unavailable alert", async () => {
  mocks.getPuzzleThemes.mockRejectedValue(commandError("database", "no such table: themes"));
  await renderPuzzles();
  await vi.waitFor(() => {
    expect(mocks.notificationShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", message: "Common.ConfirmationError.unexpected" }),
    );
  });
  expect(outdatedAlert()).toBeUndefined();
});

test("reports an ordinary missing-resource theme failure without the unavailable alert", async () => {
  mocks.getPuzzleThemes.mockRejectedValue(commandError("missing-resource", "native failed"));
  await renderPuzzles();
  await vi.waitFor(() => {
    expect(mocks.notificationShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", message: "native failed" }),
    );
  });
  expect(outdatedAlert()).toBeUndefined();
});

test("keeps a current cancelled theme request quiet", async () => {
  mocks.getPuzzleThemes.mockRejectedValue(commandError("cancellation", "Cancellation"));
  await renderPuzzles();
  await vi.waitFor(() => expect(mocks.getPuzzleThemes).toHaveBeenCalled());
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  expect(outdatedAlert()).toBeUndefined();
});

test("does not show the alert when puzzle themes load", async () => {
  mocks.getPuzzleThemes.mockResolvedValue(["fork"]);
  await renderPuzzles();
  await vi.waitFor(() => {
    expect(mocks.getPuzzleThemes).toHaveBeenCalled();
  });
  expect(outdatedAlert()).toBeUndefined();
});

test("successful puzzle requests retain the saved theme and rating range", async () => {
  mocks.getPuzzleThemes.mockResolvedValue(["fork"]);
  const store = await renderPuzzles();
  await act(async () => {
    store.set(puzzleThemeAtom, "fork");
    store.set(puzzleRatingRangeAtom, [1000, 1400]);
  });
  await vi.waitFor(() => expect(mocks.getPuzzleThemes).toHaveBeenCalled());
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')?.click();
  });
  await vi.waitFor(() =>
    expect(mocks.getPuzzle).toHaveBeenCalledWith(
      selectedDb,
      1000,
      1400,
      "fork",
      "pooled",
      null,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ),
  );
  expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-count")).toBe(
    "1",
  );
});

test("reports a current puzzle request failure", async () => {
  mocks.getPuzzleThemes.mockResolvedValue(["fork"]);
  mocks.getPuzzle.mockRejectedValue(commandError("database", "puzzle query failed"));
  await renderPuzzles();
  await vi.waitFor(() => expect(mocks.getPuzzleThemes).toHaveBeenCalled());
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')?.click();
  });
  await vi.waitFor(() =>
    expect(mocks.notificationShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", message: "Common.ConfirmationError.unexpected" }),
    ),
  );
  expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-count")).toBe(
    "0",
  );
});

test("keeps a stale puzzle request failure quiet after database replacement", async () => {
  mocks.getPuzzleThemes.mockResolvedValue(["fork"]);
  let rejectPuzzle!: (error: unknown) => void;
  mocks.getPuzzle.mockImplementation(
    () => new Promise((_resolve, reject) => (rejectPuzzle = reject)),
  );
  const store = await renderPuzzles();
  await vi.waitFor(() => expect(mocks.getPuzzleThemes).toHaveBeenCalled());
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')?.click();
  });
  await vi.waitFor(() => expect(mocks.getPuzzle).toHaveBeenCalled());
  await act(async () => store.set(selectedPuzzleDbAtom, otherDb));
  await act(async () => rejectPuzzle(commandError("database", "stale puzzle failure")));
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("keeps a stale theme failure quiet after database replacement", async () => {
  let rejectThemes!: (error: unknown) => void;
  mocks.getPuzzleThemes.mockImplementation(
    () => new Promise((_resolve, reject) => (rejectThemes = reject)),
  );
  const store = await renderPuzzles();
  await vi.waitFor(() => expect(mocks.getPuzzleThemes).toHaveBeenCalled());
  await act(async () => store.set(selectedPuzzleDbAtom, otherDb));
  await act(async () => rejectThemes(commandError("database", "stale theme failure")));
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  expect(outdatedAlert()).toBeUndefined();
});

test("unmount cancels the held native puzzle database listing", async () => {
  let signal!: AbortSignal;
  mocks.listPuzzleDatabases.mockImplementation(
    ({ signal: next }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        signal = next;
        next.addEventListener("abort", () => reject(commandError("cancellation", "cancelled")), {
          once: true,
        });
      }),
  );
  await renderPuzzles();
  await vi.waitFor(() => expect(mocks.listPuzzleDatabases).toHaveBeenCalledOnce());
  await act(async () => root.unmount());
  expect(signal.aborted).toBe(true);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("database replacement cancels held theme and puzzle requests and rejects stale publication", async () => {
  let themeSignal!: AbortSignal;
  let puzzleSignal!: AbortSignal;
  let resolvePuzzle!: (value: NativePuzzle) => void;
  mocks.getPuzzleThemes.mockImplementation(
    (_database: unknown, { signal }: { signal: AbortSignal }) => {
      themeSignal = signal;
      return new Promise(() => undefined);
    },
  );
  mocks.getPuzzle.mockImplementation(
    (
      _database: unknown,
      _min: unknown,
      _max: unknown,
      _theme: unknown,
      _pick: unknown,
      _exclude: unknown,
      { signal }: { signal: AbortSignal },
    ) => {
      puzzleSignal = signal;
      return new Promise((done) => {
        resolvePuzzle = done;
      });
    },
  );
  const store = await renderPuzzles();
  await vi.waitFor(() => expect(mocks.getPuzzleThemes).toHaveBeenCalledOnce());
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')?.click();
  });
  await vi.waitFor(() => expect(mocks.getPuzzle).toHaveBeenCalledOnce());
  await act(async () => store.set(selectedPuzzleDbAtom, otherDb));
  expect(themeSignal.aborted).toBe(true);
  expect(puzzleSignal.aborted).toBe(true);
  resolvePuzzle({
    id: 99,
    fen: "8/8/8/8/8/8/8/8 w - - 0 1",
    moves: "e2e4",
    rating: 1200,
    rating_deviation: 10,
    popularity: 1,
    nb_plays: 1,
  });
  await act(async () => Promise.resolve());
  expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-count")).toBe(
    "0",
  );
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("puzzle or database replacement cancels completed-theme ownership and refuses stale themes", async () => {
  mocks.getPuzzleThemes.mockResolvedValue(["fork"]);
  mocks.getPuzzle.mockResolvedValue({
    id: 1,
    fen: INITIAL_FEN,
    moves: "e2e4 e7e5",
    rating: 1200,
    rating_deviation: 10,
    popularity: 1,
    nb_plays: 1,
  });
  let completedSignal!: AbortSignal;
  let resolveThemes!: (value: string[]) => void;
  mocks.getThemesForPuzzle.mockImplementation(
    (_database: unknown, _id: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise((done) => {
        completedSignal = signal;
        resolveThemes = done;
      }),
  );
  const store = await renderPuzzles();
  await vi.waitFor(() => expect(mocks.getPuzzleThemes).toHaveBeenCalledOnce());
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')?.click();
  });
  await vi.waitFor(() =>
    expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-count")).toBe(
      "1",
    ),
  );
  await act(async () => {
    mocks.board!.movable!.events!.after!("e7", "e5", { premove: false });
  });
  await vi.waitFor(() => expect(mocks.getThemesForPuzzle).toHaveBeenCalledOnce());
  await act(async () => store.set(selectedPuzzleDbAtom, otherDb));
  expect(completedSignal.aborted).toBe(true);
  resolveThemes(["stale-theme"]);
  await act(async () => Promise.resolve());
  expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-themes")).toBe(
    "",
  );
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each([
  ["drawn from the previously selected database", selectedDb, false],
  ["of unknown source", null, false],
  ["drawn from the newly selected database", otherDb, true],
] as const)(
  "completing an attempt %s after a database switch requests themes only when its recorded database is selected",
  async (_name, source, looksUp) => {
    mocks.listPuzzleDatabases.mockResolvedValue(listing([selectedDatabase, otherDatabase]));
    mocks.getThemesForPuzzle.mockResolvedValue(["themeFromOtherDb"]);
    const atoms = await renderPriorPuzzle([puzzleRow()], 0, ["e4"], source);
    await act(async () => atoms.set(jumpToNextPuzzleAtom, false));
    await act(async () => atoms.set(selectedPuzzleDbAtom, otherDb));
    expect(storedPuzzles().map((row) => [row.id, row.completion])).toEqual([[10, "incomplete"]]);

    await humanMove("e7", "e5");
    await act(async () => Promise.resolve());

    expect(storedPuzzles()[0].completion).toBe("correct");
    expect(mocks.getThemesForPuzzle.mock.calls.map((call) => [call[0], call[1]])).toEqual(
      looksUp ? [[otherDb, 10]] : [],
    );
    expect(storedPuzzles()[0].themes).toEqual(looksUp ? ["themeFromOtherDb"] : undefined);
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-themes"),
    ).toBe(looksUp ? "themeFromOtherDb" : "");
  },
);

test("another workspace ends the offline practice session even when the board cannot be cleared", async () => {
  const store = await renderPuzzles();
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe(selectedDb.id);
  });
  const sessionId = await openOfflineSession();
  mocks.getPuzzleWorkspace.mockResolvedValue(otherWorkspace);
  mocks.listPuzzleDatabases.mockResolvedValue(listing([otherDatabase]));
  const refused = refusePuzzleTreeWrites();
  try {
    await act(async () => {
      store.set(puzzleWorkspaceGenerationAtom, store.get(puzzleWorkspaceGenerationAtom) + 1);
    });
    await vi.waitFor(() => expect(mocks.coachPracticeSessionEnd).toHaveBeenCalledWith(sessionId));
  } finally {
    refused.mockRestore();
  }
});

test("retains a stored database across workspace switches and restores it on return", async () => {
  const store = await renderPuzzles();
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe(selectedDb.id);
  });

  const sessionId = await openOfflineSession();
  mocks.getPuzzleWorkspace.mockResolvedValue(otherWorkspace);
  mocks.listPuzzleDatabases.mockResolvedValue(listing([otherDatabase]));
  await act(async () => {
    store.set(puzzleWorkspaceGenerationAtom, store.get(puzzleWorkspaceGenerationAtom) + 1);
  });

  expect(
    document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
  ).toBe("none");
  // Another workspace is another practice session.
  await vi.waitFor(() => expect(mocks.coachPracticeSessionEnd).toHaveBeenCalledWith(sessionId));
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("1");
  });
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
  expect(mocks.getPuzzleThemes).toHaveBeenCalledTimes(1);

  mocks.getPuzzleWorkspace.mockResolvedValue(workspace);
  mocks.listPuzzleDatabases.mockResolvedValue(listing([selectedDatabase]));
  await act(async () => {
    store.set(puzzleWorkspaceGenerationAtom, store.get(puzzleWorkspaceGenerationAtom) + 1);
  });

  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe(selectedDb.id);
  });
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
  expect(mocks.getPuzzleThemes).toHaveBeenCalledTimes(2);
});

test.each([
  ["missing", () => mocks.listPuzzleDatabases.mockResolvedValue(listing([]))],
  ["offline", () => mocks.listPuzzleDatabases.mockRejectedValue(new Error("offline"))],
])("keeps the stored database but does not use it when the listing is %s", async (_case, setup) => {
  setup();
  const store = await renderPuzzles();

  await vi.waitFor(() => expect(mocks.listPuzzleDatabases).toHaveBeenCalled());
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
  expect(
    document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
  ).toBe("none");
  expect(mocks.getPuzzleThemes).not.toHaveBeenCalled();
  expect(
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')?.disabled,
  ).toBe(true);
});

test("ignores a stale workspace listing after a newer generation restores the selection", async () => {
  const store = await renderPuzzles();
  await vi.waitFor(() => expect(mocks.getPuzzleThemes).toHaveBeenCalledTimes(1));

  let finishStaleListing: (databases: PuzzleDatabaseListing) => void = () => undefined;
  mocks.getPuzzleWorkspace.mockResolvedValue(otherWorkspace);
  mocks.listPuzzleDatabases.mockImplementation(
    () =>
      new Promise<PuzzleDatabaseListing>((resolve) => {
        finishStaleListing = resolve;
      }),
  );
  await act(async () => {
    store.set(puzzleWorkspaceGenerationAtom, store.get(puzzleWorkspaceGenerationAtom) + 1);
  });
  expect(
    document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
  ).toBe("none");

  mocks.getPuzzleWorkspace.mockResolvedValue(workspace);
  mocks.listPuzzleDatabases.mockResolvedValue(listing([selectedDatabase]));
  await act(async () => {
    store.set(puzzleWorkspaceGenerationAtom, store.get(puzzleWorkspaceGenerationAtom) + 1);
  });
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe(selectedDb.id);
  });

  await act(async () => finishStaleListing(listing([otherDatabase])));
  expect(
    document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
  ).toBe(selectedDb.id);
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
});

test("the real download and picker keep the new workspace inventory when an old download listing arrives", async () => {
  mocks.realAddPuzzle = true;
  const manifest = {
    title: "Lichess",
    description: "Tactics catalogue",
    storageSize: 42,
    puzzleCount: 3,
    downloadLink: "https://example.test/tactics.db3",
    sha256: "a".repeat(64),
    signature: "signature",
  };
  const destination = { id: { id: "destination-in-a" }, kind: "path" };
  mocks.getDefaultPuzzleDatabases.mockResolvedValue([manifest]);
  mocks.issuePuzzleDownloadDestination.mockResolvedValue(destination);
  mocks.downloadFile.mockResolvedValue(undefined);
  const store = await renderPuzzles();
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe(selectedDb.id);
  });

  const staleListing = deferred<PuzzleDatabaseListing>();
  const previewListing = deferred<PuzzleDatabaseListing>();
  const parentListing = deferred<PuzzleDatabaseListing>();
  const databaseSelect = () =>
    document.querySelector<HTMLInputElement>('[placeholder="Puzzle.SelectDatabase"]')!;
  const options = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
      (option) => option.textContent,
    );
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

  try {
    await act(async () => databaseSelect().click());
    await act(async () => {
      document.querySelector<HTMLElement>('[role="option"][value="add"]')!.click();
    });
    await vi.waitFor(() => {
      expect(mocks.addPuzzleProps?.opened).toBe(true);
      expect(mocks.getDefaultPuzzleDatabases).toHaveBeenCalledOnce();
      expect(dialog()?.textContent).toContain("Common.Install");
    });
    mocks.listPuzzleDatabases.mockReturnValueOnce(staleListing.promise);
    await act(async () => {
      [...dialog()!.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Common.Install")!
        .click();
    });
    await vi.waitFor(() => expect(mocks.listPuzzleDatabases).toHaveBeenCalledTimes(2));
    expect(mocks.downloadFile).toHaveBeenCalledExactlyOnceWith(
      defaultPuzzleDatabaseProgressId(manifest.downloadLink),
      manifest.downloadLink,
      destination,
      "Lichess.db3",
      null,
      "prepared-ticket",
      { sha256: manifest.sha256, signature: manifest.signature },
    );

    mocks.issuePuzzleWorkspace.mockResolvedValue({
      status: "activated",
      descriptor: otherWorkspace,
    });
    mocks.getPuzzleWorkspace.mockResolvedValue(otherWorkspace);
    // The picker preview starts synchronously before the parent's generation effect lists B.
    // Hold both so the preview must publish B after the new generation has rendered.
    mocks.listPuzzleDatabases
      .mockReturnValueOnce(previewListing.promise)
      .mockReturnValueOnce(parentListing.promise);
    await act(async () => {
      [...dialog()!.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent === "Puzzle.ChooseLocalFolder")!
        .click();
    });
    await vi.waitFor(() => expect(mocks.listPuzzleDatabases).toHaveBeenCalledTimes(4));
    expect(mocks.issuePuzzleWorkspace).toHaveBeenCalledOnce();
    await act(async () => previewListing.resolve(listing([otherDatabase])));
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("1");
    await act(async () => databaseSelect().click());
    expect(options()).toContain("Other");
    expect(options()).not.toContain("Tactics");
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe("none");

    await act(async () => parentListing.resolve(listing([otherDatabase])));
    await act(async () => staleListing.resolve(listing([selectedDatabase])));
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe("none");
    expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
    expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("1");
    expect(options()).toContain("Other");
    expect(options()).not.toContain("Tactics");
    expect(
      document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')?.disabled,
    ).toBe(true);
    await newPuzzle();
    expect(mocks.getPuzzle).not.toHaveBeenCalled();
    expect(mocks.notificationShow).not.toHaveBeenCalled();
    expect(mocks.cancelDownload).not.toHaveBeenCalled();
    expect(mocks.cancelDownloadForProgress).not.toHaveBeenCalled();
  } finally {
    // Settle the real download job and pending native adapters even if an assertion fails.
    await act(async () => {
      previewListing.resolve(listing([otherDatabase]));
      parentListing.resolve(listing([otherDatabase]));
      staleListing.resolve(listing([selectedDatabase]));
    });
  }
});

test("an unchanged-workspace download refresh publishes the new inventory", async () => {
  const store = await renderPuzzles();
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe(selectedDb.id);
  });

  mocks.listPuzzleDatabases.mockResolvedValue(listing([selectedDatabase, otherDatabase]));
  await act(async () => mocks.addPuzzleProps!.refreshPuzzleDbs());

  expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("2");
  expect(
    document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
  ).toBe(selectedDb.id);
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
});

test("an aborted child refresh cannot publish its database inventory", async () => {
  const store = await renderPuzzles();
  await vi.waitFor(() => {
    expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("1");
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe(selectedDb.id);
  });

  const held = deferred<PuzzleDatabaseListing>();
  mocks.listPuzzleDatabases.mockReturnValueOnce(held.promise);
  const controller = new AbortController();
  const refresh = mocks.addPuzzleProps!.refreshPuzzleDbs(controller.signal);
  expect(mocks.listPuzzleDatabases).toHaveBeenLastCalledWith({ signal: controller.signal });
  controller.abort();
  await act(async () => {
    held.resolve(listing([selectedDatabase, otherDatabase]));
    await refresh;
  });

  expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("1");
  expect(
    document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
  ).toBe(selectedDb.id);
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
});

test("successful deletion clears the selected puzzle session and closes the modal", async () => {
  sessionStorage.setItem(
    "puzzles-test-puzzles",
    JSON.stringify([
      puzzleRow({ fen: "8/8/8/8/8/8/8/K6k w - - 0 1", moves: ["a1a2"], completion: "correct" }),
    ]),
  );
  const store = await renderPuzzles();
  await act(async () => {
    store.set(trackPuzzleTimeAtom, true);
    store.set(puzzleTimerFamily("puzzles-test"), ownedTimer(123));
  });

  const sessionId = await openOfflineSession();

  await openAndConfirmDeletion();
  // The deleted database's practice session ends with it.
  await vi.waitFor(() => expect(mocks.coachPracticeSessionEnd).toHaveBeenCalledWith(sessionId));

  await vi.waitFor(() => {
    expect(mocks.deletePuzzleDatabase).toHaveBeenCalledWith(selectedDb);
    expect(store.get(selectedPuzzleDbAtom)).toBeNull();
    expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-count")).toBe(
      "0",
    );
  });
  expect(store.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
  expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("0");
  expect(document.querySelector('[data-testid="confirm-delete"]')).toBeNull();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("database deletion stays silent for the exact Cancellation message", async () => {
  mocks.deletePuzzleDatabase.mockRejectedValue(new Error("Cancellation"));
  const atoms = await renderPuzzles();

  await openAndConfirmDeletion();

  expect(mocks.deletePuzzleDatabase).toHaveBeenCalledExactlyOnceWith(selectedDb);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  expect(atoms.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
  expect(document.querySelector('[data-testid="confirm-delete"]')).not.toBeNull();
});

test("database deletion reports the puzzle-domain missing-root message", async () => {
  mocks.deletePuzzleDatabase.mockRejectedValue(
    new TauriCommandError({
      tag: "backend-error",
      category: "io",
      message: "raw missing root diagnostic",
      rootFailure: "missing",
    }),
  );
  await renderPuzzles();

  await openAndConfirmDeletion();

  expect(mocks.deletePuzzleDatabase).toHaveBeenCalledExactlyOnceWith(selectedDb);
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    title: "Common.Error",
    message: "Puzzle.LoadError.RootMissing",
    color: "danger",
  });
});

test("pre-delete failure preserves selection, list, session, timer and modal", async () => {
  const failure = commandError("io", "delete failed before removal");
  mocks.deletePuzzleDatabase.mockRejectedValue(failure);
  sessionStorage.setItem(
    "puzzles-test-puzzles",
    JSON.stringify([
      puzzleRow({ fen: "8/8/8/8/8/8/8/K6k w - - 0 1", moves: ["a1a2"], completion: "correct" }),
    ]),
  );
  const store = await renderPuzzles();
  await act(async () => {
    store.set(trackPuzzleTimeAtom, true);
    store.set(puzzleTimerFamily("puzzles-test"), ownedTimer(123));
  });

  await openAndConfirmDeletion();

  await vi.waitFor(() => expect(mocks.notificationShow).toHaveBeenCalled());
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
  expect(store.get(puzzleTimerFamily("puzzles-test"))).toEqual(ownedTimer(123));
  expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-count")).toBe(
    "1",
  );
  expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("1");
  expect(document.querySelector('[data-testid="confirm-delete"]')).toBeTruthy();
});

test("applied deletion converges state, closes the modal and still reports cleanup failure", async () => {
  const applied = commandError(
    "partial-removal",
    "Partially removed: 1 entries were deleted before failing: conflict",
  );
  mocks.deletePuzzleDatabase.mockRejectedValue(applied);
  sessionStorage.setItem(
    "puzzles-test-puzzles",
    JSON.stringify([
      puzzleRow({ fen: "8/8/8/8/8/8/8/K6k w - - 0 1", moves: ["a1a2"], completion: "correct" }),
    ]),
  );
  const store = await renderPuzzles();
  await act(async () => {
    store.set(trackPuzzleTimeAtom, true);
    store.set(puzzleTimerFamily("puzzles-test"), ownedTimer(123));
  });

  await openAndConfirmDeletion();

  await vi.waitFor(() => {
    expect(store.get(selectedPuzzleDbAtom)).toBeNull();
    expect(mocks.notificationShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger", message: applied.message }),
    );
  });
  expect(store.get(puzzleTimerFamily("puzzles-test"))).toBeNull();
  expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-count")).toBe(
    "0",
  );
  expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("0");
  expect(document.querySelector('[data-testid="confirm-delete"]')).toBeNull();
});

test("landed deletion does not clear a concurrently selected different database", async () => {
  mocks.listPuzzleDatabases.mockResolvedValue(listing([selectedDatabase, otherDatabase]));
  let finishDeletion: () => void = () => undefined;
  mocks.deletePuzzleDatabase.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishDeletion = resolve;
      }),
  );
  const store = await renderPuzzles();

  await openAndConfirmDeletion();
  await act(async () => store.set(selectedPuzzleDbAtom, otherDb));
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe(otherDb.id);
  });

  let finishPuzzle: (puzzle: NativePuzzle) => void = () => undefined;
  mocks.getPuzzle.mockImplementation(
    () =>
      new Promise<NativePuzzle>((resolve) => {
        finishPuzzle = (puzzle) => resolve(puzzle);
      }),
  );
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="Puzzle.NewPuzzle"]')?.click();
  });
  await vi.waitFor(() =>
    expect(mocks.getPuzzle).toHaveBeenCalledWith(
      otherDb,
      expect.any(Number),
      expect.any(Number),
      null,
      "pooled",
      null,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ),
  );

  await act(async () => {
    finishDeletion();
    finishPuzzle({
      id: 7,
      fen: "8/8/8/8/8/8/8/K6k w - - 0 1",
      moves: "a1a2",
      rating: 1200,
      rating_deviation: 50,
      popularity: 1,
      nb_plays: 1,
    });
    await Promise.resolve();
  });

  await vi.waitFor(() => {
    expect(store.get(selectedPuzzleDbAtom)).toEqual(otherDb);
    expect(document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-count")).toBe(
      "1",
    );
  });
  expect(
    document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
  ).toBe(otherDb.id);
  expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("1");
  expect(document.querySelector('[data-testid="confirm-delete"]')).toBeNull();
});

test("landed deletion clears its retained selection after the workspace view switches", async () => {
  let finishDeletion: () => void = () => undefined;
  mocks.deletePuzzleDatabase.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishDeletion = resolve;
      }),
  );
  const store = await renderPuzzles();
  await openAndConfirmDeletion();

  mocks.getPuzzleWorkspace.mockResolvedValue(otherWorkspace);
  mocks.listPuzzleDatabases.mockResolvedValue(listing([otherDatabase]));
  await act(async () => {
    store.set(puzzleWorkspaceGenerationAtom, store.get(puzzleWorkspaceGenerationAtom) + 1);
  });
  await vi.waitFor(() => {
    expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe("none");
  });

  await act(async () => finishDeletion());

  await vi.waitFor(() => expect(store.get(selectedPuzzleDbAtom)).toBeNull());
  expect(document.querySelector('[data-testid="puzzle-database-count"]')?.textContent).toBe("1");
  expect(document.querySelector('[data-testid="confirm-delete"]')).toBeNull();
});

/** The analysis tab's tree and the moves of its main line. */
function openedAnalysis(store: ReturnType<typeof createStore>) {
  const tab = store.get(tabsAtom).find((candidate) => candidate.type === "analysis")!;
  const { state } = deserializeStorageValue<{ state: TreeState }>(
    sessionStorage.getItem(tab.value)!,
  )!;
  const moves: (string | null)[] = [];
  for (let node = state.root.children[0]; node; node = node.children[0]) moves.push(node.san);
  return { state, moves };
}

const promotionPuzzle = puzzleRow({
  fen: "7k/4P3/8/8/8/K7/8/7r b - - 0 40",
  moves: ["h1h2", "e7e8q", "h8g7", "e8e5"],
});

test.each([
  ["a promotion in its solution", promotionPuzzle, ["Rh2", "e8=Q+", "Kg7", "Qe5+"], "white"],
  ["no promotion", puzzleRow(), ["e4", "e5"], "black"],
] as const)(
  "Analyze Position opens every move of a puzzle with %s",
  async (_name, puzzle, line, orientation) => {
    const initial = defaultTree();
    initial.puzzleSession = testSession([{ ...puzzle, completion: "correct" }]);
    // The cursor stands on the opening move the puzzle loaded with.
    const opened = uciLineTree(puzzle.fen, puzzle.moves.slice(0, 1), "white");
    const store = await renderPuzzles({
      initial: { ...initial, root: opened.root, headers: opened.headers, position: [0] },
    });

    await act(async () => {
      analyzeButton().click();
    });

    const { state, moves } = openedAnalysis(store);
    expect(moves).toEqual(line);
    expect(state.root.fen).toBe(puzzle.fen);
    expect(state.headers.orientation).toBe(orientation);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

const longPuzzle = puzzleRow({ moves: ["e2e4", "e7e5", "g1f3", "b8c6"] });

test("Analyze Position stays shut on an open puzzle, also after a right move, and says why", async () => {
  const store = await renderPriorPuzzle([longPuzzle], 0, ["e4"]);
  const expectShut = () => {
    expect(analyzeButton().disabled).toBe(true);
    analyzeButton().click();
    expect(store.get(tabsAtom).some((tab) => tab.type === "analysis")).toBe(false);
  };

  await act(async () => expectShut());
  expect(analyzeButton().getAttribute("aria-description")).toBe("Puzzle.AnalyzePosition.Locked");
  // A disabled button gets no pointer events, so IconAction's wrapper shows the tooltip.
  await expectHoverTooltip(
    analyzeButton().parentElement!,
    "Puzzle.AnalyzePosition\nPuzzle.AnalyzePosition.Locked",
  );

  await humanMove("e7", "e5");
  expect(treeStore.getState().currentNode().san).toBe("Nf3");
  expect(storedPuzzles()[0].completion).toBe("incomplete");
  await act(async () => expectShut());

  // Without a database a result would not open it either, so the reason goes.
  await act(async () => store.set(selectedPuzzleDbAtom, null));
  expect(analyzeButton().disabled).toBe(true);
  expect(analyzeButton().hasAttribute("aria-description")).toBe(false);
});

test.each([
  ["a wrong move", "incorrect", () => humanMove("a7", "a6")],
  ["a hint", "incorrect", () => act(async () => hintButton().click())],
  [
    "the shown solution",
    "incorrect",
    async () => {
      // View Solution plays from the puzzle's own position, not from after the first move.
      await act(async () => treeStore.getState().setStart([]));
      await act(async () => solutionButton().click());
    },
  ],
  [
    "a solve",
    "correct",
    async () => {
      await humanMove("e7", "e5");
      await humanMove("b8", "c6");
    },
  ],
] as const)("Analyze Position opens the full line after %s", async (_name, completion, end) => {
  const store = await renderPriorPuzzle([longPuzzle], 0, ["e4"]);
  // A solve would otherwise load the next puzzle, which is open again.
  await act(async () => store.set(jumpToNextPuzzleAtom, false));
  expect(analyzeButton().disabled).toBe(true);

  await end();

  expect(storedPuzzles()[0].completion).toBe(completion);
  expect(analyzeButton().disabled).toBe(false);
  expect(analyzeButton().hasAttribute("aria-description")).toBe(false);
  await expectHoverTooltip(analyzeButton(), "Puzzle.AnalyzePosition");
  await act(async () => analyzeButton().click());
  expect(openedAnalysis(store).moves).toEqual(["e4", "e5", "Nf3", "Nc6"]);
});

async function openDatabaseList() {
  await act(async () =>
    document.querySelector<HTMLInputElement>('[placeholder="Puzzle.SelectDatabase"]')!.click(),
  );
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
}

test("choosing the selected puzzle database again keeps it, and another one or Add new still works", async () => {
  mocks.listPuzzleDatabases.mockResolvedValue(listing([selectedDatabase, otherDatabase]));
  const store = await renderPuzzles();
  const choose = async (label: string) => {
    const options = await openDatabaseList();
    await act(async () => options.find((option) => option.textContent === label)!.click());
  };

  await choose("Tactics");
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
  await choose("+ Common.AddNew");
  expect(mocks.addPuzzleProps?.opened).toBe(true);
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
  await choose("Other");
  expect(store.get(selectedPuzzleDbAtom)).toEqual(otherDb);
});

test("an unusable puzzle file is shown with its problem and cannot be chosen", async () => {
  mocks.listPuzzleDatabases.mockResolvedValue(
    listing(
      [selectedDatabase],
      [
        { title: "Games.db3", problem: "not-puzzle-database" },
        { title: "Copy.db3", problem: "damaged" },
        { title: "Busy.db3", problem: "busy" },
        { title: "Locked.db3", problem: "unreadable" },
      ],
    ),
  );
  const store = await renderPuzzles();
  const options = await openDatabaseList();

  expect(options.map((option) => option.textContent)).toEqual([
    "Tactics",
    "Games (Puzzle.DatabaseProblem.NotPuzzleDatabase)",
    "Copy (Puzzle.DatabaseProblem.Damaged)",
    "Busy (Puzzle.DatabaseProblem.Busy)",
    "Locked (Puzzle.DatabaseProblem.Unreadable)",
    "+ Common.AddNew",
  ]);
  expect(options.map((option) => option.hasAttribute("data-combobox-disabled"))).toEqual([
    false,
    true,
    true,
    true,
    true,
    false,
  ]);
  await act(async () => options[1].click());
  expect(store.get(selectedPuzzleDbAtom)).toEqual(selectedDb);
  // The catalog cards see only usable databases, so a broken file never counts as installed.
  expect(mocks.addPuzzleProps?.puzzleDbs).toEqual([selectedDatabase]);
  await newPuzzle();
  expect(mocks.getPuzzle).toHaveBeenCalledOnce();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each([
  ["may be an unusable file", [{ title: "Tactics.db3", problem: "busy" }], 1],
  ["is gone", [], 0],
] as const)(
  "a listing in which the selected database %s decides whether its puzzles stay",
  async (_name, unusable, kept) => {
    const store = await renderPriorPuzzle([puzzleRow()]);
    mocks.listPuzzleDatabases.mockResolvedValue(listing([otherDatabase], [...unusable]));
    await act(async () => store.set(puzzleWorkspaceGenerationAtom, (generation) => generation + 1));

    expect(storedPuzzles()).toHaveLength(kept);
    expect(
      document.querySelector('[data-testid="puzzle-state"]')?.getAttribute("data-database"),
    ).toBe("none");
  },
);

const nativePuzzle = (id: number, rating: number): NativePuzzle => ({
  id,
  fen: INITIAL_FEN,
  moves: "e2e4 e7e5",
  rating,
  rating_deviation: 50,
  popularity: 1,
  nb_plays: 1,
});
const drawnRanges = () =>
  mocks.getPuzzle.mock.calls.map(([, min, max, , pick]) => [min, max, pick]);

const excludedIds = () => mocks.getPuzzle.mock.calls.map(([, , , , , exclude]) => exclude);

async function renderProgressive(
  rating: number,
  completion: Puzzle["completion"] = "correct",
  source: PathRef | null = selectedDb,
) {
  const store = await renderPriorPuzzle(
    [puzzleRow({ rating, completion })],
    undefined,
    undefined,
    source,
  );
  await act(async () => {
    store.set(puzzleRatingRangeAtom, [1000, 1500]);
    store.set(progressivePuzzlesAtom, true);
  });
  return store;
}

test("Progressive climbs from a solved puzzle, holds the level of a skipped one and leaves the player's own rating range alone", async () => {
  const store = await renderProgressive(1200);
  mocks.getPuzzle
    .mockResolvedValueOnce(nativePuzzle(21, 1280))
    .mockResolvedValueOnce(nativePuzzle(22, 1350));

  await newPuzzle();
  await newPuzzle();

  expect(drawnRanges()).toEqual([
    [1250, 1300, "single"],
    [1230, 1330, "single"],
  ]);
  expect(store.get(puzzleRatingRangeAtom)).toEqual([1000, 1500]);
  expect(JSON.parse(localStorage.getItem("puzzle-ratings")!)).toEqual([1000, 1500]);

  await act(async () => store.set(progressivePuzzlesAtom, false));
  await newPuzzle();
  expect(drawnRanges().at(-1)).toEqual([1000, 1500, "pooled"]);
});

test("Progressive climbs from a puzzle rated 0 too", async () => {
  await renderProgressive(0);
  mocks.getPuzzle.mockRejectedValue(commandError("no-puzzles", "No puzzles"));
  await newPuzzle();
  expect(drawnRanges()).toEqual([
    [50, 100, "single"],
    [1, 65_535, "easiest"],
  ]);
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    color: "warning",
    message: "Puzzle.NoHarderPuzzle",
  });
});

test("Progressive takes the next harder puzzle when its step holds none", async () => {
  await renderProgressive(2700);
  mocks.getPuzzle
    .mockRejectedValueOnce(commandError("no-puzzles", "No puzzles"))
    .mockResolvedValueOnce(nativePuzzle(21, 2950));

  await newPuzzle();

  expect(drawnRanges()).toEqual([
    [2750, 2800, "single"],
    [2701, 65_535, "easiest"],
  ]);
  expect(storedPuzzles().map((puzzle) => puzzle.rating)).toEqual([2700, 2950]);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each([
  ["Progressive at the hardest puzzle", true, 2, "Puzzle.NoHarderPuzzle"],
  ["an empty rating range", false, 1, "Puzzle.NoPuzzles"],
] as const)("%s says so and keeps the puzzle", async (_name, progressive, requests, message) => {
  const store = await renderProgressive(3000);
  await act(async () => store.set(progressivePuzzlesAtom, progressive));
  mocks.getPuzzle.mockRejectedValue(commandError("no-puzzles", "No puzzles"));

  await newPuzzle();

  expect(mocks.getPuzzle).toHaveBeenCalledTimes(requests);
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({ color: "warning", message });
  expect(storedPuzzles()).toHaveLength(1);
});

test.each([
  ["incorrect", [1100, 1150, "single"]],
  ["incomplete", [1150, 1250, "single"]],
] as const)("Progressive after an %s puzzle does not climb", async (completion, range) => {
  await renderProgressive(1200, completion);
  mocks.getPuzzle.mockResolvedValueOnce(nativePuzzle(21, range[0]));

  await newPuzzle();

  expect(drawnRanges()).toEqual([range]);
  expect(storedPuzzles().map((puzzle) => puzzle.rating)).toEqual([1200, range[0]]);
});

test("Progressive steps down after a hint, which counts as a miss", async () => {
  await renderProgressive(1200, "incomplete");
  await act(async () => {
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent === "Puzzle.GetAHint")!
      .click();
  });
  expect(storedPuzzles()[0].completion).toBe("incorrect");
  mocks.getPuzzle.mockResolvedValueOnce(nativePuzzle(21, 1120));

  await newPuzzle();

  expect(drawnRanges()).toEqual([[1100, 1150, "single"]]);
});

test("Progressive takes the next easier puzzle when the step down holds none", async () => {
  await renderProgressive(1200, "incorrect");
  mocks.getPuzzle
    .mockRejectedValueOnce(commandError("no-puzzles", "No puzzles"))
    .mockResolvedValueOnce(nativePuzzle(21, 900));

  await newPuzzle();

  expect(drawnRanges()).toEqual([
    [1100, 1150, "single"],
    [0, 1199, "hardest"],
  ]);
  expect(storedPuzzles().map((puzzle) => puzzle.rating)).toEqual([1200, 900]);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("Progressive stays at the level of the easiest puzzle after a miss, with another puzzle", async () => {
  await renderProgressive(30, "incorrect");
  mocks.getPuzzle
    .mockRejectedValueOnce(commandError("no-puzzles", "No puzzles"))
    .mockResolvedValueOnce(nativePuzzle(21, 30));

  await newPuzzle();

  // No request leaves the ratings the native side accepts.
  expect(drawnRanges()).toEqual([
    [0, 29, "hardest"],
    [0, 80, "single"],
  ]);
  expect(excludedIds()).toEqual([10, 10]);
  expect(storedPuzzles().map((puzzle) => puzzle.id)).toEqual([10, 21]);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each([
  ["another database", otherDb],
  ["an unknown database", null],
])("Progressive leaves out no puzzle when the last one is from %s", async (_name, source) => {
  mocks.listPuzzleDatabases.mockResolvedValue(listing([selectedDatabase, otherDatabase]));
  await renderProgressive(1200, "incomplete", source);
  mocks.getPuzzle.mockResolvedValue(nativePuzzle(10, 1210));

  await newPuzzle();

  expect(excludedIds()).toEqual([null]);
  expect(storedPuzzles().map((puzzle) => puzzle.rating)).toEqual([1200, 1210]);
});

test.each([
  [
    65_480,
    [
      [65_530, 65_535, "single"],
      [65_481, 65_535, "easiest"],
    ],
  ],
  [65_535, []],
] as const)(
  "Progressive asks for no rating above the highest one after %s",
  async (rating, ranges) => {
    await renderProgressive(rating);
    mocks.getPuzzle.mockRejectedValue(commandError("no-puzzles", "No puzzles"));
    await newPuzzle();
    expect(drawnRanges()).toEqual(ranges);
    expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
      color: "warning",
      message: "Puzzle.NoHarderPuzzle",
    });
  },
);

test.each([
  [
    "skipped",
    "incomplete",
    [
      [1150, 1250, "single"],
      [1201, 65_535, "easiest"],
      [0, 1199, "hardest"],
    ],
  ],
  [
    "missed",
    "incorrect",
    [
      [1100, 1150, "single"],
      [0, 1199, "hardest"],
      [1150, 1250, "single"],
      [1201, 65_535, "easiest"],
    ],
  ],
] as const)(
  "Progressive says so when a %s puzzle is the only one",
  async (_name, completion, ranges) => {
    await renderProgressive(1200, completion);
    mocks.getPuzzle.mockRejectedValue(commandError("no-puzzles", "No puzzles"));

    await newPuzzle();

    expect(drawnRanges()).toEqual(ranges);
    expect(storedPuzzles()).toHaveLength(1);
    expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
      color: "warning",
      message: "Puzzle.NoPuzzles",
    });
  },
);

test("Progressive reports another failure at once and asks nothing more for a replaced database", async () => {
  const store = await renderProgressive(1200);
  mocks.getPuzzle.mockRejectedValueOnce(commandError("database", "puzzle query failed"));
  await newPuzzle();
  expect(mocks.getPuzzle).toHaveBeenCalledOnce();
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: "Common.ConfirmationError.unexpected" }),
  );

  mocks.getPuzzle.mockClear();
  mocks.notificationShow.mockClear();
  const band = deferred<NativePuzzle>();
  mocks.getPuzzle.mockReturnValueOnce(band.promise);
  await newPuzzle();
  await act(async () => store.set(selectedPuzzleDbAtom, otherDb));
  await act(async () => band.reject(commandError("no-puzzles", "No puzzles")));
  expect(mocks.getPuzzle).toHaveBeenCalledOnce();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test.each([
  {
    locale: "de-DE" as const,
    expectedFork: "Gabel",
    expectedQueenEndgame: "Endspiele: Dame",
  },
  {
    locale: "en-US" as const,
    expectedFork: "Fork",
    expectedQueenEndgame: "Endgames: Queen",
  },
])(
  "completed local puzzle badges show translated theme labels and motif tooltips in $locale",
  async ({ locale, expectedFork, expectedQueenEndgame }) => {
    const instance = await catalogueI18n(locale);
    i18nOverride.t = instance.t.bind(instance) as (key: string) => string;
    mocks.language = locale;
    try {
      const completed: Puzzle = {
        ...puzzleRow(),
        completion: "correct",
        themes: ["fork", "queenEndgame", "custom_theme"],
      };
      await renderPriorPuzzle([completed], 0, ["e4"]);
      const badges = [...document.querySelectorAll<HTMLElement>(".mantine-Badge-root")];
      expect(badges.map((badge) => badge.textContent)).toEqual([
        expectedFork,
        expectedQueenEndgame,
        "Custom Theme",
      ]);
      expect(badges[0].getAttribute("data-tooltip")).toBe(
        instance.t("Training.MotifDescription.fork"),
      );
      expect(badges[0].getAttribute("aria-description")).toBe(
        instance.t("Training.MotifDescription.fork"),
      );
      expect(badges[2].hasAttribute("data-tooltip")).toBe(false);
    } finally {
      i18nOverride.t = null;
      mocks.language = "en-US";
    }
  },
);
