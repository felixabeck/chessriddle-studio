// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  CalendarEvent,
  MaterialFileInfo,
  TrainingMaterial,
  TrainingReview,
  TrainingSessionNote,
} from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  tauri: {
    notebookGetTrainingPlan: vi.fn(),
    notebookListMaterials: vi.fn(),
    notebookListCalendar: vi.fn(),
    notebookEarlierMonthlyRatings: vi.fn(),
    coachReadMaterialFile: vi.fn(),
    coachSaveMaterialText: vi.fn(),
    notebookGetGameNote: vi.fn(),
    notebookListMistakeCategories: vi.fn(),
    notebookListEntries: vi.fn(),
    notebookSaveGameNote: vi.fn(),
    notebookGetTrainingReview: vi.fn(),
    notebookCreateEntry: vi.fn(),
    notebookSaveTrainingPlan: vi.fn(),
    notebookUpdateTrainingReview: vi.fn(),
    notebookUpdateMaterial: vi.fn(),
    notebookUpdateEvent: vi.fn(),
    notebookUpdateSessionNote: vi.fn(),
    notebookCreateTasks: vi.fn(),
  },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({ tauri: mocks.tauri }));
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: vi.fn() }),
}));
vi.mock("@/components/boards/FreeBoardEditor", () => ({
  FreeBoardEditor: ({ belowBoard }: { belowBoard: ReactNode }) => belowBoard,
}));
vi.mock("./LessonBoardPreview", () => ({
  LESSON_DIALOG_BOARD_SIZE: "1rem",
  LessonBoardPreview: () => null,
}));
vi.mock("./LessonPicture", async () => {
  const { createElement } = await import("react");
  return {
    LessonPicture: ({
      onPictureTaken,
      onLeaveDialog,
    }: {
      onPictureTaken: (dataUrl: string) => void;
      onLeaveDialog: (then: () => void) => void;
    }) =>
      createElement(
        "div",
        null,
        createElement("button", {
          "data-testid": "take-picture",
          onClick: () => onPictureTaken("data:image/png;base64,AA=="),
        }),
        createElement("button", {
          "data-testid": "leave-dialog",
          onClick: () => onLeaveDialog(leave),
        }),
      ),
  };
});
vi.mock("@/state/trainingLogPasses", () => ({ updateTrainingLog: async () => true }));
vi.mock("@/utils/coach/trainingReviewFacts", () => ({
  fillReviewFacts: vi.fn(),
  loadTrainingReviewFactBlocks: () => ({
    training: new Promise(() => {}),
    ownGames: new Promise(() => {}),
    gameNotes: new Promise(() => {}),
  }),
}));

const leave = vi.fn();

const { NotebookEntryDialog } = await import("./NotebookEntryDialog");
const { TrainingPlanDialog } = await import("./TrainingPlanDialog");
const { TrainingReviewDialog } = await import("./TrainingReviewDialog");
const { TrainingMaterialDialog } = await import("./TrainingMaterialDialog");
const { TrainingEventDialog } = await import("./TrainingEventDialog");
const { TrainingSessionNoteDialog } = await import("./TrainingSessionNoteDialog");
const { TrainingTaskDialog } = await import("./TrainingTaskDialog");
const { LessonPositionSetup } = await import("./LessonPositionSetup");
const { MaterialFileLine, useMaterialFiles } = await import("./MaterialFileLine");
const { GameNoteDialog } = await import("./GameNoteDialog");
const { MistakeCategoriesDialog } = await import("./MistakeCategoriesDialog");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
const scrollIntoView = vi.fn();
Element.prototype.scrollIntoView = scrollIntoView;

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const DAY = "2026-12-29";
const MATERIAL: TrainingMaterial = {
  id: "m1",
  title: "Endgames",
  kind: "book",
  areaId: null,
  location: null,
  note: "Chapter 3",
  source: null,
  series: null,
  status: "active",
  createdAt: 1,
  updatedAt: 1,
};
const FILE: MaterialFileInfo = {
  materialId: "m1",
  name: "notes.txt",
  kind: "text",
  parts: 1,
  textBytes: 6,
  cut: false,
  unreadablePages: 0,
  pictures: 0,
  picturesMissing: false,
  addedAt: 100,
};
const EVENT: CalendarEvent = {
  id: "e1",
  kind: "tournament",
  title: "Open",
  startDate: DAY,
  endDate: DAY,
  startTime: null,
  endTime: null,
  location: "",
  note: "Bring a clock",
  repeatWeekly: false,
  repeatUntil: null,
  skippedDays: [],
  createdAt: 1,
  updatedAt: 1,
  coachWritten: false,
};
const REVIEW: TrainingReview = {
  id: "r1",
  periodKind: "week",
  startDate: "2026-12-21",
  endDate: "2026-12-27",
  answers: [{ question: "What went well?", answer: "Openings" }],
  ratings: [],
  factsJson: "unreadable",
  createdAt: 1,
  updatedAt: 1,
};
const SESSION: TrainingSessionNote = {
  id: "s1",
  date: "2026-12-20",
  minutes: 45,
  areaId: null,
  areaName: null,
  materialId: null,
  materialTitle: null,
  text: "Rook endgames",
  source: null,
  subject: null,
  solvedElsewhere: false,
  exercises: null,
  taskId: null,
  taskTitle: null,
  coachWritten: false,
  createdAt: 1,
  updatedAt: 1,
};
const SNAPSHOT = {
  analysisKey: "a".repeat(64),
  white: "Carlsen",
  black: "Caruana",
  date: "2026.11.28",
  dateKey: "20261128",
  result: "1-0",
  event: "Match",
  mainlinePlies: 1,
  startFen: START_FEN,
  orientation: "white" as const,
  mainlineSan: ["e4"],
  mainlineMoves: [{ movesBefore: 0, positionFen: START_FEN, moveSan: "e4", moveLabel: "1. e4" }],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tauri.notebookGetTrainingPlan.mockResolvedValue({
    plan: { areas: [], firstWeekday: 1, weeklyQuestions: [{ text: "What went well?" }] },
  });
  mocks.tauri.notebookGetTrainingReview.mockResolvedValue(REVIEW);
  mocks.tauri.notebookListMaterials.mockResolvedValue({
    materials: [],
    total: 0,
    kinds: [],
    areas: [],
    files: [],
    filesUnavailable: false,
  });
  mocks.tauri.notebookListCalendar.mockResolvedValue({
    events: [],
    occurrences: [],
    tasks: [],
    trained: [],
    truncated: false,
  });
  mocks.tauri.coachReadMaterialFile.mockResolvedValue({
    info: FILE,
    part: { text: "stored", lineContinues: false },
  });
  mocks.tauri.notebookGetGameNote.mockResolvedValue(null);
  mocks.tauri.notebookListMistakeCategories.mockResolvedValue([]);
  mocks.tauri.notebookListEntries.mockResolvedValue({ entries: [] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

const one = <T extends HTMLElement = HTMLElement>(testId: string) =>
  document.querySelector<T>(`[data-testid="${testId}"]`);
const click = (testId: string) => act(async () => one(testId)!.click());
const escape = () =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  });
const field = (testId: string) => {
  const found = one(testId)!;
  return (
    found.matches("input, textarea") ? found : found.querySelector("input, textarea")
  ) as HTMLInputElement;
};
async function type(testId: string, value: string) {
  const element = field(testId);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(
      element,
      value,
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function render(node: ReactNode) {
  const store = createStore();
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <Provider store={store}>{node}</Provider>
      </MantineProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const lesson = (onClose: () => void) => (
  <NotebookEntryDialog
    opened
    mode="create"
    initialKind="lesson"
    lockKind
    entry={null}
    initialDraft={LESSON_DRAFT}
    groups={[]}
    onClose={onClose}
    onSaved={vi.fn()}
  />
);
const LESSON_DRAFT = {
  positionFen: START_FEN,
  orientation: "white" as const,
  lineText: "1. e4 e5",
  source: "Carlsen - Caruana",
};
const PLAN_SUGGESTION: Parameters<typeof TrainingPlanDialog>[0]["suggestion"] = {
  hoursPerWeek: 5,
  note: "From the template",
  areas: [{ name: "Tactics", weeklyTargetMinutes: 60, activities: [] }],
  weeklyQuestions: ["What went well?"],
  monthlyQuestions: [],
};
const EDITED_REVIEW = { mode: "edit" as const, reviewId: "r1" };
const REVIEW_TARGET = {
  mode: "create" as const,
  offer: { periodKind: "week" as const, startDate: "2026-12-21", endDate: "2026-12-27" },
} as Parameters<typeof TrainingReviewDialog>[0]["target"];
const EVENT_TARGET = { mode: "edit" as const, event: EVENT, day: DAY };
const TASK_TARGET = { mode: "create" as const, day: DAY, title: "Typed already" };

/** Every editor, opened prefilled where it can be; `field` is one of its text fields. */
const editors: {
  name: string;
  field: string;
  question: string;
  /** The save that is refused, its button and its message; `title` is typed first where needed. */
  refused?: { command: keyof typeof mocks.tauri; save: string; error: string; title?: string };
  node: (onClose: () => void) => ReactNode;
}[] = [
  {
    name: "lesson from the board",
    field: "notebook-dialog-body",
    question: "notebook-dialog-discard",
    refused: {
      command: "notebookCreateEntry",
      save: "notebook-dialog-save",
      error: "notebook-dialog-error",
      title: "notebook-dialog-title",
    },
    node: lesson,
  },
  {
    name: "plan from the template",
    field: "training-plan-goal-input",
    question: "training-plan-discard",
    refused: {
      command: "notebookSaveTrainingPlan",
      save: "training-plan-save-button",
      error: "training-plan-dialog-error",
    },
    node: (onClose) => (
      <TrainingPlanDialog
        opened
        initialPlan={null}
        suggestion={PLAN_SUGGESTION}
        onClose={onClose}
        onSaved={vi.fn()}
      />
    ),
  },
  {
    name: "saved review",
    field: "training-review-answer-0",
    question: "training-review-discard",
    refused: {
      command: "notebookUpdateTrainingReview",
      save: "training-review-save-button",
      error: "training-review-dialog-error",
    },
    node: (onClose) => (
      <TrainingReviewDialog target={EDITED_REVIEW} onClose={onClose} onSaved={vi.fn()} />
    ),
  },
  {
    name: "new review",
    field: "training-review-answer-0",
    question: "training-review-discard",
    node: (onClose) => (
      <TrainingReviewDialog target={REVIEW_TARGET} onClose={onClose} onSaved={vi.fn()} />
    ),
  },
  {
    name: "material",
    field: "training-material-note-input",
    question: "training-material-discard",
    refused: {
      command: "notebookUpdateMaterial",
      save: "training-material-save-button",
      error: "training-material-dialog-error",
    },
    node: (onClose) => (
      <TrainingMaterialDialog
        opened
        mode="edit"
        material={MATERIAL}
        kinds={[]}
        sources={[]}
        series={[]}
        areas={[]}
        canChooseFile={false}
        onClose={onClose}
        onSaved={vi.fn()}
      />
    ),
  },
  {
    name: "date",
    field: "training-event-note-input",
    question: "training-event-discard",
    refused: {
      command: "notebookUpdateEvent",
      save: "training-event-save-button",
      error: "training-event-dialog-error",
    },
    node: (onClose) => (
      <TrainingEventDialog
        target={EVENT_TARGET}
        onClose={onClose}
        onSaved={vi.fn()}
        onDelete={vi.fn()}
        onStoreFatal={vi.fn()}
      />
    ),
  },
  {
    name: "session",
    field: "training-session-text-input",
    question: "training-session-discard",
    refused: {
      command: "notebookUpdateSessionNote",
      save: "training-session-save-button",
      error: "training-session-dialog-error",
    },
    node: (onClose) => (
      <TrainingSessionNoteDialog
        opened
        mode="edit"
        note={SESSION}
        today={DAY}
        onClose={onClose}
        onSaved={vi.fn()}
      />
    ),
  },
  {
    name: "task",
    field: "training-task-title-input",
    question: "training-task-discard",
    refused: {
      command: "notebookCreateTasks",
      save: "training-task-save-button",
      error: "training-task-dialog-error",
    },
    node: (onClose) => (
      <TrainingTaskDialog
        target={TASK_TARGET}
        onClose={onClose}
        onSaved={vi.fn()}
        onStoreFatal={vi.fn()}
      />
    ),
  },
  {
    name: "game note",
    field: "game-note-conclusion",
    question: "game-note-discard",
    refused: {
      command: "notebookSaveGameNote",
      save: "game-note-save",
      error: "game-note-submit-error",
    },
    node: (onClose) => <GameNoteDialog opened snapshot={SNAPSHOT} onClose={onClose} />,
  },
];

test.each(editors)(
  "$name: an unchanged form closes at the first Escape",
  async ({ node, field: id, question }) => {
    const onClose = vi.fn();
    await render(node(onClose));
    expect(one(id)).not.toBeNull();
    await escape();
    expect(one(`${question}-keep`)).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  },
);

test.each(editors)(
  "$name: with typed text every Escape asks, a second one keeps the text, and only Discard closes",
  async ({ node, field: id, question }) => {
    const onClose = vi.fn();
    await render(node(onClose));
    await type(id, "My words");
    await escape();
    expect(one(`${question}-keep`)).not.toBeNull();
    // Escape in the question means keep.
    await escape();
    expect(one(`${question}-keep`)).toBeNull();
    expect(field(id).value).toBe("My words");

    await type(id, "My words, longer");
    await escape();
    await click(`${question}-keep`);
    expect(field(id).value).toBe("My words, longer");
    expect(onClose).not.toHaveBeenCalled();

    const cancel = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Common.Cancel",
    )!;
    await act(async () => cancel.click());
    expect(onClose).not.toHaveBeenCalled();
    await click(`${question}-confirm`);
    expect(onClose).toHaveBeenCalledTimes(1);
  },
);

test("text typed back to what the form was filled with is no change", async () => {
  const onClose = vi.fn();
  await render(editors.find(({ name }) => name === "material")!.node(onClose));
  await type("training-material-note-input", "Chapter 4");
  await type("training-material-note-input", "Chapter 3");
  await escape();
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("a new lesson picture is a change, and the way to Settings waits for the question", async () => {
  const onClose = vi.fn();
  await render(lesson(onClose));
  await click("take-picture");
  await click("leave-dialog");
  expect(onClose).not.toHaveBeenCalled();
  await click("notebook-dialog-discard-keep");
  await click("leave-dialog");
  expect(leave).not.toHaveBeenCalled();
  await click("notebook-dialog-discard-confirm");
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(leave).toHaveBeenCalledTimes(1);
});

test("the position editor asks once its board was changed", async () => {
  const onClose = vi.fn();
  await render(
    <LessonPositionSetup
      opened
      initialFen={START_FEN}
      initialOrientation="white"
      picture={null}
      onApply={vi.fn()}
      onClose={onClose}
    />,
  );
  await click("notebook-setup-empty");
  await escape();
  expect(onClose).not.toHaveBeenCalled();
  await escape();
  expect(one("notebook-setup-discard-keep")).toBeNull();
  // Back at the position it opened with, it closes at once.
  await click("notebook-setup-start");
  await escape();
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("the material text editor asks for typed text and not after a save, also when its reload fails", async () => {
  const materials = [MATERIAL];
  const onChanged = vi.fn();
  function Files() {
    const files = useMaterialFiles({ materials, onChanged });
    return (
      <>
        <MaterialFileLine
          file={FILE}
          actions={files.actionsOf(MATERIAL.id)}
          coachUsable
          filesUnavailable={false}
        />
        {files.reader}
      </>
    );
  }
  await render(<Files />);
  await click("training-material-file-open");
  expect(field("training-material-file-editor").value).toBe("stored");
  // The opened file itself is no change.
  await escape();
  expect(one("training-material-file-reader")).toBeNull();
  await click("training-material-file-open");
  await type("training-material-file-editor", "typed");
  await escape();
  expect(one("training-material-file-discard-keep")).not.toBeNull();
  await click("training-material-file-discard-keep");
  expect(field("training-material-file-editor").value).toBe("typed");

  mocks.tauri.coachSaveMaterialText.mockResolvedValue({ ...FILE, addedAt: 101 });
  mocks.tauri.coachReadMaterialFile.mockRejectedValue(new Error("gone"));
  await click("training-material-file-save");
  await escape();
  expect(one("training-material-file-discard-keep")).toBeNull();
  expect(one("training-material-file-reader")).toBeNull();
});

test.each(editors.filter((editor) => editor.refused))(
  "$name: a refused save is explained directly above Save and scrolled into view, each time",
  async ({ node, field: id, refused }) => {
    const { command, save, error, title } = refused!;
    await render(node(vi.fn()));
    if (title) await type(title, "Title");
    await type(id, "Mine");
    mocks.tauri[command].mockRejectedValue(new Error("storage"));
    await click(save);
    const alert = one(error)!;
    expect(alert.nextElementSibling?.contains(one(save))).toBe(true);
    expect(scrollIntoView.mock.contexts).toEqual([alert]);
    await click(save);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  },
);

test("what an emptied game note says stands above Save too", async () => {
  await render(<GameNoteDialog key="new" opened snapshot={SNAPSHOT} onClose={vi.fn()} />);
  await click("game-note-save");
  const aboveSave = (testId: string) =>
    one(testId)!.nextElementSibling?.contains(one("game-note-save"));
  expect(aboveSave("game-note-empty-hint")).toBe(true);

  mocks.tauri.notebookGetGameNote.mockResolvedValue({
    ...SNAPSHOT,
    conclusion: "Old",
    principleMarks: [],
    takeaways: [],
    updatedAt: 1,
  });
  await render(<GameNoteDialog key="stored" opened snapshot={SNAPSHOT} onClose={vi.fn()} />);
  await type("game-note-conclusion", "");
  await click("game-note-save");
  expect(aboveSave("game-note-delete-empty-confirm")).toBe(true);
});

test("an editor its owner closed and opened again starts without the question and without a change", async () => {
  const onClose = vi.fn();
  const onDirtyChange = vi.fn();
  const plan = (opened: boolean) => (
    <TrainingPlanDialog
      opened={opened}
      initialPlan={null}
      suggestion={null}
      onDirtyChange={onDirtyChange}
      onClose={onClose}
      onSaved={vi.fn()}
    />
  );
  await render(plan(true));
  await type("training-plan-goal-input", "My words");
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  await escape();
  expect(one("training-plan-discard-keep")).not.toBeNull();
  await render(plan(false));
  onDirtyChange.mockClear();
  await render(plan(true));
  expect(one("training-plan-discard-keep")).toBeNull();
  // The words given up before are no change, not even until the form is filled again.
  expect(onDirtyChange).not.toHaveBeenCalledWith(true);
  await escape();
  expect(onClose).toHaveBeenCalledOnce();
});

test("a review that is still loading closes at once, whatever the dialog held before", async () => {
  const onClose = vi.fn();
  const review = (target: Parameters<typeof TrainingReviewDialog>[0]["target"]) => (
    <TrainingReviewDialog target={target} onClose={onClose} onSaved={vi.fn()} />
  );
  await render(review(EDITED_REVIEW));
  await type("training-review-answer-0", "My words");
  await render(review(null));
  mocks.tauri.notebookGetTrainingReview.mockReturnValue(new Promise(() => {}));
  await render(review({ mode: "edit", reviewId: "r2" }));
  await escape();
  expect(one("training-review-discard-keep")).toBeNull();
  expect(onClose).toHaveBeenCalledOnce();
});

test("a typed or renamed kind of mistake is asked about, an opened rename is not", async () => {
  mocks.tauri.notebookListMistakeCategories.mockResolvedValue([
    { id: "c1", name: "Calculation", sortOrder: 0 },
  ]);
  const onClose = vi.fn();
  await render(<MistakeCategoriesDialog opened onClose={onClose} />);
  await type("mistake-category-add-input", "Time trouble");
  await escape();
  expect(onClose).not.toHaveBeenCalled();
  await click("mistake-categories-discard-keep");
  await type("mistake-category-add-input", "");
  await click("mistake-category-rename-c1");
  await escape();
  expect(onClose).toHaveBeenCalledOnce();
  await type("mistake-category-rename-input-c1", "Calculation error");
  await escape();
  expect(one("mistake-categories-discard-keep")).not.toBeNull();
  expect(onClose).toHaveBeenCalledOnce();
});
