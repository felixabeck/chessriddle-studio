import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { GameNote, MistakeCategory, NotebookEntry, NotebookListResult } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { NotebookCommandError } from "@/platform/coach";
import { createTreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import * as notebookUtils from "@/utils/coach/notebook";
import {
  buildLessonAnalysisTree,
  GAME_NOTE_MAX_CONCLUSION_BYTES,
  type GameNoteBoardSnapshot,
} from "@/utils/coach/notebook";
import { getDefaultStore } from "jotai";
import {
  newPersonalConversation,
  type PersonalConversation,
  personalConversationAtom,
} from "@/state/personalCoach";
import { moveNotationTypeAtom } from "@/state/atoms";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  warnSafely: vi.fn(),
  notebookListEntries: vi.fn(),
  notebookListMistakeCategories: vi.fn(),
  notebookCreateMistakeCategory: vi.fn(),
  notebookRenameMistakeCategory: vi.fn(),
  notebookReorderMistakeCategories: vi.fn(),
  notebookDeleteMistakeCategory: vi.fn(),
  notebookGetGameNote: vi.fn(),
  notebookSaveGameNote: vi.fn(),
  notebookDeleteGameNote: vi.fn(),
}));

vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  warnSafely: mocks.warnSafely,
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => () => ({}),
  useNavigate: () => mocks.navigate,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

// The lesson dialog's picture part links to the AI settings through the tab commands.
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: vi.fn() }),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    notebookListEntries: mocks.notebookListEntries,
    notebookListMistakeCategories: mocks.notebookListMistakeCategories,
    notebookCreateMistakeCategory: mocks.notebookCreateMistakeCategory,
    notebookRenameMistakeCategory: mocks.notebookRenameMistakeCategory,
    notebookReorderMistakeCategories: mocks.notebookReorderMistakeCategories,
    notebookDeleteMistakeCategory: mocks.notebookDeleteMistakeCategory,
    notebookGetGameNote: mocks.notebookGetGameNote,
    notebookSaveGameNote: mocks.notebookSaveGameNote,
    notebookDeleteGameNote: mocks.notebookDeleteGameNote,
  },
}));

const { GameNoteDialog } = await import("./GameNoteDialog");
const { MistakeCategoriesDialog } = await import("./MistakeCategoriesDialog");
const { default: GameNoteModal } = await import("@/components/boards/GameNoteModal");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const KEY_1 = "a".repeat(64);

const SAMPLE_SNAPSHOT: GameNoteBoardSnapshot = {
  analysisKey: KEY_1,
  white: "Carlsen",
  black: "Caruana",
  date: "2026.11.28",
  dateKey: "20261128",
  result: "1-0",
  event: "Match",
  mainlinePlies: 2,
  startFen: START_FEN,
  orientation: "white",
  mainlineSan: ["e4", "e5"],
  mainlineMoves: [
    { movesBefore: 0, positionFen: START_FEN, moveSan: "e4", moveLabel: "1. e4" },
    {
      movesBefore: 1,
      positionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
      moveSan: "e5",
      moveLabel: "1... e5",
    },
  ],
};

const SAMPLE_CATEGORIES: MistakeCategory[] = [
  { id: "c1", name: "Own candidate move missed", sortOrder: 0 },
  { id: "c2", name: "Calculation error", sortOrder: 1 },
];

const FOCUSED_PRINCIPLE: NotebookEntry = {
  id: "p-focus-1",
  kind: "principle",
  writer: "user",
  title: "Check forcing moves",
  body: "",
  group: null,
  source: null,
  inFocus: true,
  archived: false,
  positionFen: null,
  orientation: null,
  lineSan: [],
  createdAt: 1000,
  updatedAt: 1000,
  pictureId: null,
  coachChanged: false,
};

function principlesList(entries: NotebookEntry[] = [FOCUSED_PRINCIPLE]): NotebookListResult {
  return {
    entries,
    total: entries.length,
    counts: { principles: entries.length, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0 },
    focusCount: entries.filter((e) => e.inFocus).length,
    groups: [],
    latestBackupDate: null,
  };
}

function makeExistingNote(overrides: Partial<GameNote> = {}): GameNote {
  return {
    writer: "user",
    coachChanged: false,
    analysisKey: KEY_1,
    white: "Carlsen",
    black: "Caruana",
    date: "2026.11.28",
    dateKey: "20261128",
    result: "1-0",
    event: "Match",
    mainlinePlies: 2,
    startFen: START_FEN,
    orientation: "white",
    mainlineSan: ["e4", "e5"],
    conclusion: "Existing conclusion",
    principleMarks: [{ principleId: "p-old", principleTitle: "Archived principle", kept: false }],
    takeaways: [
      {
        id: "tk-1",
        movesBefore: 0,
        positionFen: START_FEN,
        moveSan: "e4",
        moveLabel: "1. e4",
        categoryId: "c1",
        text: "Opening note",
      },
    ],
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  // These tests read moves in English SAN; the notation setting has its own tests.
  getDefaultStore().set(moveNotationTypeAtom, "english");
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  mocks.notebookGetGameNote.mockResolvedValue(null);
  mocks.notebookListMistakeCategories.mockResolvedValue(SAMPLE_CATEGORIES);
  mocks.notebookListEntries.mockResolvedValue(principlesList());
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  document.body.innerHTML = "";
});

describe("GameNoteDialog", () => {
  test("failed load (including category seeding failure) shows retry and no save", async () => {
    mocks.notebookListMistakeCategories.mockRejectedValueOnce(new NotebookCommandError("storage"));

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    expect(document.querySelector('[data-testid="game-note-load-error"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="game-note-retry"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="game-note-save"]')).toBeNull();

    // Sends the four translated default category keys
    expect(mocks.notebookListMistakeCategories).toHaveBeenCalledWith([
      "Coach.Notebook.GameNote.DefaultCategory.OwnCandidateMissed",
      "Coach.Notebook.GameNote.DefaultCategory.OpponentCandidateMissed",
      "Coach.Notebook.GameNote.DefaultCategory.CalculationError",
      "Coach.Notebook.GameNote.DefaultCategory.EvaluationError",
    ]);

    // Retry succeeds
    const retryBtn = document.querySelector<HTMLButtonElement>('[data-testid="game-note-retry"]')!;
    await act(async () => {
      retryBtn.click();
    });
    await flushMicrotasks();
    expect(document.querySelector('[data-testid="game-note-save"]')).not.toBeNull();
  });

  test.each([
    ["damaged", "Coach.Notebook.Error.Damaged", "Coach.Notebook.Error.TooNew"],
    ["tooNew", "Coach.Notebook.Error.TooNew", "Coach.Notebook.Error.Damaged"],
  ] as const)(
    "%s state shows its distinct named error without retry and links to Notebook (L10)",
    async (code, expectedKey, otherKey) => {
      mocks.notebookGetGameNote.mockRejectedValueOnce(new NotebookCommandError(code));
      const onClose = vi.fn();

      await act(async () => {
        root.render(
          <MantineProvider>
            <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={onClose} />
          </MantineProvider>,
        );
      });
      await flushMicrotasks();

      const errorEl = document.querySelector('[data-testid="game-note-load-error"]');
      expect(errorEl).not.toBeNull();
      expect(errorEl?.textContent).toContain(expectedKey);
      expect(errorEl?.textContent).not.toContain(otherKey);
      expect(document.querySelector('[data-testid="game-note-retry"]')).toBeNull();
      const link = document.querySelector<HTMLButtonElement>(
        '[data-testid="game-note-open-notebook-link"]',
      )!;
      expect(link).not.toBeNull();
      await act(async () => {
        link.click();
      });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(mocks.navigate).toHaveBeenCalledTimes(1);
    },
  );

  test("ignores a late answer from an earlier open", async () => {
    const first = deferred<GameNote | null>();
    const second = deferred<GameNote | null>();
    mocks.notebookGetGameNote
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={vi.fn()} />
        </MantineProvider>,
      );
    });

    // Close and reopen before first resolves
    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened={false} snapshot={SAMPLE_SNAPSHOT} onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={vi.fn()} />
        </MantineProvider>,
      );
    });

    second.resolve(makeExistingNote({ conclusion: "Second open" }));
    await flushMicrotasks();
    expect(
      document.querySelector<HTMLTextAreaElement>('[data-testid="game-note-conclusion"]')?.value,
    ).toBe("Second open");

    first.resolve(makeExistingNote({ conclusion: "Stale first open" }));
    await flushMicrotasks();
    expect(
      document.querySelector<HTMLTextAreaElement>('[data-testid="game-note-conclusion"]')?.value,
    ).toBe("Second open");
  });

  test("shows different-game hint, non-focused marked principle, field validation, saving disabled state, and failed save keeps text", async () => {
    mocks.notebookGetGameNote.mockResolvedValueOnce(
      makeExistingNote({ white: "Other White", date: "2025.01.01" }),
    );
    const saveGate = deferred<GameNote>();
    mocks.notebookSaveGameNote.mockReturnValueOnce(saveGate.promise);
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={onClose} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    // Different-game hint shown
    expect(document.querySelector('[data-testid="game-note-different-game-hint"]')).not.toBeNull();
    // Both focused principle and previously marked non-focused principle are rendered
    expect(document.querySelector('[data-testid="game-note-principle-p-focus-1"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="game-note-principle-p-old"]')).not.toBeNull();

    // Oversized conclusion refused beside field without calling IPC
    const conclusionEl = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="game-note-conclusion"]',
    )!;
    await act(async () => {
      setInputValue(conclusionEl, "x".repeat(GAME_NOTE_MAX_CONCLUSION_BYTES + 1));
    });
    const saveBtn = document.querySelector<HTMLButtonElement>('[data-testid="game-note-save"]')!;
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookSaveGameNote).not.toHaveBeenCalled();
    expect(conclusionEl.closest(".mantine-Textarea-root")?.textContent).toContain(
      "Coach.Notebook.GameNote.Validation.ConclusionTooLarge",
    );

    // Valid edit triggers save; controls disabled while saving
    await act(async () => {
      setInputValue(conclusionEl, "Keep this text on error");
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(mocks.notebookSaveGameNote).toHaveBeenCalledTimes(1);
    expect(conclusionEl.disabled).toBe(true);

    // Failed save shows error and keeps text open
    saveGate.reject(new NotebookCommandError("storage"));
    await flushMicrotasks();
    expect(document.querySelector('[data-testid="game-note-submit-error"]')).not.toBeNull();
    expect(conclusionEl.value).toBe("Keep this text on error");
    expect(onClose).not.toHaveBeenCalled();
  });

  test("emptying an existing note asks before deleting and failed delete keeps dialog", async () => {
    mocks.notebookGetGameNote.mockResolvedValueOnce(
      makeExistingNote({ principleMarks: [], takeaways: [], conclusion: "Old" }),
    );
    mocks.notebookDeleteGameNote.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={onClose} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    const conclusionEl = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="game-note-conclusion"]',
    )!;
    await act(async () => {
      setInputValue(conclusionEl, "");
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-note-save"]')!.click();
    });
    expect(document.querySelector('[data-testid="game-note-delete-empty-confirm"]')).not.toBeNull();
    expect(mocks.notebookDeleteGameNote).not.toHaveBeenCalled();

    // Confirm delete -> fails -> dialog stays open with error
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="game-note-delete-empty-yes"]')!
        .click();
    });
    await flushMicrotasks();
    expect(mocks.notebookDeleteGameNote).toHaveBeenCalledWith(KEY_1);
    expect(document.querySelector('[data-testid="game-note-submit-error"]')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("closing with unsaved text asks once before discarding", async () => {
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={onClose} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    const conclusionEl = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="game-note-conclusion"]',
    )!;
    await act(async () => {
      setInputValue(conclusionEl, "Unsaved thoughts");
    });

    const cancelBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Common.Cancel",
    )!;
    await act(async () => {
      cancelBtn.click();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="game-note-discard-confirm"]')).not.toBeNull();

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-note-discard-yes"]')!.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("GameNoteModal leaves tree store and dirty state unchanged", async () => {
    const initialTree = buildLessonAnalysisTree({
      positionFen: START_FEN,
      orientation: "white",
      lineSan: ["e4", "e5"],
    })!;
    const treeStore = createTreeStore(undefined, initialTree);
    expect(treeStore.getState().dirty).toBe(false);
    const rootBefore = JSON.stringify(treeStore.getState().root);

    mocks.notebookSaveGameNote.mockResolvedValueOnce(makeExistingNote());

    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal opened request={{ id: "req-1" }} onClose={vi.fn()} />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    const conclusionEl = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="game-note-conclusion"]',
    )!;
    await act(async () => {
      setInputValue(conclusionEl, "Tree must stay clean");
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-note-save"]')!.click();
    });
    await flushMicrotasks();

    expect(treeStore.getState().dirty).toBe(false);
    expect(JSON.stringify(treeStore.getState().root)).toBe(rootBefore);
  });

  test("GameNoteModal shows loading while snapshot computes, and error without save when snapshot is null or rejected (F1)", async () => {
    const initialTree = buildLessonAnalysisTree({
      positionFen: START_FEN,
      orientation: "white",
      lineSan: ["e4", "e5"],
    })!;
    const treeStore = createTreeStore(undefined, initialTree);

    // Pending snapshot shows loading and no editable form
    const pendingSnap = deferred<GameNoteBoardSnapshot | null>();
    const snapSpy = vi
      .spyOn(notebookUtils, "buildGameNoteSnapshotFromTree")
      .mockReturnValueOnce(pendingSnap.promise);

    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal opened request={{ id: "req-pending" }} onClose={vi.fn()} />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    expect(document.querySelector('[data-testid="game-note-loading"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="game-note-conclusion"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-note-save"]')).toBeNull();

    // Null snapshot (board position cannot be noted) shows its own message, no retry, no warnSafely
    pendingSnap.resolve(null);
    await flushMicrotasks();
    const nullErrorEl = document.querySelector('[data-testid="game-note-load-error"]');
    expect(nullErrorEl).not.toBeNull();
    expect(nullErrorEl?.textContent).toContain("Coach.Notebook.GameNote.SnapshotUnsupported");
    expect(nullErrorEl?.textContent).not.toContain("Coach.Notebook.Error.InvalidInput");
    expect(document.querySelector('[data-testid="game-note-retry"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-note-save"]')).toBeNull();
    expect(mocks.warnSafely).not.toHaveBeenCalled();

    // Rejected snapshot is caught, logged with warnSafely, shows its own message with Retry and no Save
    snapSpy.mockRejectedValueOnce(new Error("crypto failed"));
    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal opened request={{ id: "req-reject" }} onClose={vi.fn()} />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    await flushMicrotasks();
    const rejectErrorEl = document.querySelector('[data-testid="game-note-load-error"]');
    expect(rejectErrorEl).not.toBeNull();
    expect(rejectErrorEl?.textContent).toContain("Coach.Notebook.GameNote.SnapshotFailed");
    expect(rejectErrorEl?.textContent).not.toContain("Coach.Notebook.Error.InvalidInput");
    expect(document.querySelector('[data-testid="game-note-retry"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="game-note-save"]')).toBeNull();
    expect(mocks.warnSafely).toHaveBeenCalledTimes(1);

    snapSpy.mockRestore();
  });

  test("cancelled load keeps GameNoteDialog unavailable without rendering an editable form (F2)", async () => {
    mocks.notebookGetGameNote.mockRejectedValueOnce(new NotebookCommandError("cancelled"));

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    expect(document.querySelector('[data-testid="game-note-loading"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="game-note-load-error"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-note-conclusion"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-note-save"]')).toBeNull();
  });

  test("reopening with a pending snapshot after a previous load error shows loading, not the stale error (F14)", async () => {
    mocks.notebookGetGameNote.mockRejectedValueOnce(new NotebookCommandError("storage"));

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();
    expect(document.querySelector('[data-testid="game-note-load-error"]')).not.toBeNull();

    // Close dialog
    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened={false} snapshot={SAMPLE_SNAPSHOT} onClose={vi.fn()} />
        </MantineProvider>,
      );
    });

    // Reopen while snapshot is still pending -> loading state shown, no stale error
    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={null} snapshotLoading onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    expect(document.querySelector('[data-testid="game-note-loading"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="game-note-load-error"]')).toBeNull();
    expect(document.querySelector('[data-testid="game-note-save"]')).toBeNull();
  });

  test("interactive takeaway add/move/category/text/remove and principle kept/broken/not-rated save exact payload (F9)", async () => {
    const p2: NotebookEntry = { ...FOCUSED_PRINCIPLE, id: "p-focus-2", title: "Protect pieces" };
    const p3: NotebookEntry = { ...FOCUSED_PRINCIPLE, id: "p-focus-3", title: "Watch back rank" };
    mocks.notebookListEntries.mockResolvedValueOnce(principlesList([FOCUSED_PRINCIPLE, p2, p3]));
    mocks.notebookSaveGameNote.mockResolvedValueOnce(makeExistingNote());
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={onClose} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    // Add two takeaways
    const addBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="game-note-add-takeaway"]',
    )!;
    await act(async () => {
      addBtn.click();
    });
    await act(async () => {
      addBtn.click();
    });
    expect(document.querySelector('[data-testid="game-note-takeaway-0"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="game-note-takeaway-1"]')).not.toBeNull();

    // Change first takeaway's move to "1. e4"
    const moveInput = document.querySelector<HTMLInputElement>(
      '[data-testid="game-note-takeaway-move-0"]',
    )!;
    await act(async () => {
      moveInput.click();
    });
    await vi.waitFor(() => {
      const opt = Array.from(document.querySelectorAll('[role="option"]')).find(
        (el) => el.textContent === "1. e4",
      );
      expect(opt).toBeDefined();
    });
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
        .find((el) => el.textContent === "1. e4")!
        .click();
    });

    // Change first takeaway's category to "Calculation error" (c2)
    const catInput = document.querySelector<HTMLInputElement>(
      '[data-testid="game-note-takeaway-category-0"]',
    )!;
    await act(async () => {
      catInput.click();
    });
    await vi.waitFor(() => {
      const opt = Array.from(document.querySelectorAll('[role="option"]')).find(
        (el) => el.textContent === "Calculation error",
      );
      expect(opt).toBeDefined();
    });
    await act(async () => {
      Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
        .find((el) => el.textContent === "Calculation error")!
        .click();
    });

    // Set text on both takeaways, then remove the second
    const text0 = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="game-note-takeaway-text-0"]',
    )!;
    const text1 = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="game-note-takeaway-text-1"]',
    )!;
    await act(async () => {
      setInputValue(text0, "Missed central push");
      setInputValue(text1, "Remove this one");
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="game-note-takeaway-remove-1"]')!
        .click();
    });
    expect(document.querySelector('[data-testid="game-note-takeaway-1"]')).toBeNull();

    // Set p-focus-1: Kept -> Broken -> Not rated (omitted from payload)
    // Set p-focus-2: Kept, p-focus-3: Broken
    const clickSegment = async (principleId: string, value: "none" | "kept" | "broken") => {
      const control = document.querySelector(
        `[data-testid="game-note-principle-control-${principleId}"]`,
      )!;
      const radio = control.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
      await act(async () => {
        radio.click();
      });
    };
    await clickSegment("p-focus-1", "kept");
    await clickSegment("p-focus-1", "broken");
    await clickSegment("p-focus-1", "none");
    await clickSegment("p-focus-2", "kept");
    await clickSegment("p-focus-3", "broken");

    // The rating carries its meaning once chosen: Kept and Broken style the control by value.
    const ratingOf = (principleId: string) =>
      document
        .querySelector(`[data-testid="game-note-principle-control-${principleId}"]`)!
        .getAttribute("data-rating");
    expect(ratingOf("p-focus-1")).toBe("none");
    expect(ratingOf("p-focus-2")).toBe("kept");
    expect(ratingOf("p-focus-3")).toBe("broken");

    // Conclusion, Principles in focus and Takeaways are headings of one level, and the conclusion
    // field is named by its heading.
    const dialog = document.querySelector('[data-testid="game-note-dialog"]')!;
    expect(Array.from(dialog.querySelectorAll("h3")).map((h) => h.textContent)).toEqual([
      "Coach.Notebook.GameNote.ConclusionLabel",
      "Coach.Notebook.GameNote.PrinciplesLabel",
      "Coach.Notebook.GameNote.TakeawaysLabel",
    ]);
    const conclusionHeading = dialog.querySelector("h3")!;
    expect(
      document
        .querySelector('[data-testid="game-note-conclusion"]')!
        .getAttribute("aria-labelledby"),
    ).toBe(conclusionHeading.id);

    // Save and assert exact payload
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-note-save"]')!.click();
    });
    await flushMicrotasks();

    expect(mocks.notebookSaveGameNote).toHaveBeenCalledWith(
      expect.objectContaining({
        principleMarks: [
          { principleId: "p-focus-2", principleTitle: "Protect pieces", kept: true },
          { principleId: "p-focus-3", principleTitle: "Watch back rank", kept: false },
        ],
        takeaways: [
          {
            movesBefore: 0,
            positionFen: START_FEN,
            moveSan: "e4",
            moveLabel: "1. e4",
            categoryId: "c2",
            text: "Missed central push",
          },
        ],
      }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("GameNoteModal resolves a takeaway request lazily (Review prefill and move menu) and saves exact coordinates (G1, G4)", async () => {
    const blackAt15 = "r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 b - - 3 15";
    const tree = buildLessonAnalysisTree({
      positionFen: blackAt15,
      orientation: "black",
      lineSan: ["Bd7", "a3"],
    })!;
    const treeStore = createTreeStore();
    treeStore.setState({ root: tree.root, headers: tree.headers, dirty: false });

    const savedNote = makeExistingNote();
    mocks.notebookSaveGameNote.mockResolvedValue(savedNote);

    // 1. Review panel "Note" request on first move (15... Bd7, movesBefore === 0, better c4).
    // Shown in figurines; the saved label and the prefilled note text stay English SAN.
    getDefaultStore().set(moveNotationTypeAtom, "symbols");
    const onClose1 = vi.fn();
    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal
              opened
              request={{
                id: "req-review",
                takeaway: {
                  path: [0],
                  moveSan: "Bd7",
                  beforeFen: blackAt15,
                  reviewBetterSan: "c4",
                },
              }}
              onClose={onClose1}
            />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="game-note-takeaway-0"]')).not.toBeNull();
    });

    const moveInput0 = document.querySelector<HTMLInputElement>(
      '[data-testid="game-note-takeaway-move-0"]',
    )!;
    const textArea0 = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="game-note-takeaway-text-0"]',
    )!;
    expect(moveInput0.value).toBe("15... ♗d7");
    expect(textArea0.value).toBe(
      'Board.Analysis.Report.NoteText:{"move":"15... Bd7","better":"c4"}',
    );
    expect(document.querySelector('[data-testid="game-note-takeaway-warning"]')).toBeNull();

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-note-save"]')!.click();
    });
    await flushMicrotasks();

    expect(mocks.notebookSaveGameNote).toHaveBeenLastCalledWith(
      expect.objectContaining({
        takeaways: [
          {
            movesBefore: 0,
            positionFen: blackAt15,
            moveSan: "Bd7",
            moveLabel: "15... Bd7",
            categoryId: null,
            text: 'Board.Analysis.Report.NoteText:{"move":"15... Bd7","better":"c4"}',
          },
        ],
      }),
    );
    expect(onClose1).toHaveBeenCalledTimes(1);
    getDefaultStore().set(moveNotationTypeAtom, "english");

    // 2. Move context menu "Add takeaway" on second move (16. a3, movesBefore === 1, empty text).
    const onClose2 = vi.fn();
    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal
              opened
              request={{
                id: "req-menu",
                takeaway: {
                  path: [0, 0],
                  moveSan: "a3",
                  beforeFen: tree.root.children[0].fen,
                },
              }}
              onClose={onClose2}
            />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="game-note-takeaway-0"]')).not.toBeNull();
    });

    const moveInput1 = document.querySelector<HTMLInputElement>(
      '[data-testid="game-note-takeaway-move-0"]',
    )!;
    const textArea1 = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="game-note-takeaway-text-0"]',
    )!;
    expect(moveInput1.value).toBe("16. a3");
    expect(textArea1.value).toBe("");

    await act(async () => {
      setInputValue(textArea1, "Missed prophylaxis");
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-note-save"]')!.click();
    });
    await flushMicrotasks();

    expect(mocks.notebookSaveGameNote).toHaveBeenLastCalledWith(
      expect.objectContaining({
        takeaways: [
          {
            movesBefore: 1,
            positionFen: tree.root.children[0].fen,
            moveSan: "a3",
            moveLabel: "16. a3",
            categoryId: null,
            text: "Missed prophylaxis",
          },
        ],
      }),
    );
    expect(onClose2).toHaveBeenCalledTimes(1);
    expect(treeStore.getState().dirty).toBe(false);
  });

  test("shows a warning and does not add the requested takeaway when the note already has 30 takeaways (G2, G4)", async () => {
    const fullNote = makeExistingNote({
      takeaways: Array.from({ length: 30 }, (_, i) => ({
        id: `t-${i}`,
        movesBefore: null,
        positionFen: null,
        moveSan: null,
        moveLabel: null,
        categoryId: null,
        text: `Existing ${i + 1}`,
        sortOrder: i,
      })),
    });
    mocks.notebookGetGameNote.mockResolvedValueOnce(fullNote);

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog
            opened
            snapshot={SAMPLE_SNAPSHOT}
            initialTakeaway={{
              movesBefore: 0,
              positionFen: START_FEN,
              moveSan: "e4",
              moveLabel: "1. e4",
              text: "Would be 31st",
            }}
            onClose={vi.fn()}
          />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    expect(document.querySelectorAll('[data-testid^="game-note-takeaway-text-"]')).toHaveLength(30);
    const warning = document.querySelector('[data-testid="game-note-takeaway-warning"]');
    expect(warning?.textContent).toContain(
      'Coach.Notebook.GameNote.TakeawaySkippedFull:{"max":30}',
    );
    // Renders the maximum note: 30 rows, each with a Select and an autosize Textarea. Measured
    // 1.2 s alone locally; it passed 5 s under the full CI frontend job (f-20261129-04).
  }, 15_000);

  test("shows a warning and does not add a takeaway when the requested path no longer resolves on the main line (G2, G4)", async () => {
    const tree = buildLessonAnalysisTree({
      positionFen: START_FEN,
      orientation: "white",
      lineSan: ["e4", "e5"],
    })!;
    const treeStore = createTreeStore();
    treeStore.setState({ root: tree.root, headers: tree.headers, dirty: false });

    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal
              opened
              request={{
                id: "req-stale",
                takeaway: {
                  path: [0, 0, 0, 0],
                  moveSan: "Nf3",
                  beforeFen: START_FEN,
                  reviewBetterSan: "Nf3",
                },
              }}
              onClose={vi.fn()}
            />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="game-note-takeaway-warning"]')).not.toBeNull();
    });

    expect(document.querySelectorAll('[data-testid^="game-note-takeaway-text-"]')).toHaveLength(0);
    expect(
      document.querySelector('[data-testid="game-note-takeaway-warning"]')?.textContent,
    ).toContain("Coach.Notebook.GameNote.TakeawaySkippedMoveUnavailable");
  });

  test("shows move unavailable warning and adds no takeaway when the move at the requested path changed between click and resolve (L2)", async () => {
    const tree = buildLessonAnalysisTree({
      positionFen: START_FEN,
      orientation: "white",
      lineSan: ["d4", "d5"],
    })!;
    const treeStore = createTreeStore();
    treeStore.setState({ root: tree.root, headers: tree.headers, dirty: false });

    // Request was anchored to 1. e4 at [0], but the mainline now plays 1. d4 at [0].
    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal
              opened
              request={{
                id: "req-changed-move",
                takeaway: {
                  path: [0],
                  moveSan: "e4",
                  beforeFen: START_FEN,
                  reviewBetterSan: "c4",
                },
              }}
              onClose={vi.fn()}
            />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="game-note-takeaway-warning"]')).not.toBeNull();
    });

    expect(document.querySelectorAll('[data-testid^="game-note-takeaway-text-"]')).toHaveLength(0);
    expect(
      document.querySelector('[data-testid="game-note-takeaway-warning"]')?.textContent,
    ).toContain("Coach.Notebook.GameNote.TakeawaySkippedMoveUnavailable");
  });

  test("GameNoteModal uses played-move-only text when Review better move is null and empty text for move-menu request (H2)", async () => {
    const tree = buildLessonAnalysisTree({
      positionFen: START_FEN,
      orientation: "white",
      lineSan: ["e4", "e5"],
    })!;
    const treeStore = createTreeStore();
    treeStore.setState({ root: tree.root, headers: tree.headers, dirty: false });

    // Review-panel request with reviewBetterSan: null -> played-move-only sentence.
    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal
              opened
              request={{
                id: "req-review-null-better",
                takeaway: {
                  path: [0],
                  moveSan: "e4",
                  beforeFen: START_FEN,
                  reviewBetterSan: null,
                },
              }}
              onClose={vi.fn()}
            />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="game-note-takeaway-text-0"]')).not.toBeNull();
    });
    expect(
      document.querySelector<HTMLInputElement>('[data-testid="game-note-takeaway-move-0"]')!.value,
    ).toBe("1. e4");
    expect(
      document.querySelector<HTMLTextAreaElement>('[data-testid="game-note-takeaway-text-0"]')!
        .value,
    ).toBe('Board.Analysis.Report.NoteTextPlayed:{"move":"1. e4"}');

    // Move-menu request (no reviewBetterSan) -> empty text.
    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal
              opened
              request={{
                id: "req-menu-no-review",
                takeaway: {
                  path: [0, 0],
                  moveSan: "e5",
                  beforeFen: tree.root.children[0].fen,
                },
              }}
              onClose={vi.fn()}
            />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    await vi.waitFor(() => {
      expect(
        document.querySelector<HTMLInputElement>('[data-testid="game-note-takeaway-move-0"]')
          ?.value,
      ).toBe("1... e5");
    });
    expect(
      document.querySelector<HTMLTextAreaElement>('[data-testid="game-note-takeaway-text-0"]')!
        .value,
    ).toBe("");
  });

  test("adding a requested takeaway to a note with 2 existing takeaways shows all 3 and saves them in move order with existing ones unchanged (H3)", async () => {
    const tree = buildLessonAnalysisTree({
      positionFen: START_FEN,
      orientation: "white",
      lineSan: ["e4", "e5", "Nf3"],
    })!;
    const treeStore = createTreeStore();
    treeStore.setState({ root: tree.root, headers: tree.headers, dirty: false });

    const fenBeforeE5 = tree.root.children[0].fen;
    const fenBeforeNf3 = tree.root.children[0].children[0].fen;

    const existing = makeExistingNote({
      takeaways: [
        {
          id: "t-first",
          movesBefore: 0,
          positionFen: START_FEN,
          moveSan: "e4",
          moveLabel: "1. e4",
          categoryId: "c1",
          text: "Existing move 1 note",
        },
        {
          id: "t-third",
          movesBefore: 2,
          positionFen: fenBeforeNf3,
          moveSan: "Nf3",
          moveLabel: "2. Nf3",
          categoryId: "c2",
          text: "Existing move 3 note",
        },
      ],
    });
    mocks.notebookGetGameNote.mockResolvedValueOnce(existing);
    mocks.notebookSaveGameNote.mockResolvedValueOnce(existing);
    const onClose = vi.fn();

    // Request adds a takeaway for move 2 (1... e5, movesBefore: 1) between the two existing ones.
    await act(async () => {
      root.render(
        <MantineProvider>
          <TreeStateContext.Provider value={treeStore}>
            <GameNoteModal
              opened
              request={{
                id: "req-add-middle",
                takeaway: {
                  path: [0, 0],
                  moveSan: "e5",
                  beforeFen: fenBeforeE5,
                  reviewBetterSan: "c5",
                },
              }}
              onClose={onClose}
            />
          </TreeStateContext.Provider>
        </MantineProvider>,
      );
    });
    await vi.waitFor(() => {
      expect(document.querySelectorAll('[data-testid^="game-note-takeaway-text-"]')).toHaveLength(
        3,
      );
    });

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-note-save"]')!.click();
    });
    await flushMicrotasks();

    expect(mocks.notebookSaveGameNote).toHaveBeenCalledWith(
      expect.objectContaining({
        takeaways: [
          {
            movesBefore: 0,
            positionFen: START_FEN,
            moveSan: "e4",
            moveLabel: "1. e4",
            categoryId: "c1",
            text: "Existing move 1 note",
          },
          {
            movesBefore: 1,
            positionFen: fenBeforeE5,
            moveSan: "e5",
            moveLabel: "1... e5",
            categoryId: null,
            text: 'Board.Analysis.Report.NoteText:{"move":"1... e5","better":"c5"}',
          },
          {
            movesBefore: 2,
            positionFen: fenBeforeNf3,
            moveSan: "Nf3",
            moveLabel: "2. Nf3",
            categoryId: "c2",
            text: "Existing move 3 note",
          },
        ],
      }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("MistakeCategoriesDialog", () => {
  test("failed load shows retry and no controls; late answer is ignored", async () => {
    const first = deferred<MistakeCategory[]>();
    const second = deferred<MistakeCategory[]>();
    mocks.notebookListMistakeCategories
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    await act(async () => {
      root.render(
        <MantineProvider>
          <MistakeCategoriesDialog opened onClose={vi.fn()} />
        </MantineProvider>,
      );
    });

    await act(async () => {
      root.render(
        <MantineProvider>
          <MistakeCategoriesDialog opened={false} onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      root.render(
        <MantineProvider>
          <MistakeCategoriesDialog opened onClose={vi.fn()} />
        </MantineProvider>,
      );
    });

    second.reject(new NotebookCommandError("storage"));
    await flushMicrotasks();
    expect(document.querySelector('[data-testid="mistake-categories-load-error"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mistake-categories-retry"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mistake-category-add-input"]')).toBeNull();

    // Late answer from first open does not overwrite the error state
    first.resolve(SAMPLE_CATEGORIES);
    await flushMicrotasks();
    expect(document.querySelector('[data-testid="mistake-categories-load-error"]')).not.toBeNull();
  });

  test("supports add, rename, move, remove confirmation, field refusal, top error with reload, and disabled controls during mutation", async () => {
    const createGate = deferred<MistakeCategory>();
    mocks.notebookCreateMistakeCategory.mockReturnValueOnce(createGate.promise);
    mocks.notebookRenameMistakeCategory.mockResolvedValueOnce({
      id: "c1",
      name: "Renamed",
      sortOrder: 0,
    });
    mocks.notebookReorderMistakeCategories.mockResolvedValueOnce([
      SAMPLE_CATEGORIES[1],
      { id: "c1", name: "Renamed", sortOrder: 1 },
    ]);
    mocks.notebookDeleteMistakeCategory.mockRejectedValueOnce(new NotebookCommandError("notFound"));

    await act(async () => {
      root.render(
        <MantineProvider>
          <MistakeCategoriesDialog opened onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    // Duplicate name refused beside field
    const addInput = document.querySelector<HTMLInputElement>(
      '[data-testid="mistake-category-add-input"]',
    )!;
    await act(async () => {
      setInputValue(addInput, "calculation error");
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-add-button"]')!
        .click();
    });
    expect(mocks.notebookCreateMistakeCategory).not.toHaveBeenCalled();
    expect(addInput.closest(".mantine-TextInput-root")?.textContent).toContain(
      "Coach.Notebook.Categories.NameDuplicate",
    );

    // Valid add disables controls while running
    await act(async () => {
      setInputValue(addInput, "Time trouble");
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-add-button"]')!
        .click();
    });
    expect(addInput.disabled).toBe(true);
    createGate.resolve({ id: "c3", name: "Time trouble", sortOrder: 2 });
    await flushMicrotasks();
    expect(document.querySelector('[data-testid="mistake-category-row-c3"]')).not.toBeNull();

    // Rename c1
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-rename-c1"]')!
        .click();
    });
    const renameInput = document.querySelector<HTMLInputElement>(
      '[data-testid="mistake-category-rename-input-c1"]',
    )!;
    await act(async () => {
      setInputValue(renameInput, "Renamed");
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-rename-save-c1"]')!
        .click();
    });
    await flushMicrotasks();
    expect(mocks.notebookRenameMistakeCategory).toHaveBeenCalledWith("c1", "Renamed");

    // Move c1 down
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-down-c1"]')!
        .click();
    });
    await flushMicrotasks();
    expect(mocks.notebookReorderMistakeCategories).toHaveBeenCalled();

    // Remove asks once; notFound error shown at top and reloads list
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-remove-c1"]')!
        .click();
    });
    expect(
      document.querySelector('[data-testid="mistake-category-remove-confirm-c1"]'),
    ).not.toBeNull();
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-remove-yes-c1"]')!
        .click();
    });
    await flushMicrotasks();
    expect(document.querySelector('[data-testid="mistake-categories-error"]')).not.toBeNull();
    expect(mocks.notebookListMistakeCategories).toHaveBeenCalledTimes(2);
  });

  test("removing a category clears it on a takeaway in the parent GameNoteDialog on close", async () => {
    mocks.notebookGetGameNote.mockResolvedValueOnce(makeExistingNote());
    // 1st call: GameNoteDialog initial load -> [c1, c2]
    // 2nd call: MistakeCategoriesDialog load -> [c1, c2]
    // 3rd call: GameNoteDialog reload on categories dialog close -> [c2] (c1 was removed)
    mocks.notebookListMistakeCategories
      .mockResolvedValueOnce(SAMPLE_CATEGORIES)
      .mockResolvedValueOnce(SAMPLE_CATEGORIES)
      .mockResolvedValueOnce([SAMPLE_CATEGORIES[1]]);
    mocks.notebookDeleteMistakeCategory.mockResolvedValueOnce(null);
    mocks.notebookSaveGameNote.mockResolvedValueOnce(makeExistingNote());

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    // Open Manage categories dialog
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="game-note-manage-categories"]')!
        .click();
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="mistake-category-remove-c1"]')).not.toBeNull();
    });

    // Delete c1 inside categories dialog
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-remove-c1"]')!
        .click();
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-remove-yes-c1"]')!
        .click();
    });
    await flushMicrotasks();

    // Close categories dialog
    const closeBtns = Array.from(document.querySelectorAll("button")).filter(
      (b) => b.textContent === "Common.Close",
    );
    await act(async () => {
      closeBtns[closeBtns.length - 1]!.click();
    });
    await flushMicrotasks();

    // Save note and verify takeaway categoryId was cleared to null
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="game-note-save"]')!.click();
    });
    await flushMicrotasks();
    expect(mocks.notebookSaveGameNote).toHaveBeenCalledWith(
      expect.objectContaining({
        takeaways: [expect.objectContaining({ categoryId: null })],
      }),
    );
  });

  test("deleting a category in MistakeCategoriesDialog updates the unsaved baseline so closing without own edits does not prompt (L3)", async () => {
    mocks.notebookGetGameNote.mockResolvedValueOnce(makeExistingNote());
    mocks.notebookListMistakeCategories
      .mockResolvedValueOnce(SAMPLE_CATEGORIES)
      .mockResolvedValueOnce(SAMPLE_CATEGORIES)
      .mockResolvedValueOnce([SAMPLE_CATEGORIES[1]]);
    mocks.notebookDeleteMistakeCategory.mockResolvedValueOnce(undefined);
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <MantineProvider>
          <GameNoteDialog opened snapshot={SAMPLE_SNAPSHOT} onClose={onClose} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="game-note-manage-categories"]')!
        .click();
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="mistake-category-remove-c1"]')).not.toBeNull();
    });

    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-remove-c1"]')!
        .click();
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('[data-testid="mistake-category-remove-yes-c1"]')!
        .click();
    });
    await flushMicrotasks();

    // Close categories dialog
    const closeBtns = Array.from(document.querySelectorAll("button")).filter(
      (b) => b.textContent === "Common.Close",
    );
    await act(async () => {
      closeBtns[closeBtns.length - 1]!.click();
    });
    await flushMicrotasks();

    // Closing GameNoteDialog without own edits closes directly with no discard prompt
    const cancelBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "Common.Cancel",
    )!;
    await act(async () => {
      cancelBtn.click();
    });
    expect(document.querySelector('[data-testid="game-note-discard-confirm"]')).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("cancelled load keeps MistakeCategoriesDialog unavailable with no controls (F2)", async () => {
    mocks.notebookListMistakeCategories.mockRejectedValueOnce(
      new NotebookCommandError("cancelled"),
    );

    await act(async () => {
      root.render(
        <MantineProvider>
          <MistakeCategoriesDialog opened onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    expect(document.querySelector('[data-testid="mistake-categories-loading"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="mistake-categories-load-error"]')).toBeNull();
    expect(document.querySelector('[data-testid="mistake-category-add-input"]')).toBeNull();
  });

  test.each([
    ["damaged", "Coach.Notebook.Error.Damaged"],
    ["tooNew", "Coach.Notebook.Error.TooNew"],
  ] as const)("load error %s is named without retry (F10)", async (code, expectedKey) => {
    mocks.notebookListMistakeCategories.mockRejectedValueOnce(new NotebookCommandError(code));

    await act(async () => {
      root.render(
        <MantineProvider>
          <MistakeCategoriesDialog opened onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    const errEl = document.querySelector('[data-testid="mistake-categories-load-error"]');
    expect(errEl?.textContent).toContain(expectedKey);
    expect(document.querySelector('[data-testid="mistake-categories-retry"]')).toBeNull();
    expect(document.querySelector('[data-testid="mistake-category-add-input"]')).toBeNull();
  });

  test("server-side invalidInput shows beside field; full, storage and unavailable show at top with reload (F3, F10)", async () => {
    await act(async () => {
      root.render(
        <MantineProvider>
          <MistakeCategoriesDialog opened onClose={vi.fn()} />
        </MantineProvider>,
      );
    });
    await flushMicrotasks();

    const addInput = document.querySelector<HTMLInputElement>(
      '[data-testid="mistake-category-add-input"]',
    )!;
    const addBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="mistake-category-add-button"]',
    )!;

    // Server-side invalidInput shown beside name field, no top error
    mocks.notebookCreateMistakeCategory.mockRejectedValueOnce(
      new NotebookCommandError("invalidInput"),
    );
    await act(async () => {
      setInputValue(addInput, "Server rejected");
    });
    await act(async () => {
      addBtn.click();
    });
    await flushMicrotasks();
    expect(addInput.closest(".mantine-TextInput-root")?.textContent).toContain(
      "Coach.Notebook.Categories.NameInvalid",
    );
    expect(document.querySelector('[data-testid="mistake-categories-error"]')).toBeNull();

    // full -> 16-category limit message at top + reloads list (F3)
    const callsBefore = mocks.notebookListMistakeCategories.mock.calls.length;
    mocks.notebookCreateMistakeCategory.mockRejectedValueOnce(new NotebookCommandError("full"));
    await act(async () => {
      setInputValue(addInput, "Seventeenth");
    });
    await act(async () => {
      addBtn.click();
    });
    await flushMicrotasks();
    const topErr = document.querySelector('[data-testid="mistake-categories-error"]');
    expect(topErr?.textContent).toContain('Coach.Notebook.Categories.LimitReached:{"max":16}');
    expect(topErr?.textContent).not.toContain("Coach.Notebook.Error.Full");
    expect(mocks.notebookListMistakeCategories.mock.calls.length).toBe(callsBefore + 1);

    // storage -> shown at top + reloads list
    mocks.notebookCreateMistakeCategory.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      addBtn.click();
    });
    await flushMicrotasks();
    expect(
      document.querySelector('[data-testid="mistake-categories-error"]')?.textContent,
    ).toContain("Coach.Notebook.Error.Storage");
    expect(mocks.notebookListMistakeCategories.mock.calls.length).toBe(callsBefore + 2);

    // unavailable -> shown at top + reloads list
    mocks.notebookCreateMistakeCategory.mockRejectedValueOnce(
      new NotebookCommandError("unavailable"),
    );
    await act(async () => {
      addBtn.click();
    });
    await flushMicrotasks();
    expect(
      document.querySelector('[data-testid="mistake-categories-error"]')?.textContent,
    ).toContain("Coach.Notebook.Error.Unavailable");
    expect(mocks.notebookListMistakeCategories.mock.calls.length).toBe(callsBefore + 3);
  });

  describe("a proposal from a debrief (step 4, K4)", () => {
    const PROPOSAL = {
      conclusion: "Proposed conclusion",
      takeaways: [
        {
          moveNumber: 1,
          side: "black" as const,
          category: "calculation ERROR",
          text: "Proposed at e5",
        },
        { moveNumber: 40, side: "white" as const, category: null, text: "Proposed overall" },
      ],
      principleMarks: [
        { principleId: "p-focus-1", kept: true },
        { principleId: "p-not-in-focus", kept: false },
      ],
    };

    const SOURCE = { conversationId: "conversation-1", messageId: "answer-1" };

    /** The window's conversation with the debrief's answer that carries the proposal (T6). */
    function seedConversation(id = SOURCE.conversationId): PersonalConversation {
      const conversation: PersonalConversation = {
        ...newPersonalConversation(),
        id,
        messages: [
          { id: "question-1", role: "user", text: "Go through this game with me." },
          {
            id: SOURCE.messageId,
            role: "assistant",
            state: "completed",
            text: "Review the note below.",
            gameNoteProposal: {
              note: PROPOSAL,
              analysisKey: KEY_1,
              game: { white: "Beck", black: "Boos", date: "2026.11.15" },
            },
          },
        ],
      };
      getDefaultStore().set(personalConversationAtom, conversation);
      return conversation;
    }

    function proposalSaved(): boolean {
      const answer = getDefaultStore()
        .get(personalConversationAtom)
        .messages.find((message) => message.id === SOURCE.messageId);
      return answer?.role === "assistant" && answer.gameNoteProposal?.saved === true;
    }

    async function save() {
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-testid="game-note-save"]')!.click();
      });
      await flushMicrotasks();
    }

    async function openModal(proposalAnalysisKey?: string) {
      const tree = buildLessonAnalysisTree({
        positionFen: START_FEN,
        orientation: "white",
        lineSan: ["e4", "e5"],
      })!;
      const treeStore = createTreeStore();
      treeStore.setState({ root: tree.root, headers: tree.headers, dirty: false });
      vi.spyOn(notebookUtils, "buildGameNoteSnapshotFromTree").mockResolvedValue(SAMPLE_SNAPSHOT);
      await act(async () => {
        root.render(
          <MantineProvider>
            <TreeStateContext.Provider value={treeStore}>
              <GameNoteModal
                opened
                request={
                  proposalAnalysisKey
                    ? {
                        id: "req-proposal",
                        proposal: { analysisKey: proposalAnalysisKey, note: PROPOSAL, ...SOURCE },
                      }
                    : { id: "req-plain" }
                }
                onClose={vi.fn()}
              />
            </TreeStateContext.Provider>
          </MantineProvider>,
        );
      });
      await vi.waitFor(() => {
        expect(document.querySelector('[data-testid="game-note-conclusion"]')).not.toBeNull();
      });
      await flushMicrotasks();
      return treeStore;
    }

    test("is laid over the existing note: conclusion below, takeaways after, marks only where unmarked", async () => {
      mocks.notebookGetGameNote.mockResolvedValue(makeExistingNote());
      const treeStore = await openModal(KEY_1);

      const conclusion = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="game-note-conclusion"]',
      )!;
      expect(conclusion.value).toBe("Existing conclusion\n\nProposed conclusion");
      const texts = [
        ...document.querySelectorAll<HTMLTextAreaElement>(
          '[data-testid^="game-note-takeaway-text-"]',
        ),
      ].map((el) => el.value);
      expect(texts).toEqual(["Opening note", "Proposed at e5", "Proposed overall"]);
      // The kind of mistake is matched to the player's categories by name without regard to case.
      const category = document.querySelector<HTMLInputElement>(
        '[data-testid="game-note-takeaway-category-1"]',
      );
      expect(category?.value).toBe("Calculation error");
      expect(document.querySelector('[data-testid="game-note-proposal-cut"]')).toBeNull();
      // Nothing is stored, and the game is untouched, until the player saves.
      expect(mocks.notebookSaveGameNote).not.toHaveBeenCalled();
      expect(treeStore.getState().dirty).toBe(false);
    });

    test("merges a proposed takeaway into the note's takeaway of the same move, the player's words first", async () => {
      // The note's takeaway on 1... e5 has no kind of mistake: the proposal's fills it.
      mocks.notebookGetGameNote.mockResolvedValue(
        makeExistingNote({
          takeaways: [
            {
              id: "tk-e5",
              movesBefore: 1,
              positionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
              moveSan: "e5",
              moveLabel: "1... e5",
              categoryId: null,
              text: "My own thought on e5",
            },
          ],
        }),
      );
      await openModal(KEY_1);
      const texts = [
        ...document.querySelectorAll<HTMLTextAreaElement>(
          '[data-testid^="game-note-takeaway-text-"]',
        ),
      ].map((el) => el.value);
      expect(texts).toEqual(["My own thought on e5\nProposed at e5", "Proposed overall"]);
      expect(
        document.querySelector<HTMLInputElement>('[data-testid="game-note-takeaway-category-0"]')
          ?.value,
      ).toBe("Calculation error");
      expect(mocks.notebookSaveGameNote).not.toHaveBeenCalled();
    });

    test("says so above the fields when something did not fit", async () => {
      mocks.notebookGetGameNote.mockResolvedValue(
        makeExistingNote({ conclusion: "x".repeat(GAME_NOTE_MAX_CONCLUSION_BYTES - 4) }),
      );
      await openModal(KEY_1);
      expect(
        document.querySelector('[data-testid="game-note-proposal-cut"]')?.textContent,
      ).toContain("Coach.Notebook.GameNote.ProposalCut");
    });

    test("a save of the note the proposal was laid over marks the proposal's message as saved", async () => {
      seedConversation();
      mocks.notebookGetGameNote.mockResolvedValue(makeExistingNote());
      mocks.notebookSaveGameNote.mockResolvedValueOnce(makeExistingNote());
      await openModal(KEY_1);
      expect(proposalSaved()).toBe(false);
      await save();
      expect(mocks.notebookSaveGameNote).toHaveBeenCalledTimes(1);
      expect(proposalSaved()).toBe(true);
    });

    test("closing without saving marks nothing", async () => {
      seedConversation();
      mocks.notebookGetGameNote.mockResolvedValue(makeExistingNote());
      await openModal(KEY_1);
      await act(async () => root.render(<></>));
      expect(mocks.notebookSaveGameNote).not.toHaveBeenCalled();
      expect(proposalSaved()).toBe(false);
    });

    test("a save marks nothing when the conversation was replaced in between", async () => {
      seedConversation();
      mocks.notebookGetGameNote.mockResolvedValue(makeExistingNote());
      mocks.notebookSaveGameNote.mockResolvedValueOnce(makeExistingNote());
      await openModal(KEY_1);
      // A new conversation started while the dialog was open.
      const replaced = seedConversation("conversation-2");
      await save();
      expect(mocks.notebookSaveGameNote).toHaveBeenCalledTimes(1);
      expect(getDefaultStore().get(personalConversationAtom)).toBe(replaced);
      expect(proposalSaved()).toBe(false);
    });

    test("a save of the game's note not opened from the proposal marks nothing", async () => {
      seedConversation();
      mocks.notebookGetGameNote.mockResolvedValue(makeExistingNote());
      mocks.notebookSaveGameNote.mockResolvedValueOnce(makeExistingNote());
      await openModal();
      const conclusion = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="game-note-conclusion"]',
      )!;
      await act(async () => {
        setInputValue(conclusion, "Edited by hand");
      });
      await save();
      expect(mocks.notebookSaveGameNote).toHaveBeenCalledTimes(1);
      expect(proposalSaved()).toBe(false);
    });

    test("is not laid over the note when the game's moves are no longer the proposal's", async () => {
      mocks.notebookGetGameNote.mockResolvedValue(makeExistingNote());
      await openModal("b".repeat(64));
      const conclusion = document.querySelector<HTMLTextAreaElement>(
        '[data-testid="game-note-conclusion"]',
      )!;
      expect(conclusion.value).toBe("Existing conclusion");
      expect(document.querySelectorAll('[data-testid^="game-note-takeaway-text-"]')).toHaveLength(
        1,
      );
      // Its save marks nothing: the proposal was not laid over the note (T6).
      seedConversation();
      mocks.notebookSaveGameNote.mockResolvedValueOnce(makeExistingNote());
      await act(async () => {
        setInputValue(conclusion, "Edited by hand");
      });
      await save();
      expect(mocks.notebookSaveGameNote).toHaveBeenCalledTimes(1);
      expect(proposalSaved()).toBe(false);
    });
  });
});
