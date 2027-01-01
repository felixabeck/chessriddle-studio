import { wheelClick } from "@/tests/pointer";
import { MantineProvider } from "@mantine/core";
import { createStore, Provider, useAtom } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import type {
  GameNote,
  GameNoteListResult,
  MistakeCategory,
  MistakeTally,
  NotebookEntry,
  NotebookListResult,
} from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import { NOTEBOOK_MAX_SEARCH_CHARS } from "@/utils/coach/notebook";
import { createAppTheme } from "@/styles/theme";
import { installMatchMediaStub } from "@/tests/matchMedia";
import {
  coachGameNoteOpenRequestAtom,
  coachNotebookKindAtom,
  coachNotebookRevisionAtom,
  coachNotebookShowArchivedAtom,
  coachNotebookSnapshotAtom,
} from "./coachPageState";
import { moveNotationTypeAtom } from "@/state/atoms";

const mocks = vi.hoisted(() => ({
  notificationsShow: vi.fn(),
  navigate: vi.fn(),
  warnSafely: vi.fn(),
  notebookListEntries: vi.fn(),
  notebookCreateEntry: vi.fn(),
  notebookUpdateEntry: vi.fn(),
  notebookSetEntryArchived: vi.fn(),
  notebookSetPrincipleFocus: vi.fn(),
  notebookDeleteEntry: vi.fn(),
  notebookExportMarkdown: vi.fn(),
  notebookDamagedStatus: vi.fn(),
  notebookRestoreBackup: vi.fn(),
  notebookStartEmpty: vi.fn(),
  notebookListGameNotes: vi.fn(),
  notebookMistakeTally: vi.fn(),
  notebookPrincipleCounts: vi.fn(),
  notebookGetGameNote: vi.fn(),
  notebookSaveGameNote: vi.fn(),
  notebookDeleteGameNote: vi.fn(),
  notebookListMistakeCategories: vi.fn(),
  notebookCreateMistakeCategory: vi.fn(),
  notebookRenameMistakeCategory: vi.fn(),
  notebookReorderMistakeCategories: vi.fn(),
  notebookDeleteMistakeCategory: vi.fn(),
  createTab: vi.fn(),
  reviewCacheLookupByAnalysisKey: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => () => ({}),
  useNavigate: () => mocks.navigate,
}));

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));

vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  warnSafely: mocks.warnSafely,
}));

vi.mock("@/components/common/MiniBoard", () => ({
  MiniBoard: ({ fen, orientation }: { fen: string; orientation: string }) => (
    <div data-testid="mock-mini-board" data-fen={fen} data-orientation={orientation} />
  ),
}));

vi.mock("@/utils/tabs", () => ({
  createTab: mocks.createTab,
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
    notebookCreateEntry: mocks.notebookCreateEntry,
    notebookUpdateEntry: mocks.notebookUpdateEntry,
    notebookSetEntryArchived: mocks.notebookSetEntryArchived,
    notebookSetPrincipleFocus: mocks.notebookSetPrincipleFocus,
    notebookDeleteEntry: mocks.notebookDeleteEntry,
    notebookExportMarkdown: mocks.notebookExportMarkdown,
    notebookDamagedStatus: mocks.notebookDamagedStatus,
    notebookRestoreBackup: mocks.notebookRestoreBackup,
    notebookStartEmpty: mocks.notebookStartEmpty,
    notebookListGameNotes: mocks.notebookListGameNotes,
    notebookMistakeTally: mocks.notebookMistakeTally,
    notebookPrincipleCounts: mocks.notebookPrincipleCounts,
    notebookGetGameNote: mocks.notebookGetGameNote,
    notebookSaveGameNote: mocks.notebookSaveGameNote,
    notebookDeleteGameNote: mocks.notebookDeleteGameNote,
    notebookListMistakeCategories: mocks.notebookListMistakeCategories,
    notebookCreateMistakeCategory: mocks.notebookCreateMistakeCategory,
    notebookRenameMistakeCategory: mocks.notebookRenameMistakeCategory,
    notebookReorderMistakeCategories: mocks.notebookReorderMistakeCategories,
    notebookDeleteMistakeCategory: mocks.notebookDeleteMistakeCategory,
    reviewCacheLookupByAnalysisKey: mocks.reviewCacheLookupByAnalysisKey,
  },
}));

const { NotebookSection } = await import("./NotebookSection");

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

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4_FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

let host: HTMLDivElement;
let root: Root;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

const SAMPLE_CATEGORIES: MistakeCategory[] = [
  { id: "cat-1", name: "Own candidate missed", sortOrder: 0 },
  { id: "cat-2", name: "Calculation error", sortOrder: 1 },
];

function makeGameNote(overrides: Partial<GameNote> = {}): GameNote {
  return {
    writer: "user",
    coachChanged: false,
    analysisKey: "a".repeat(64),
    white: "Felix",
    black: "Elena",
    date: "2026.11.28",
    dateKey: "20261128",
    result: "1-0",
    event: "Club Rapid",
    mainlinePlies: 2,
    startFen: START_FEN,
    orientation: "white",
    mainlineSan: ["e4", "e5"],
    conclusion: "Controlled the center well.",
    principleMarks: [{ principleId: "p-1", principleTitle: "Check candidate moves", kept: true }],
    takeaways: [
      {
        id: "tk-1",
        movesBefore: 1,
        positionFen: AFTER_E4_FEN,
        moveSan: "e5",
        moveLabel: "1... e5",
        categoryId: "cat-2",
        text: "Double check tactical replies.",
      },
    ],
    createdAt: 1700000000000,
    updatedAt: 1700000001000,
    sourceId: null,
    contentId: null,
    rowNumberHint: null,
    ...overrides,
  };
}

function makeGameNotesList(overrides: Partial<GameNoteListResult> = {}): GameNoteListResult {
  return {
    notes: [],
    total: 0,
    counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
    categories: SAMPLE_CATEGORIES,
    latestBackupDate: null,
    ...overrides,
  };
}

function makeTally(overrides: Partial<MistakeTally> = {}): MistakeTally {
  return {
    window: "last10",
    timeClasses: ["classical"],
    totalNotesInWindow: 2,
    categories: SAMPLE_CATEGORIES,
    categoryTotals: [4, 2],
    uncategorizedTotal: 0,
    rows: [
      {
        analysisKey: "a".repeat(64),
        white: "Felix",
        black: "Elena",
        date: "2026.11.28",
        categoryCounts: [3, 0],
        uncategorizedCount: 0,
      },
      {
        analysisKey: "b".repeat(64),
        white: "Marcus",
        black: "Felix",
        date: "2026.11.25",
        categoryCounts: [1, 2],
        uncategorizedCount: 0,
      },
    ],
    ...overrides,
  };
}

function makePrincipleEntry(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
  return {
    id: "p-1",
    kind: "principle",
    writer: "user",
    title: "Check candidate moves",
    body: "Always list two candidate moves.",
    group: null,
    source: null,
    inFocus: true,
    archived: false,
    positionFen: null,
    orientation: null,
    lineSan: [],
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    pictureId: null,
    whenToUse: null,
    coachChanged: false,
    sourceId: null,
    contentId: null,
    rowNumberHint: null,
    originLabel: null,
    originWhite: null,
    ...overrides,
  };
}

function makeEntriesResult(entries: NotebookEntry[]): NotebookListResult {
  return {
    entries,
    total: entries.length,
    counts: {
      principles: entries.length,
      lessons: 0,
      notes: 0,
      coachNotes: 0,
      gameNotes: 2,
      procedures: 0,
    },
    focusCount: entries.filter((e) => e.inFocus).length,
    groups: [],
    latestBackupDate: null,
  };
}

const theme = createAppTheme({ spellCheck: true, fontSize: 100 });

function ControlledNotebookSection({ onNavigateToBoard }: { onNavigateToBoard?: () => void }) {
  const [kind, setKind] = useAtom(coachNotebookKindAtom);
  return (
    <NotebookSection
      activeKind={kind}
      onKindChange={setKind}
      onNavigateToBoard={onNavigateToBoard}
    />
  );
}

async function renderSection(
  initialKind: "principle" | "gameNote" = "gameNote",
  onNavigateToBoard?: () => void,
  store = createStore(),
) {
  store.set(coachNotebookKindAtom, initialKind);
  store.set(coachNotebookShowArchivedAtom, false);
  await act(async () => {
    root.render(
      <MantineProvider env="test" theme={theme}>
        <Provider store={store}>
          <ControlledNotebookSection onNavigateToBoard={onNavigateToBoard} />
        </Provider>
      </MantineProvider>,
    );
  });
  return store;
}

/** Opens a collapsed game note so its takeaways render. */
async function expandNote(analysisKey: string) {
  await act(async () => {
    (
      host.querySelector(`[data-testid="game-note-toggle-${analysisKey}"]`) as HTMLButtonElement
    ).click();
  });
}

beforeEach(() => {
  vi.resetAllMocks();

  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.notebookListEntries.mockResolvedValue(makeEntriesResult([]));
  mocks.notebookListGameNotes.mockResolvedValue(makeGameNotesList());
  mocks.notebookMistakeTally.mockResolvedValue(
    makeTally({ timeClasses: [], totalNotesInWindow: 0, rows: [], categoryTotals: [0, 0] }),
  );
  mocks.notebookPrincipleCounts.mockResolvedValue([]);
  mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
  mocks.notebookListMistakeCategories.mockResolvedValue(SAMPLE_CATEGORIES);
  mocks.createTab.mockResolvedValue("tab-1");
  mocks.reviewCacheLookupByAnalysisKey.mockResolvedValue({ rows: [], cut: false });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("Game notes tab (G5, G7)", () => {
  test("renders empty state with guidance sentence, empty search state, and failed list with retry", async () => {
    // 1. Empty state (no game notes yet)
    await renderSection("gameNote");
    const emptyCard = host.querySelector('[data-testid="notebook-empty-game-notes"]');
    expect(emptyCard).not.toBeNull();
    expect(emptyCard!.textContent).toContain("Coach.Notebook.EmptyKind.GameNotes");
    expect(host.querySelector('[data-testid="mistake-tally-card"]')).toBeNull();

    // 2. Empty search result
    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, "Kasparov");
    });
    expect(host.querySelector('[data-testid="notebook-empty-search"]')).not.toBeNull();

    // 3. Failed list with retry
    mocks.notebookListGameNotes.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      const clearBtn = host.querySelector(
        '[data-testid="notebook-empty-clear-search"]',
      ) as HTMLButtonElement;
      clearBtn.click();
    });
    expect(host.querySelector('[data-testid="notebook-list-error"]')).not.toBeNull();

    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValueOnce(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      }),
    );
    await act(async () => {
      const retryBtn = host.querySelector(
        '[data-testid="notebook-retry-button"]',
      ) as HTMLButtonElement;
      retryBtn.click();
    });
    expect(host.querySelector(`[data-testid="game-note-card-${note.analysisKey}"]`)).not.toBeNull();
  });

  test("a note the Coach wrote and a note of the player's the Coach changed carry their badges (area 1)", async () => {
    const coachNote = makeGameNote({ analysisKey: "c".repeat(64), writer: "coach" });
    const changed = makeGameNote({ analysisKey: "d".repeat(64), coachChanged: true });
    const mine = makeGameNote({ analysisKey: "e".repeat(64) });
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({ notes: [coachNote, changed, mine], total: 3 }),
    );
    await renderSection("gameNote");
    const key = (k: string) => k.repeat(64);
    const written = host.querySelector<HTMLElement>(
      `[data-testid="game-note-coach-badge-${key("c")}"]`,
    )!;
    const edited = host.querySelector<HTMLElement>(
      `[data-testid="game-note-coach-changed-badge-${key("d")}"]`,
    )!;
    expect(written.textContent).toBe("Coach.Notebook.Badge.WrittenByCoach");
    expect(edited.textContent).toBe("Coach.Notebook.Badge.ChangedByCoach");
    // Gold pills: a colour the theme does not have leaves a badge without fill and border.
    for (const badge of [written, edited]) {
      expect(badge.dataset.variant).toBe("light");
      expect(badge.style.getPropertyValue("--cf-badge-tone")).toBe("var(--cf-primary)");
    }
    expect(host.querySelector(`[data-testid="game-note-coach-badge-${key("e")}"]`)).toBeNull();
    expect(
      host.querySelector(`[data-testid="game-note-coach-changed-badge-${key("e")}"]`),
    ).toBeNull();
  });

  test("a change line's Open request opens that game note and is cleared (area 1)", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(makeGameNotesList({ notes: [note], total: 1 }));
    mocks.notebookGetGameNote.mockResolvedValue(note);
    const store = createStore();
    store.set(coachNotebookKindAtom, "gameNote");
    store.set(coachGameNoteOpenRequestAtom, note.analysisKey);
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <ControlledNotebookSection />
          </Provider>
        </MantineProvider>,
      );
    });
    await act(async () => {});
    expect(mocks.notebookGetGameNote).toHaveBeenCalledWith(note.analysisKey);
    expect(store.get(coachGameNoteOpenRequestAtom)).toBeNull();
    expect(document.querySelector('[data-testid="game-note-dialog"]')).not.toBeNull();
  });

  test("a failed Open read is reported, and a late read after leaving the tab opens nothing (area 1)", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(makeGameNotesList({ notes: [note], total: 1 }));
    mocks.notebookGetGameNote.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const store = createStore();
    store.set(coachNotebookKindAtom, "gameNote");
    store.set(coachGameNoteOpenRequestAtom, note.analysisKey);
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            <ControlledNotebookSection />
          </Provider>
        </MantineProvider>,
      );
    });
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ color: "danger" }),
    );
    expect(document.querySelector('[data-testid="game-note-dialog"]')).toBeNull();

    let resolveRead!: (value: GameNote | null) => void;
    mocks.notebookGetGameNote.mockReturnValueOnce(
      new Promise<GameNote | null>((resolve) => {
        resolveRead = resolve;
      }),
    );
    await act(async () => {
      store.set(coachGameNoteOpenRequestAtom, note.analysisKey);
    });
    await act(async () => {
      store.set(coachNotebookKindAtom, "principle");
    });
    await act(async () => {
      resolveRead(note);
    });
    expect(document.querySelector('[data-testid="game-note-dialog"]')).toBeNull();
  });

  test("a principle chip shows the title, then Kept or Broken as its own coloured mark, no colon", async () => {
    const note = makeGameNote({
      principleMarks: [
        { principleId: "p-1", principleTitle: "Take decisions quicker.", kept: true },
        { principleId: "p-2", principleTitle: "Check candidate moves", kept: false },
      ],
    });
    mocks.notebookListGameNotes.mockResolvedValue(makeGameNotesList({ notes: [note], total: 1 }));
    await renderSection();
    await act(async () => {});

    const kept = host.querySelector(`[data-testid="game-note-mark-${note.analysisKey}-p-1"]`)!;
    const broken = host.querySelector(`[data-testid="game-note-mark-${note.analysisKey}-p-2"]`)!;
    expect(kept.textContent).toBe("Take decisions quicker.Coach.Notebook.GameNote.Kept");
    expect(kept.textContent).not.toContain(":");
    const keptMark = kept.querySelector("[data-kept]")!;
    expect(keptMark.textContent).toBe("Coach.Notebook.GameNote.Kept");
    expect(keptMark.getAttribute("data-kept")).toBe("true");
    const brokenMark = broken.querySelector("[data-kept]")!;
    expect(brokenMark.textContent).toBe("Coach.Notebook.GameNote.Broken");
    expect(brokenMark.getAttribute("data-kept")).toBe("false");
  });

  test("ignores stale earlier list answers when search changes", async () => {
    const firstReq = deferred<GameNoteListResult>();
    const secondReq = deferred<GameNoteListResult>();
    mocks.notebookListGameNotes
      .mockReturnValueOnce(firstReq.promise)
      .mockReturnValueOnce(secondReq.promise);

    await renderSection("gameNote");

    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, "Elena");
    });

    const newNote = makeGameNote({ analysisKey: "b".repeat(64), white: "NewResult" });
    await act(async () => {
      secondReq.resolve(
        makeGameNotesList({
          notes: [newNote],
          total: 1,
          counts: {
            principles: 0,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 1,
            procedures: 0,
          },
        }),
      );
    });
    expect(host.textContent).toContain("NewResult");

    // Late answer from first request must be ignored
    const staleNote = makeGameNote({ analysisKey: "c".repeat(64), white: "StaleResult" });
    await act(async () => {
      firstReq.resolve(
        makeGameNotesList({
          notes: [staleNote],
          total: 1,
          counts: {
            principles: 0,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 1,
            procedures: 0,
          },
        }),
      );
    });
    expect(host.textContent).toContain("NewResult");
    expect(host.textContent).not.toContain("StaleResult");
  });

  test("opens game and takeaway position, toggles small board on request, and hides board/open on invalid stored position", async () => {
    const onNavigate = vi.fn();
    const note = makeGameNote({
      takeaways: [
        {
          id: "tk-valid",
          movesBefore: 1,
          positionFen: AFTER_E4_FEN,
          moveSan: "e5",
          moveLabel: "1... e5",
          categoryId: "cat-2",
          text: "Valid position takeaway",
        },
        {
          id: "tk-invalid",
          movesBefore: 0,
          positionFen: "not-a-valid-fen",
          moveSan: "e4",
          moveLabel: "1. e4",
          categoryId: null,
          text: "Invalid position takeaway",
        },
      ],
    });

    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote", onNavigate);
    await expandNote(note.analysisKey);

    // Invalid position takeaway renders text without board toggle or open button
    expect(host.querySelector('[data-testid="game-note-card-takeaway-tk-invalid"]')).not.toBeNull();
    expect(
      host.querySelector('[data-testid="game-note-takeaway-toggle-board-tk-invalid"]'),
    ).toBeNull();
    expect(host.querySelector('[data-testid="game-note-takeaway-open-tk-invalid"]')).toBeNull();

    // Valid position takeaway: board is hidden until requested
    expect(host.querySelector('[data-testid="game-note-takeaway-board-tk-valid"]')).toBeNull();
    await act(async () => {
      (
        host.querySelector(
          '[data-testid="game-note-takeaway-toggle-board-tk-valid"]',
        ) as HTMLButtonElement
      ).click();
    });
    expect(host.querySelector('[data-testid="game-note-takeaway-board-tk-valid"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mock-mini-board"]')).not.toBeNull();

    // Open game
    await act(async () => {
      (
        host.querySelector(
          `[data-testid="game-note-open-${note.analysisKey}"]`,
        ) as HTMLButtonElement
      ).click();
    });
    expect(mocks.createTab).toHaveBeenCalledTimes(1);
    expect(mocks.createTab.mock.calls[0][0].initialTree.position).toEqual([]);
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });

    // Open takeaway position (at movesBefore = 1 -> path [0])
    await act(async () => {
      (
        host.querySelector('[data-testid="game-note-takeaway-open-tk-valid"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.createTab).toHaveBeenCalledTimes(2);
    expect(mocks.createTab.mock.calls[1][0].initialTree.position).toEqual([0]);
    expect(mocks.navigate).toHaveBeenCalledTimes(2);

    // The wheel opens both behind the notebook.
    await wheelClick(host.querySelector(`[data-testid="game-note-open-${note.analysisKey}"]`)!);
    await wheelClick(host.querySelector('[data-testid="game-note-takeaway-open-tk-valid"]')!);
    await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalledTimes(4));
    expect(mocks.createTab.mock.calls.map(([args]) => args.background)).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(mocks.navigate).toHaveBeenCalledTimes(2);
  });

  test("edits a game note without a board and handles delete confirmation and failed delete", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    mocks.notebookGetGameNote.mockResolvedValue(note);

    await renderSection("gameNote");

    // Edit opens GameNoteDialog without a board
    await act(async () => {
      (
        host.querySelector(
          `[data-testid="game-note-edit-${note.analysisKey}"]`,
        ) as HTMLButtonElement
      ).click();
    });
    expect(document.querySelector('[data-testid="game-note-dialog"]')).not.toBeNull();
    const conclusionField = document.querySelector(
      '[data-testid="game-note-conclusion"]',
    ) as HTMLTextAreaElement;
    expect(conclusionField.value).toBe("Controlled the center well.");

    // Close edit dialog
    await act(async () => {
      const buttons = Array.from(
        document.querySelectorAll('[data-testid="game-note-dialog"] button'),
      );
      const cancelBtn = buttons.find((b) => b.textContent === "Common.Cancel") as HTMLButtonElement;
      cancelBtn.click();
    });

    // Delete asks once; failed delete leaves the note and shows notification
    mocks.notebookDeleteGameNote.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      (
        host.querySelector(
          `[data-testid="game-note-delete-${note.analysisKey}"]`,
        ) as HTMLButtonElement
      ).click();
    });
    expect(document.querySelector('[data-testid="notebook-delete-modal"]')).not.toBeNull();
    await act(async () => {
      (
        document.querySelector('[data-testid="notebook-delete-confirm"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookDeleteGameNote).toHaveBeenCalledWith(note.analysisKey, {
      kind: "replace",
    });
    expect(mocks.notificationsShow).toHaveBeenCalled();
    expect(host.querySelector(`[data-testid="game-note-card-${note.analysisKey}"]`)).not.toBeNull();
  });

  test("J1, J13, J14: uses game-note search placeholder, open-game failure message, and preserves exact move/badge case", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote");

    // J14: search placeholder reflects game-notes fields
    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    expect(searchInput.placeholder).toBe("Coach.Notebook.GameNote.SearchPlaceholder");
    await expandNote(note.analysisKey);

    // J13: move label and category/principle badges keep exact case without uppercase transform
    const takeawayEl = host.querySelector('[data-testid="game-note-card-takeaway-tk-1"]')!;
    const badges = Array.from(takeawayEl.querySelectorAll(".mantine-Badge-root")) as HTMLElement[];
    expect(badges.length).toBeGreaterThanOrEqual(2);
    expect(badges[0].textContent).toBe("1... e5");
    expect(badges[1].textContent).toBe("Calculation error");
    for (const badge of badges) {
      expect(badge.style.textTransform).toBe("none");
    }

    // J1: open failure notifies with Coach.Notebook.GameNote.OpenFailed (not OpenLessonFailed)
    mocks.createTab.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      (
        host.querySelector(
          `[data-testid="game-note-open-${note.analysisKey}"]`,
        ) as HTMLButtonElement
      ).click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Coach.Notebook.GameNote.OpenFailed" }),
    );
  });

  test("a takeaway's stored English move label reads in the chosen notation", async () => {
    const note = makeGameNote({
      takeaways: [
        {
          id: "tk-1",
          movesBefore: 2,
          positionFen: AFTER_E4_FEN,
          moveSan: "Nf3",
          moveLabel: "2. Nf3",
          categoryId: "cat-2",
          text: "Develop first.",
        },
      ],
    });
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, gameNotes: 1, coachNotes: 0, procedures: 0 },
      }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    const store = await renderSection("gameNote");
    await act(async () => store.set(moveNotationTypeAtom, "symbols"));
    await expandNote(note.analysisKey);
    const badge = host.querySelector(
      '[data-testid="game-note-card-takeaway-tk-1"] .mantine-Badge-root',
    );
    expect(badge?.textContent).toBe("2. ♘f3");
  });

  test("J4, J10: edit->save reloads, edit->delete emptied note reloads, and editing categories inside dialog reloads even when cancelled", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    mocks.notebookGetGameNote.mockResolvedValue(note);
    mocks.notebookSaveGameNote.mockResolvedValue({ ...note, conclusion: "Updated conclusion" });
    mocks.notebookDeleteGameNote.mockResolvedValue(undefined);

    await renderSection("gameNote");
    const listCallsBefore = mocks.notebookListGameNotes.mock.calls.length;
    const tallyCallsBefore = mocks.notebookMistakeTally.mock.calls.length;

    // 1. Edit -> Manage categories -> close categories -> cancel note edit (J4)
    await act(async () => {
      (
        host.querySelector(
          `[data-testid="game-note-edit-${note.analysisKey}"]`,
        ) as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="game-note-manage-categories"]') as HTMLButtonElement
      ).click();
    });
    expect(document.querySelector('[data-testid="mistake-categories-dialog"]')).not.toBeNull();
    await act(async () => {
      const closeBtn = Array.from(
        document.querySelectorAll('[data-testid="mistake-categories-dialog"] button'),
      ).find((b) => b.textContent === "Common.Close") as HTMLButtonElement;
      closeBtn.click();
    });
    await act(async () => {
      const cancelBtn = Array.from(
        document.querySelectorAll('[data-testid="game-note-dialog"] button'),
      ).find((b) => b.textContent === "Common.Cancel") as HTMLButtonElement;
      cancelBtn.click();
    });
    expect(mocks.notebookListGameNotes.mock.calls.length).toBeGreaterThan(listCallsBefore);
    expect(mocks.notebookMistakeTally.mock.calls.length).toBeGreaterThan(tallyCallsBefore);

    // 2. Edit -> Save reloads list (J10)
    const listCallsBeforeSave = mocks.notebookListGameNotes.mock.calls.length;
    await act(async () => {
      (
        host.querySelector(
          `[data-testid="game-note-edit-${note.analysisKey}"]`,
        ) as HTMLButtonElement
      ).click();
    });
    const conclusionField = document.querySelector(
      '[data-testid="game-note-conclusion"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setInputValue(conclusionField, "Updated conclusion");
    });
    await act(async () => {
      (document.querySelector('[data-testid="game-note-save"]') as HTMLButtonElement).click();
    });
    expect(mocks.notebookSaveGameNote).toHaveBeenCalledTimes(1);
    expect(mocks.notebookListGameNotes.mock.calls.length).toBeGreaterThan(listCallsBeforeSave);

    // 3. Edit -> empty note -> confirm delete emptied note reloads list (J10)
    const emptyableNote = makeGameNote({ principleMarks: [], takeaways: [] });
    mocks.notebookGetGameNote.mockResolvedValue(emptyableNote);
    const listCallsBeforeEmptyDel = mocks.notebookListGameNotes.mock.calls.length;
    await act(async () => {
      (
        host.querySelector(
          `[data-testid="game-note-edit-${note.analysisKey}"]`,
        ) as HTMLButtonElement
      ).click();
    });
    const emptyConclusion = document.querySelector(
      '[data-testid="game-note-conclusion"]',
    ) as HTMLTextAreaElement;
    await act(async () => {
      setInputValue(emptyConclusion, "");
    });
    await act(async () => {
      (document.querySelector('[data-testid="game-note-save"]') as HTMLButtonElement).click();
    });
    expect(document.querySelector('[data-testid="game-note-delete-empty-confirm"]')).not.toBeNull();
    await act(async () => {
      (
        document.querySelector('[data-testid="game-note-delete-empty-yes"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookDeleteGameNote).toHaveBeenCalledWith(note.analysisKey, {
      kind: "loaded",
      updatedAt: 1700000001000,
    });
    expect(mocks.notebookListGameNotes.mock.calls.length).toBeGreaterThan(listCallsBeforeEmptyDel);
  });

  test("J10: successful delete reloads list, Load more appends next page, and fatal store states render recovery UI", async () => {
    const note1 = makeGameNote({ analysisKey: "1".repeat(64), white: "FirstPlayer" });
    const note2 = makeGameNote({ analysisKey: "2".repeat(64), white: "SecondPlayer" });
    mocks.notebookListGameNotes
      .mockResolvedValueOnce(
        makeGameNotesList({
          notes: [note1],
          total: 2,
          counts: {
            principles: 0,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 2,
            procedures: 0,
          },
        }),
      )
      .mockResolvedValueOnce(
        makeGameNotesList({
          notes: [note2],
          total: 2,
          counts: {
            principles: 0,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 2,
            procedures: 0,
          },
        }),
      )
      .mockResolvedValue(
        makeGameNotesList({
          notes: [note2],
          total: 1,
          counts: {
            principles: 0,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 1,
            procedures: 0,
          },
        }),
      );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    mocks.notebookDeleteGameNote.mockResolvedValue(undefined);

    await renderSection("gameNote");
    expect(host.textContent).toContain("FirstPlayer");
    expect(host.textContent).not.toContain("SecondPlayer");

    // Load more appends page 2
    await act(async () => {
      (host.querySelector('[data-testid="notebook-load-more"]') as HTMLButtonElement).click();
    });
    expect(host.textContent).toContain("FirstPlayer");
    expect(host.textContent).toContain("SecondPlayer");

    // Successful delete reloads list
    const listCallsBeforeDel = mocks.notebookListGameNotes.mock.calls.length;
    await act(async () => {
      (
        host.querySelector(
          `[data-testid="game-note-delete-${note1.analysisKey}"]`,
        ) as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="notebook-delete-confirm"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookDeleteGameNote).toHaveBeenCalledWith(note1.analysisKey, {
      kind: "replace",
    });
    expect(mocks.notebookListGameNotes.mock.calls.length).toBeGreaterThan(listCallsBeforeDel);

    // Fatal store states on Game notes tab (list error) and propagated from tally
    for (const [code, testId] of [
      ["unavailable", "notebook-store-unavailable"],
      ["damaged", "notebook-store-damaged"],
      ["tooNew", "notebook-store-too-new"],
    ] as const) {
      await act(async () => root.unmount());
      root = createRoot(host);
      mocks.notebookListGameNotes.mockRejectedValueOnce(new NotebookCommandError(code));
      mocks.notebookMistakeTally.mockResolvedValueOnce(
        makeTally({ timeClasses: [], totalNotesInWindow: 0, rows: [], categoryTotals: [0, 0] }),
      );
      await renderSection("gameNote");
      expect(host.querySelector(`[data-testid="${testId}"]`)).not.toBeNull();
      expect(host.querySelector('[data-testid="notebook-list-error"]')).toBeNull();
    }

    // Fatal store state propagated from tally (even if list succeeded) -> recovery state, not retryable alert
    await act(async () => root.unmount());
    root = createRoot(host);
    mocks.notebookListGameNotes.mockResolvedValueOnce(
      makeGameNotesList({
        notes: [note1],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      }),
    );
    mocks.notebookMistakeTally.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await renderSection("gameNote");
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mistake-tally-error"]')).toBeNull();
  });
});

describe("Mistake tally (G5, G7, Contract-check difference 4)", () => {
  test("ranks the kinds by total with bars scaled to the largest, tints per-game counts by level, and toggles the uncategorized column", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      }),
    );
    // cat-1 total = 4 -> 100%, cat-2 total = 2 -> 50%
    // row a: cat-1 = 3 (level 3), cat-2 = 0 (dot, level 0)
    // row b: cat-1 = 1 (level 1), cat-2 = 2 (level 2)
    // uncategorizedTotal = 0 -> no uncategorized column
    mocks.notebookMistakeTally.mockResolvedValueOnce(makeTally());

    await renderSection("gameNote");

    expect(host.querySelector('[data-testid="tally-col-uncategorized"]')).toBeNull();
    expect(host.querySelector('[data-testid="mistake-tally-caption"]')!.textContent).toContain(
      "Coach.Notebook.Tally.Caption",
    );

    // The summary lists the kinds most frequent first.
    const summaryRows = Array.from(
      host.querySelectorAll('[data-testid="mistake-tally-summary"] > *'),
    ).map((row) => row.getAttribute("data-testid"));
    expect(summaryRows).toEqual(["tally-summary-cat-1", "tally-summary-cat-2"]);

    const sumCat1 = host.querySelector('[data-testid="tally-sum-cat-1"]')!;
    expect(sumCat1.textContent).toBe("4");
    expect((sumCat1.querySelector("[data-bar-fill]") as HTMLElement).style.width).toBe("100%");

    const sumCat2 = host.querySelector('[data-testid="tally-sum-cat-2"]')!;
    expect(sumCat2.textContent).toBe("2");
    expect((sumCat2.querySelector("[data-bar-fill]") as HTMLElement).style.width).toBe("50%");

    const level = (testId: string) =>
      host.querySelector(`[data-testid="${testId}"] [data-level]`)!.getAttribute("data-level");
    const cellA1 = host.querySelector(`[data-testid="tally-cell-${"a".repeat(64)}-cat-1"]`)!;
    expect(cellA1.textContent).toBe("3");
    expect(level(`tally-cell-${"a".repeat(64)}-cat-1`)).toBe("3");
    expect(level(`tally-cell-${"b".repeat(64)}-cat-1`)).toBe("1");
    expect(level(`tally-cell-${"b".repeat(64)}-cat-2`)).toBe("2");

    // Zero is a dot, still read as 0 by assistive technology.
    const cellA2 = host.querySelector(`[data-testid="tally-cell-${"a".repeat(64)}-cat-2"]`)!;
    expect(cellA2.textContent).toBe("0");
    expect(level(`tally-cell-${"a".repeat(64)}-cat-2`)).toBe("0");

    // Switch window to "all" with uncategorized > 0 and removed category (only cat-1 present)
    mocks.notebookMistakeTally.mockResolvedValueOnce(
      makeTally({
        window: "all",
        categories: [SAMPLE_CATEGORIES[0]],
        categoryTotals: [6],
        uncategorizedTotal: 3,
        rows: [
          {
            analysisKey: "a".repeat(64),
            white: "Felix",
            black: "Elena",
            date: "2026.11.28",
            categoryCounts: [3],
            uncategorizedCount: 3,
          },
        ],
      }),
    );

    await act(async () => {
      const radios = Array.from(
        host.querySelectorAll('[data-testid="mistake-tally-window"] input[type="radio"]'),
      ) as HTMLInputElement[];
      const allRadio = radios.find((r) => r.value === "all")!;
      allRadio.click();
    });

    expect(mocks.notebookMistakeTally).toHaveBeenLastCalledWith("all", []);
    expect(host.querySelector('[data-testid="tally-col-cat-2"]')).toBeNull();
    expect(host.querySelector('[data-testid="tally-col-uncategorized"]')).not.toBeNull();
    const sumUncat = host.querySelector('[data-testid="tally-sum-uncategorized"]')!;
    expect(sumUncat.textContent).toBe("3");
    expect((sumUncat.querySelector("[data-bar-fill]") as HTMLElement).style.width).toBe("50%");
  });

  test("failed tally shows error with retry instead of a table of zeros, and ignores late earlier-window answers", async () => {
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [makeGameNote()],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
      }),
    );

    const firstWin = deferred<MistakeTally>();
    const secondWin = deferred<MistakeTally>();
    mocks.notebookMistakeTally
      .mockReturnValueOnce(firstWin.promise)
      .mockReturnValueOnce(secondWin.promise);

    await renderSection("gameNote");

    // Switch to last30 before last10 resolves
    await act(async () => {
      const radios = Array.from(
        host.querySelectorAll('[data-testid="mistake-tally-window"] input[type="radio"]'),
      ) as HTMLInputElement[];
      radios.find((r) => r.value === "last30")!.click();
    });

    // Resolve second window first
    await act(async () => {
      secondWin.resolve(
        makeTally({
          window: "last30",
          totalNotesInWindow: 12,
          categoryTotals: [10, 5],
        }),
      );
    });
    expect(host.querySelector('[data-testid="tally-sum-cat-1"]')!.textContent).toBe("10");

    // Late answer from first window must be ignored
    await act(async () => {
      firstWin.resolve(
        makeTally({
          window: "last10",
          totalNotesInWindow: 2,
          categoryTotals: [1, 1],
        }),
      );
    });
    expect(host.querySelector('[data-testid="tally-sum-cat-1"]')!.textContent).toBe("10");

    // Switch to "all" and fail -> error alert with retry, NO table
    mocks.notebookMistakeTally.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      const radios = Array.from(
        host.querySelectorAll('[data-testid="mistake-tally-window"] input[type="radio"]'),
      ) as HTMLInputElement[];
      radios.find((r) => r.value === "all")!.click();
    });
    expect(host.querySelector('[data-testid="mistake-tally-error"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mistake-tally-table"]')).toBeNull();

    // Retry recovers
    mocks.notebookMistakeTally.mockResolvedValueOnce(
      makeTally({ window: "all", categoryTotals: [8, 4] }),
    );
    await act(async () => {
      (host.querySelector('[data-testid="mistake-tally-retry"]') as HTMLButtonElement).click();
    });
    expect(host.querySelector('[data-testid="mistake-tally-error"]')).toBeNull();
    expect(host.querySelector('[data-testid="tally-sum-cat-1"]')!.textContent).toBe("8");
  });

  test("J3, J5, J10: cancelled tally stops spinner, failed tally keeps category badges on cards, and Manage categories beside tally reloads on close", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
        categories: SAMPLE_CATEGORIES,
      }),
    );

    // J3: cancelled initial tally stops spinner and renders quiet state (no spinner, no error, no zero table)
    mocks.notebookMistakeTally.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await renderSection("gameNote");
    expect(host.querySelector('[data-testid="mistake-tally-loading"]')).toBeNull();
    expect(host.querySelector('[data-testid="mistake-tally-error"]')).toBeNull();
    expect(host.querySelector('[data-testid="mistake-tally-table"]')).toBeNull();

    // J5: failed tally does NOT hide category badges on GameNoteCard
    await act(async () => root.unmount());
    root = createRoot(host);
    mocks.notebookMistakeTally.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await renderSection("gameNote");
    expect(host.querySelector('[data-testid="mistake-tally-error"]')).not.toBeNull();
    expect(
      host.querySelector(`[data-testid="game-note-kinds-${note.analysisKey}"]`)!.textContent,
    ).toContain("Calculation error");

    // J10 / K3: "Manage categories…" beside the tally opens MistakeCategoriesDialog and reloads both tally and list on close
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    await act(async () => {
      (host.querySelector('[data-testid="mistake-tally-retry"]') as HTMLButtonElement).click();
    });
    const tallyCallsBeforeManage = mocks.notebookMistakeTally.mock.calls.length;
    const listCallsBeforeManage = mocks.notebookListGameNotes.mock.calls.length;
    await act(async () => {
      (
        host.querySelector('[data-testid="mistake-tally-manage-categories"]') as HTMLButtonElement
      ).click();
    });
    expect(document.querySelector('[data-testid="mistake-categories-dialog"]')).not.toBeNull();
    await act(async () => {
      const closeBtn = Array.from(
        document.querySelectorAll('[data-testid="mistake-categories-dialog"] button'),
      ).find((b) => b.textContent === "Common.Close") as HTMLButtonElement;
      closeBtn.click();
    });
    expect(mocks.notebookMistakeTally.mock.calls.length).toBeGreaterThan(tallyCallsBeforeManage);
    expect(mocks.notebookListGameNotes.mock.calls.length).toBeGreaterThan(listCallsBeforeManage);
  });
});

describe("Principles tab counts (G5, G7, Contract-check difference 4)", () => {
  test("one time-control choice filters the tally and the principles and stays (rapid beside classical)", async () => {
    const button = (label: string) =>
      Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
        (candidate) =>
          candidate.getAttribute("aria-label") === label || candidate.textContent === label,
      );
    const toggles = () => host.querySelector('[aria-label="Board.Database.TimeClasses"]');
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({ notes: [makeGameNote()], total: 1 }),
    );
    // Notes of one time control offer no choice.
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    await renderSection("gameNote");
    expect(host.querySelector('[data-testid="mistake-tally-table"]')).not.toBeNull();
    expect(toggles()).toBeNull();

    mocks.notebookMistakeTally.mockResolvedValue(
      makeTally({ timeClasses: ["rapid", "classical"] }),
    );
    await act(async () => root.unmount());
    root = createRoot(host);
    const store = await renderSection("gameNote");
    expect(toggles()).not.toBeNull();
    expect(mocks.notebookMistakeTally).toHaveBeenLastCalledWith("last10", []);
    await act(async () => button("TimeControl.Classical")!.click());
    expect(mocks.notebookMistakeTally).toHaveBeenLastCalledWith("last10", ["classical"]);

    // The principles count the same games and say so.
    mocks.notebookListEntries.mockResolvedValue(
      makeEntriesResult([makePrincipleEntry({ id: "p-1", inFocus: true })]),
    );
    mocks.notebookPrincipleCounts.mockResolvedValue([{ principleId: "p-1", kept: 7, rated: 10 }]);
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderSection("principle", undefined, store);
    expect(mocks.notebookPrincipleCounts).toHaveBeenLastCalledWith(["p-1"], ["classical"]);
    expect(
      host.querySelector('[data-testid="notebook-principle-count-p-1"]')!.textContent,
    ).toContain(" · TimeControl.Classical");

    // A filter no note fits any more keeps the card, so it can be switched off.
    mocks.notebookMistakeTally.mockResolvedValue(
      makeTally({ timeClasses: ["rapid"], totalNotesInWindow: 0, rows: [] }),
    );
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderSection("gameNote", undefined, store);
    expect(host.querySelector('[data-testid="mistake-tally-none"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mistake-tally-summary"]')).toBeNull();
    await act(async () => button("Board.Database.TimeClasses.All")!.click());
    expect(mocks.notebookMistakeTally).toHaveBeenLastCalledWith("last10", []);
  });

  test("renders proportional meter for counted principles, zero draws no fill, and omits unrated principles", async () => {
    const p1 = makePrincipleEntry({ id: "p-1", title: "Principle A", inFocus: true });
    const p2 = makePrincipleEntry({ id: "p-2", title: "Principle B", inFocus: true });
    const p3 = makePrincipleEntry({ id: "p-3", title: "Principle C", inFocus: true });
    mocks.notebookListEntries.mockResolvedValue(makeEntriesResult([p1, p2, p3]));
    mocks.notebookPrincipleCounts.mockResolvedValue([
      { principleId: "p-1", kept: 7, rated: 10 },
      { principleId: "p-2", kept: 0, rated: 4 },
      // p-3 unrated (omitted)
    ]);

    await renderSection("principle");

    const c1 = host.querySelector('[data-testid="notebook-principle-count-p-1"]')!;
    expect(c1).not.toBeNull();
    expect(c1.textContent).toContain('"kept":7,"rated":10');
    expect((c1.querySelector("[data-bar-fill]") as HTMLElement).style.width).toBe("70%");

    // Zero kept draws NO fill element, text still shown
    const c2 = host.querySelector('[data-testid="notebook-principle-count-p-2"]')!;
    expect(c2).not.toBeNull();
    expect(c2.textContent).toContain('"kept":0,"rated":4');
    expect(c2.querySelector("[data-bar-fill]")).toBeNull();

    // Unrated principle shows nothing
    expect(host.querySelector('[data-testid="notebook-principle-count-p-3"]')).toBeNull();
  });

  test("shows principles without counts and logs failure when counts fail; cancellation is not logged", async () => {
    const p1 = makePrincipleEntry({ id: "p-1", inFocus: true });
    mocks.notebookListEntries.mockResolvedValue(makeEntriesResult([p1]));
    mocks.notebookPrincipleCounts.mockRejectedValueOnce(new NotebookCommandError("storage"));

    await renderSection("principle");

    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-principle-count-p-1"]')).toBeNull();
    expect(mocks.warnSafely).toHaveBeenCalledTimes(1);

    // Cancellation is NOT logged
    mocks.warnSafely.mockClear();
    mocks.notebookPrincipleCounts.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderSection("principle");
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).not.toBeNull();
    expect(mocks.warnSafely).not.toHaveBeenCalled();
  });

  test("ignores late principle counts answer from an earlier load", async () => {
    const p1 = makePrincipleEntry({ id: "p-1", inFocus: true });
    const p2 = makePrincipleEntry({ id: "p-2", inFocus: true });
    const firstCounts = deferred<Array<{ principleId: string; kept: number; rated: number }>>();
    const secondCounts = deferred<Array<{ principleId: string; kept: number; rated: number }>>();

    mocks.notebookListEntries
      .mockResolvedValueOnce(makeEntriesResult([p1]))
      .mockResolvedValueOnce(makeEntriesResult([p1, p2]));
    mocks.notebookPrincipleCounts
      .mockReturnValueOnce(firstCounts.promise)
      .mockReturnValueOnce(secondCounts.promise);

    await renderSection("principle");

    // Trigger reload with a second principle so principleIdsKey changes
    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, "Principle");
    });

    await act(async () => {
      secondCounts.resolve([{ principleId: "p-1", kept: 9, rated: 10 }]);
    });
    expect(
      host.querySelector('[data-testid="notebook-principle-count-p-1"]')!.textContent,
    ).toContain('"kept":9,"rated":10');

    // Late answer from first load must be ignored
    await act(async () => {
      firstCounts.resolve([{ principleId: "p-1", kept: 1, rated: 10 }]);
    });
    expect(
      host.querySelector('[data-testid="notebook-principle-count-p-1"]')!.textContent,
    ).toContain('"kept":9,"rated":10');
  });

  test("switching to Game notes with Show archived enabled passes includeArchived so tab badges stay the same (L4)", async () => {
    mocks.notebookListEntries.mockImplementation((query: { includeArchived: boolean }) =>
      Promise.resolve({
        entries: [],
        total: 0,
        counts: {
          principles: query.includeArchived ? 4 : 1,
          lessons: 2,
          notes: 3,
          coachNotes: 0,
          gameNotes: 2,
          procedures: 0,
        },
        focusCount: 0,
        groups: [],
        latestBackupDate: null,
      }),
    );
    mocks.notebookListGameNotes.mockImplementation((query: { includeArchived: boolean }) =>
      Promise.resolve(
        makeGameNotesList({
          counts: {
            principles: query.includeArchived ? 4 : 1,
            lessons: 2,
            notes: 3,
            coachNotes: 0,
            gameNotes: 2,
            procedures: 0,
          },
        }),
      ),
    );

    await renderSection("principle");

    // Toggle "Show archived" on -> principles badge becomes 4
    const showArchivedSwitch = host.querySelector<HTMLInputElement>(
      '[data-testid="notebook-show-archived"]',
    )!;
    await act(async () => {
      showArchivedSwitch.click();
    });
    expect(host.querySelector('[data-testid="notebook-tab-principle"]')?.textContent).toContain(
      "4",
    );

    // Switch to Game notes tab -> notebookListGameNotes receives includeArchived: true and badge stays 4
    const gameNotesTab = host.querySelector<HTMLButtonElement>(
      '[data-testid="notebook-tab-gameNote"]',
    )!;
    await act(async () => {
      gameNotesTab.click();
    });
    expect(mocks.notebookListGameNotes).toHaveBeenCalledWith(
      expect.objectContaining({ includeArchived: true }),
    );
    expect(host.querySelector('[data-testid="notebook-tab-principle"]')?.textContent).toContain(
      "4",
    );
  });
});

describe("reloads after a Coach answer (2026-12-10)", () => {
  test("an empty tally stays hidden while it is read again", async () => {
    const store = await renderSection("gameNote");
    await act(async () => {});
    expect(host.querySelector('[data-testid="mistake-tally-card"]')).toBeNull();
    mocks.notebookMistakeTally.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    expect(host.querySelector('[data-testid="mistake-tally-card"]')).toBeNull();
  });
});

describe("Game-note list navigation (collapsed notes, kind filter, tally rows)", () => {
  const KEY_A = "a".repeat(64);
  const KEY_B = "b".repeat(64);

  test("notes start collapsed with their takeaways counted by kind; a note and the whole list expand and collapse", async () => {
    const noteA = makeGameNote({
      takeaways: [
        {
          id: "tk-1",
          movesBefore: 1,
          positionFen: AFTER_E4_FEN,
          moveSan: "e5",
          moveLabel: "1... e5",
          categoryId: "cat-2",
          text: "Double check tactical replies.",
        },
        {
          id: "tk-2",
          movesBefore: 0,
          positionFen: null,
          moveSan: null,
          moveLabel: null,
          categoryId: "cat-2",
          text: "Second calculation slip.",
        },
        {
          id: "tk-3",
          movesBefore: 0,
          positionFen: null,
          moveSan: null,
          moveLabel: null,
          categoryId: null,
          text: "Without a kind.",
        },
      ],
    });
    const noteB = makeGameNote({ analysisKey: KEY_B, white: "Marcus" });
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({ notes: [noteA, noteB], total: 2 }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote");

    // Collapsed: no takeaway text, the kinds counted, the toggle names how many takeaways wait.
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_A}"]`)).toBeNull();
    expect(host.textContent).not.toContain("Second calculation slip.");
    const kinds = host.querySelector(`[data-testid="game-note-kinds-${KEY_A}"]`)!;
    expect(kinds.textContent).toContain("Calculation error2");
    expect(kinds.textContent).toContain("Coach.Notebook.GameNote.NoCategory1");
    const toggle = host.querySelector(
      `[data-testid="game-note-toggle-${KEY_A}"]`,
    ) as HTMLButtonElement;
    expect(toggle.textContent).toContain("Coach.Notebook.GameNote.ShowTakeaways");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    await expandNote(KEY_A);
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_A}"]`)).not.toBeNull();
    expect(host.textContent).toContain("Second calculation slip.");
    expect(host.querySelector(`[data-testid="game-note-kinds-${KEY_A}"]`)).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_B}"]`)).toBeNull();

    // Expand all opens every listed note; Collapse all closes them again.
    const expandAll = () =>
      host.querySelector('[data-testid="notebook-expand-all"]') as HTMLButtonElement;
    expect(expandAll().textContent).toBe("Coach.Notebook.GameNote.ExpandAll");
    await act(async () => expandAll().click());
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_B}"]`)).not.toBeNull();
    expect(expandAll().textContent).toBe("Coach.Notebook.GameNote.CollapseAll");
    await act(async () => expandAll().click());
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_A}"]`)).toBeNull();
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_B}"]`)).toBeNull();
  });

  test("a note without takeaways whose conclusion is cut opens with Show more and closes with Show less", async () => {
    // jsdom lays nothing out: the conclusion reports more height than its two-line box.
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(120);
    const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
    onTestFinished(() => {
      scrollHeight.mockRestore();
      clientHeight.mockRestore();
    });
    const note = makeGameNote({ takeaways: [], conclusion: "A long conclusion. ".repeat(20) });
    mocks.notebookListGameNotes.mockResolvedValue(makeGameNotesList({ notes: [note], total: 1 }));
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote");
    const toggle = () =>
      host.querySelector(`[data-testid="game-note-toggle-${KEY_A}"]`) as HTMLButtonElement | null;
    const conclusion = () =>
      host.querySelector(`[data-testid="game-note-conclusion-${KEY_A}"]`) as HTMLElement;
    expect(toggle()!.textContent).toBe("Coach.Notebook.GameNote.ShowMore");
    expect(conclusion().hasAttribute("data-clamped")).toBe(true);
    await act(async () => toggle()!.click());
    expect(toggle()!.textContent).toBe("Coach.Notebook.GameNote.ShowLess");
    expect(conclusion().hasAttribute("data-clamped")).toBe(false);
    await act(async () => toggle()!.click());
    expect(toggle()!.textContent).toBe("Coach.Notebook.GameNote.ShowMore");
  });

  test("a conclusion longer than two lines keeps its toggle when it comes back open", async () => {
    // With a line height to read, the conclusion is measured in lines, open or collapsed: an open
    // note shows its whole text (scrollHeight equals clientHeight) and still knows it is long.
    const getComputedStyleSpy = vi
      .spyOn(window, "getComputedStyle")
      .mockImplementation(() => ({ lineHeight: "20px" }) as CSSStyleDeclaration);
    const scrollHeight = vi
      .spyOn(HTMLElement.prototype, "scrollHeight", "get")
      .mockReturnValue(100);
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(100);
    onTestFinished(() => {
      getComputedStyleSpy.mockRestore();
      scrollHeight.mockRestore();
      clientHeight.mockRestore();
    });
    const note = makeGameNote({ takeaways: [], conclusion: "A long conclusion. ".repeat(20) });
    mocks.notebookListGameNotes.mockResolvedValue(makeGameNotesList({ notes: [note], total: 1 }));
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    const store = await renderSection("gameNote");
    await act(async () => {
      (host.querySelector('[data-testid="notebook-expand-all"]') as HTMLButtonElement).click();
    });
    // Leave the tab and come back: the card mounts open.
    await act(async () => store.set(coachNotebookKindAtom, "principle"));
    await act(async () => store.set(coachNotebookKindAtom, "gameNote"));
    const toggle = host.querySelector(`[data-testid="game-note-toggle-${KEY_A}"]`);
    expect(toggle?.textContent).toBe("Coach.Notebook.GameNote.ShowLess");

    // Two lines of text are not longer than a collapsed note: no toggle.
    scrollHeight.mockReturnValue(40);
    clientHeight.mockReturnValue(40);
    await act(async () => store.set(coachNotebookKindAtom, "principle"));
    await act(async () => store.set(coachNotebookKindAtom, "gameNote"));
    expect(host.querySelector(`[data-testid="game-note-toggle-${KEY_A}"]`)).toBeNull();
  });

  test("a note with nothing to cut has no toggle, also after Expand all", async () => {
    const note = makeGameNote({ takeaways: [] });
    mocks.notebookListGameNotes.mockResolvedValue(makeGameNotesList({ notes: [note], total: 1 }));
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote");
    const toggle = () => host.querySelector(`[data-testid="game-note-toggle-${KEY_A}"]`);
    expect(toggle()).toBeNull();
    await act(async () => {
      (host.querySelector('[data-testid="notebook-expand-all"]') as HTMLButtonElement).click();
    });
    expect(toggle()).toBeNull();
  });

  test("the summary ranks kinds by total, equal totals in category order, and three or more takeaways take the strongest tint", async () => {
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({ notes: [makeGameNote()], total: 1 }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(
      makeTally({
        totalNotesInWindow: 1,
        categoryTotals: [1, 4],
        uncategorizedTotal: 4,
        rows: [
          {
            analysisKey: KEY_A,
            white: "Felix",
            black: "Elena",
            date: "2026.11.28",
            categoryCounts: [1, 4],
            uncategorizedCount: 4,
          },
        ],
      }),
    );

    await renderSection("gameNote");
    const summaryRows = Array.from(
      host.querySelectorAll('[data-testid="mistake-tally-summary"] > *'),
    ).map((row) => row.getAttribute("data-testid"));
    expect(summaryRows).toEqual([
      "tally-summary-cat-2",
      "tally-summary-uncategorized",
      "tally-summary-cat-1",
    ]);
    // Takeaways without a kind are counted but cannot narrow the list.
    expect(host.querySelector('[data-testid="tally-summary-uncategorized"]')!.tagName).not.toBe(
      "BUTTON",
    );
    expect(
      host
        .querySelector(`[data-testid="tally-cell-${KEY_A}-cat-2"] [data-level]`)!
        .getAttribute("data-level"),
    ).toBe("3");
  });

  test("a kind in the tally summary narrows the list to its games until it is selected again or cleared", async () => {
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({ notes: [makeGameNote()], total: 1 }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    const store = await renderSection("gameNote");
    expect(mocks.notebookListGameNotes).toHaveBeenLastCalledWith(
      expect.objectContaining({ categoryId: null }),
    );
    expect(host.querySelector('[data-testid="notebook-kind-filter"]')).toBeNull();

    const summaryRow = () =>
      host.querySelector('[data-testid="tally-summary-cat-1"]') as HTMLButtonElement;
    await act(async () => summaryRow().click());
    expect(mocks.notebookListGameNotes).toHaveBeenLastCalledWith(
      expect.objectContaining({ categoryId: "cat-1", offset: 0 }),
    );
    expect(summaryRow().getAttribute("aria-pressed")).toBe("true");
    // The Coach is told the filter by the name the player gave the kind.
    expect(store.get(coachNotebookSnapshotAtom).mistakeKind).toBe("Own candidate missed");
    expect(host.querySelector('[data-testid="notebook-kind-filter"]')!.textContent).toContain(
      "Coach.Notebook.GameNote.KindFilter",
    );

    // Selecting the active kind again lifts the filter.
    await act(async () => summaryRow().click());
    expect(store.get(coachNotebookSnapshotAtom).mistakeKind).toBeNull();
    expect(mocks.notebookListGameNotes).toHaveBeenLastCalledWith(
      expect.objectContaining({ categoryId: null }),
    );
    expect(summaryRow().getAttribute("aria-pressed")).toBe("false");

    // The × beside the filter line lifts it too.
    await act(async () => summaryRow().click());
    await act(async () => {
      (
        host.querySelector('[data-testid="notebook-kind-filter-clear"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookListGameNotes).toHaveBeenLastCalledWith(
      expect.objectContaining({ categoryId: null }),
    );
    expect(host.querySelector('[data-testid="notebook-kind-filter"]')).toBeNull();
  });

  test("a tally row brings its note into view expanded, reading further pages and dropping a search that hides it", async () => {
    // Watches the file's scrollIntoView stub; restored after the test.
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    onTestFinished(() => scrollIntoView.mockRestore());
    const noteA = makeGameNote();
    const noteB = makeGameNote({ analysisKey: KEY_B, white: "Marcus" });
    mocks.notebookListGameNotes.mockImplementation(async (query) => {
      if (query.search !== null) {
        return makeGameNotesList({ notes: [], total: 0 });
      }
      return query.offset === 0
        ? makeGameNotesList({ notes: [noteB], total: 2 })
        : makeGameNotesList({ notes: [noteA], total: 2 });
    });
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote");
    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, "nobody");
    });
    expect(host.querySelector(`[data-testid="game-note-card-${KEY_A}"]`)).toBeNull();

    await act(async () => {
      (host.querySelector(`[data-testid="tally-open-${KEY_A}"]`) as HTMLButtonElement).click();
    });
    await vi.waitFor(() => {
      expect(
        host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_A}"]`),
      ).not.toBeNull();
    });

    // The search was dropped and the second page read to reach the note.
    expect(searchInput.value).toBe("");
    expect(mocks.notebookListGameNotes).toHaveBeenCalledWith(
      expect.objectContaining({ search: null, offset: 1 }),
    );
    // Only the requested note opens.
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_B}"]`)).toBeNull();
    await vi.waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(document.activeElement?.id).toBe(`game-note-${KEY_A}`);
  });
  test("a tally row drops a kind filter that hides its note, and a note that is gone ends the request", async () => {
    const noteB = makeGameNote({ analysisKey: KEY_B, white: "Marcus" });
    mocks.notebookListGameNotes.mockImplementation(async (query) =>
      query.categoryId === "cat-1"
        ? makeGameNotesList({ notes: [], total: 0 })
        : makeGameNotesList({ notes: [noteB], total: 1 }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote");
    await act(async () => {
      (host.querySelector('[data-testid="tally-summary-cat-1"]') as HTMLButtonElement).click();
    });
    // No note has the kind: the empty state says so and offers to lift the filter.
    const empty = host.querySelector('[data-testid="notebook-empty-search"]')!;
    expect(empty.textContent).toContain("Coach.Notebook.GameNote.KindFilterEmpty");
    expect(empty.textContent).toContain("Coach.Notebook.GameNote.ClearKindFilter");
    await act(async () => {
      (
        host.querySelector('[data-testid="notebook-empty-clear-search"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.notebookListGameNotes).toHaveBeenLastCalledWith(
      expect.objectContaining({ categoryId: null }),
    );
    await act(async () => {
      (host.querySelector('[data-testid="tally-summary-cat-1"]') as HTMLButtonElement).click();
    });

    // The row itself is the target; the note it names is in no list at all.
    await act(async () => {
      (host.querySelector(`[data-testid="tally-row-${KEY_A}"]`) as HTMLElement).click();
    });
    await vi.waitFor(() => {
      expect(mocks.notebookListGameNotes).toHaveBeenLastCalledWith(
        expect.objectContaining({ categoryId: null }),
      );
    });
    const calls = mocks.notebookListGameNotes.mock.calls.length;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(mocks.notebookListGameNotes.mock.calls.length).toBe(calls);
    expect(host.querySelector(`[data-testid="game-note-card-${KEY_B}"]`)).not.toBeNull();
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_B}"]`)).toBeNull();
  });

  test("a cancelled or failed page read ends a tally row's request instead of reading again", async () => {
    const noteB = makeGameNote({ analysisKey: KEY_B, white: "Marcus" });
    let secondPage: () => Promise<GameNoteListResult> = () =>
      Promise.reject(new NotebookCommandError("cancelled"));
    mocks.notebookListGameNotes.mockImplementation(async (query) =>
      query.offset === 0 ? makeGameNotesList({ notes: [noteB], total: 2 }) : secondPage(),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    const secondPageReads = () =>
      mocks.notebookListGameNotes.mock.calls.filter(([query]) => query.offset === 1).length;
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

    await renderSection("gameNote");
    const openA = () =>
      (host.querySelector(`[data-testid="tally-open-${KEY_A}"]`) as HTMLButtonElement).click();

    await act(async () => openA());
    await settle();
    expect(secondPageReads()).toBe(1);

    secondPage = () => Promise.reject(new NotebookCommandError("storage"));
    await act(async () => openA());
    await settle();
    expect(secondPageReads()).toBe(2);
    expect(host.querySelector('[data-testid="notebook-list-error"]')).not.toBeNull();
  });

  test("the kind filter keeps the tab's count, names its own total, and ends when its kind is removed", async () => {
    mocks.notebookListGameNotes.mockImplementation(async (query) =>
      makeGameNotesList({
        notes: [makeGameNote()],
        total: query.categoryId === "cat-1" ? 1 : 5,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 5, procedures: 0 },
      }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote");
    await act(async () => {
      (host.querySelector('[data-testid="tally-summary-cat-1"]') as HTMLButtonElement).click();
    });
    expect(host.querySelector('[data-testid="notebook-tab-gameNote"]')!.textContent).toContain("5");
    const filterLine = host.querySelector('[data-testid="notebook-kind-filter"]')!.textContent;
    expect(filterLine).toContain('"count":1');
    expect(filterLine).toContain('"kind":"Own candidate missed"');

    // Manage categories removes the kind: the next list no longer has it, so the filter ends.
    mocks.notebookListGameNotes.mockImplementation(async () =>
      makeGameNotesList({
        notes: [makeGameNote()],
        total: 5,
        categories: [SAMPLE_CATEGORIES[1]],
      }),
    );
    await act(async () => {
      (
        host.querySelector('[data-testid="mistake-tally-manage-categories"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      const closeBtn = Array.from(
        document.querySelectorAll('[data-testid="mistake-categories-dialog"] button'),
      ).find((b) => b.textContent === "Common.Close") as HTMLButtonElement;
      closeBtn.click();
    });
    await vi.waitFor(() => {
      expect(mocks.notebookListGameNotes).toHaveBeenLastCalledWith(
        expect.objectContaining({ categoryId: null }),
      );
    });
    expect(host.querySelector('[data-testid="notebook-kind-filter"]')).toBeNull();
  });
  test("a tally row clears a search that cannot be run, and leaving the tab or a damaged notebook ends its request", async () => {
    const noteA = makeGameNote();
    const noteB = makeGameNote({ analysisKey: KEY_B, white: "Marcus" });
    let secondPage = deferred<GameNoteListResult>();
    mocks.notebookListGameNotes.mockImplementation(async (query) =>
      query.offset === 0 ? makeGameNotesList({ notes: [noteB], total: 2 }) : secondPage.promise,
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    const store = await renderSection("gameNote");
    const searchInput = () =>
      host.querySelector('[data-testid="notebook-search-input"]') as HTMLInputElement;
    const openA = () =>
      act(async () => {
        (host.querySelector(`[data-testid="tally-open-${KEY_A}"]`) as HTMLButtonElement).click();
      });

    // A search too long to run is dropped, and the request goes on to read the next page.
    await act(async () => {
      setInputValue(searchInput(), "x".repeat(NOTEBOOK_MAX_SEARCH_CHARS + 1));
    });
    await openA();
    await vi.waitFor(() => expect(searchInput().value).toBe(""));
    await vi.waitFor(() =>
      expect(mocks.notebookListGameNotes).toHaveBeenLastCalledWith(
        expect.objectContaining({ offset: 1 }),
      ),
    );

    // Leaving the tab while the page is read ends the request: coming back opens nothing.
    await act(async () => store.set(coachNotebookKindAtom, "principle"));
    await act(async () => secondPage.resolve(makeGameNotesList({ notes: [noteA], total: 2 })));
    await act(async () => store.set(coachNotebookKindAtom, "gameNote"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_A}"]`)).toBeNull();

    // A damaged notebook during the page read ends the request without reading again.
    secondPage = deferred<GameNoteListResult>();
    const reads = () =>
      mocks.notebookListGameNotes.mock.calls.filter(([query]) => query.offset === 1).length;
    await openA();
    const before = reads();
    await act(async () => secondPage.reject(new NotebookCommandError("damaged")));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
    expect(reads()).toBe(before);
  });
  test("a tally row's request ends when the read after dropping a search is cancelled, so a later reload opens nothing", async () => {
    const noteA = makeGameNote();
    let unfiltered: () => Promise<GameNoteListResult> = async () =>
      makeGameNotesList({ notes: [], total: 0 });
    mocks.notebookListGameNotes.mockImplementation(async (query) =>
      query.search !== null ? makeGameNotesList({ notes: [], total: 0 }) : unfiltered(),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    await renderSection("gameNote");
    await act(async () => {
      setInputValue(
        host.querySelector('[data-testid="notebook-search-input"]') as HTMLInputElement,
        "nobody",
      );
    });

    unfiltered = () => Promise.reject(new NotebookCommandError("cancelled"));
    await act(async () => {
      (host.querySelector(`[data-testid="tally-open-${KEY_A}"]`) as HTMLButtonElement).click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // A later reload that does list the note leaves it closed.
    unfiltered = async () => makeGameNotesList({ notes: [noteA], total: 1 });
    await act(async () => {
      (
        host.querySelector('[data-testid="mistake-tally-manage-categories"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      const closeBtn = Array.from(
        document.querySelectorAll('[data-testid="mistake-categories-dialog"] button'),
      ).find((b) => b.textContent === "Common.Close") as HTMLButtonElement;
      closeBtn.click();
    });
    await vi.waitFor(() =>
      expect(host.querySelector(`[data-testid="game-note-card-${KEY_A}"]`)).not.toBeNull(),
    );
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_A}"]`)).toBeNull();
  });
  test("a tally row clicked after the list's read was cancelled ends at once, so a later reload opens nothing", async () => {
    const noteA = makeGameNote();
    let listRead: () => Promise<GameNoteListResult> = () =>
      Promise.reject(new NotebookCommandError("cancelled"));
    mocks.notebookListGameNotes.mockImplementation(() => listRead());
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    await renderSection("gameNote");
    expect(host.querySelector('[data-testid="notebook-game-notes-list"]')).toBeNull();

    await act(async () => {
      (host.querySelector(`[data-testid="tally-open-${KEY_A}"]`) as HTMLButtonElement).click();
    });

    listRead = async () => makeGameNotesList({ notes: [noteA], total: 1 });
    await act(async () => {
      (
        host.querySelector('[data-testid="mistake-tally-manage-categories"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      const closeBtn = Array.from(
        document.querySelectorAll('[data-testid="mistake-categories-dialog"] button'),
      ).find((b) => b.textContent === "Common.Close") as HTMLButtonElement;
      closeBtn.click();
    });
    await vi.waitFor(() =>
      expect(host.querySelector(`[data-testid="game-note-card-${KEY_A}"]`)).not.toBeNull(),
    );
    expect(host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_A}"]`)).toBeNull();
  });
  test("an earlier cancelled list read does not end a tally row's request whose own read is still to come", async () => {
    const noteA = makeGameNote();
    let unfiltered: () => Promise<GameNoteListResult> = () =>
      Promise.reject(new NotebookCommandError("cancelled"));
    mocks.notebookListGameNotes.mockImplementation((query) =>
      query.search !== null
        ? Promise.resolve(makeGameNotesList({ notes: [], total: 0 }))
        : unfiltered(),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    await renderSection("gameNote");
    // The first read was cancelled; a search then lists nothing.
    await act(async () => {
      setInputValue(
        host.querySelector('[data-testid="notebook-search-input"]') as HTMLInputElement,
        "nobody",
      );
    });

    // The row drops the search; the unfiltered read it starts now lists the note.
    unfiltered = async () => makeGameNotesList({ notes: [noteA], total: 1 });
    await act(async () => {
      (host.querySelector(`[data-testid="tally-open-${KEY_A}"]`) as HTMLButtonElement).click();
    });
    await vi.waitFor(() =>
      expect(
        host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_A}"]`),
      ).not.toBeNull(),
    );
  });
  test("a reload that supersedes a tally row's page read reads the page again and opens the note", async () => {
    const noteA = makeGameNote();
    const noteB = makeGameNote({ analysisKey: KEY_B, white: "Marcus" });
    const firstSecondPage = deferred<GameNoteListResult>();
    let secondPage: () => Promise<GameNoteListResult> = () => firstSecondPage.promise;
    mocks.notebookListGameNotes.mockImplementation((query) =>
      query.offset === 0
        ? Promise.resolve(makeGameNotesList({ notes: [noteB], total: 2 }))
        : secondPage(),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());
    await renderSection("gameNote");
    const secondPageReads = () =>
      mocks.notebookListGameNotes.mock.calls.filter(([query]) => query.offset === 1).length;

    await act(async () => {
      (host.querySelector(`[data-testid="tally-open-${KEY_A}"]`) as HTMLButtonElement).click();
    });
    expect(secondPageReads()).toBe(1);

    // A reload (Manage categories closed) supersedes the page read before it answers.
    secondPage = async () => makeGameNotesList({ notes: [noteA], total: 2 });
    await act(async () => {
      (
        host.querySelector('[data-testid="mistake-tally-manage-categories"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      const closeBtn = Array.from(
        document.querySelectorAll('[data-testid="mistake-categories-dialog"] button'),
      ).find((b) => b.textContent === "Common.Close") as HTMLButtonElement;
      closeBtn.click();
    });
    await act(async () => firstSecondPage.resolve(makeGameNotesList({ notes: [], total: 2 })));

    await vi.waitFor(() =>
      expect(
        host.querySelector(`[data-testid="game-note-takeaways-list-${KEY_A}"]`),
      ).not.toBeNull(),
    );
    expect(secondPageReads()).toBe(2);
  });
});
