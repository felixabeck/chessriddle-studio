import { MantineProvider } from "@mantine/core";
import { createStore, Provider, useAtom } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  GameNote,
  GameNoteListResult,
  MistakeCategory,
  MistakeTally,
  NotebookEntry,
  NotebookListResult,
} from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import {
  coachGameNoteOpenRequestAtom,
  coachNotebookKindAtom,
  coachNotebookRevisionAtom,
  coachNotebookShowArchivedAtom,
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
    ...overrides,
  };
}

function makeGameNotesList(overrides: Partial<GameNoteListResult> = {}): GameNoteListResult {
  return {
    notes: [],
    total: 0,
    counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0 },
    categories: SAMPLE_CATEGORIES,
    latestBackupDate: null,
    ...overrides,
  };
}

function makeTally(overrides: Partial<MistakeTally> = {}): MistakeTally {
  return {
    window: "last10",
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
    coachChanged: false,
    ...overrides,
  };
}

function makeEntriesResult(entries: NotebookEntry[]): NotebookListResult {
  return {
    entries,
    total: entries.length,
    counts: { principles: entries.length, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 2 },
    focusCount: entries.filter((e) => e.inFocus).length,
    groups: [],
    latestBackupDate: null,
  };
}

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
) {
  const store = createStore();
  store.set(coachNotebookKindAtom, initialKind);
  store.set(coachNotebookShowArchivedAtom, false);
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <Provider store={store}>
          <ControlledNotebookSection onNavigateToBoard={onNavigateToBoard} />
        </Provider>
      </MantineProvider>,
    );
  });
  return store;
}

beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.notebookListEntries.mockResolvedValue(makeEntriesResult([]));
  mocks.notebookListGameNotes.mockResolvedValue(makeGameNotesList());
  mocks.notebookMistakeTally.mockResolvedValue(
    makeTally({ totalNotesInWindow: 0, rows: [], categoryTotals: [0, 0] }),
  );
  mocks.notebookPrincipleCounts.mockResolvedValue([]);
  mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
  mocks.notebookListMistakeCategories.mockResolvedValue(SAMPLE_CATEGORIES);
  mocks.createTab.mockResolvedValue("tab-1");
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
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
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
    expect(
      host.querySelector(`[data-testid="game-note-coach-badge-${key("c")}"]`)?.textContent,
    ).toBe("Coach.Notebook.Badge.WrittenByCoach");
    expect(
      host.querySelector(`[data-testid="game-note-coach-changed-badge-${key("d")}"]`)?.textContent,
    ).toBe("Coach.Notebook.Badge.ChangedByCoach");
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
          counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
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
          counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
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
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
      }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote", onNavigate);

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
    expect(onNavigate).toHaveBeenCalledTimes(1);

    // Open takeaway position (at movesBefore = 1 -> path [0])
    await act(async () => {
      (
        host.querySelector('[data-testid="game-note-takeaway-open-tk-valid"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.createTab).toHaveBeenCalledTimes(2);
    expect(mocks.createTab.mock.calls[1][0].initialTree.position).toEqual([0]);
    expect(onNavigate).toHaveBeenCalledTimes(2);
  });

  test("edits a game note without a board and handles delete confirmation and failed delete", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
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
    expect(mocks.notebookDeleteGameNote).toHaveBeenCalledWith(note.analysisKey);
    expect(mocks.notificationsShow).toHaveBeenCalled();
    expect(host.querySelector(`[data-testid="game-note-card-${note.analysisKey}"]`)).not.toBeNull();
  });

  test("J1, J13, J14: uses game-note search placeholder, open-game failure message, and preserves exact move/badge case", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
      }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    await renderSection("gameNote");

    // J14: search placeholder reflects game-notes fields
    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    expect(searchInput.placeholder).toBe("Coach.Notebook.GameNote.SearchPlaceholder");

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
        counts: { principles: 0, lessons: 0, notes: 0, gameNotes: 1, coachNotes: 0 },
      }),
    );
    mocks.notebookMistakeTally.mockResolvedValue(makeTally());

    const store = await renderSection("gameNote");
    await act(async () => store.set(moveNotationTypeAtom, "symbols"));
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
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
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
    expect(mocks.notebookDeleteGameNote).toHaveBeenCalledWith(note.analysisKey);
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
          counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 2 },
        }),
      )
      .mockResolvedValueOnce(
        makeGameNotesList({
          notes: [note2],
          total: 2,
          counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 2 },
        }),
      )
      .mockResolvedValue(
        makeGameNotesList({
          notes: [note2],
          total: 1,
          counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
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
    expect(mocks.notebookDeleteGameNote).toHaveBeenCalledWith(note1.analysisKey);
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
        makeTally({ totalNotesInWindow: 0, rows: [], categoryTotals: [0, 0] }),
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
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
      }),
    );
    mocks.notebookMistakeTally.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await renderSection("gameNote");
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="mistake-tally-error"]')).toBeNull();
  });
});

describe("Mistake tally (G5, G7, Contract-check difference 4)", () => {
  test("renders proportional bar fills scaled to largest value, zero draws no fill, numbers as text, and toggles uncategorized column", async () => {
    const note = makeGameNote();
    mocks.notebookListGameNotes.mockResolvedValue(
      makeGameNotesList({
        notes: [note],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
      }),
    );
    // Max value in table is 4 (sum of cat-1).
    // cat-1 sum = 4 -> 100%, cat-2 sum = 2 -> 50%
    // row a: cat-1 = 3 -> 75%, cat-2 = 0 -> NO fill element
    // row b: cat-1 = 1 -> 25%, cat-2 = 2 -> 50%
    // uncategorizedTotal = 0 -> no uncategorized column
    mocks.notebookMistakeTally.mockResolvedValueOnce(makeTally());

    await renderSection("gameNote");

    expect(host.querySelector('[data-testid="tally-col-uncategorized"]')).toBeNull();

    const sumCat1 = host.querySelector('[data-testid="tally-sum-cat-1"]')!;
    expect(sumCat1.textContent).toBe("4");
    expect((sumCat1.querySelector("[data-bar-fill]") as HTMLElement).style.width).toBe("100%");

    const sumCat2 = host.querySelector('[data-testid="tally-sum-cat-2"]')!;
    expect(sumCat2.textContent).toBe("2");
    expect((sumCat2.querySelector("[data-bar-fill]") as HTMLElement).style.width).toBe("50%");

    const cellA1 = host.querySelector(`[data-testid="tally-cell-${"a".repeat(64)}-cat-1"]`)!;
    expect(cellA1.textContent).toBe("3");
    expect((cellA1.querySelector("[data-bar-fill]") as HTMLElement).style.width).toBe("75%");

    // Zero draws NO fill element, number still visible as text
    const cellA2 = host.querySelector(`[data-testid="tally-cell-${"a".repeat(64)}-cat-2"]`)!;
    expect(cellA2.textContent).toBe("0");
    expect(cellA2.querySelector("[data-bar-fill]")).toBeNull();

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

    expect(mocks.notebookMistakeTally).toHaveBeenLastCalledWith("all");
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
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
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
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1 },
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
      host.querySelector('[data-testid="game-note-card-takeaway-tk-1"]')!.textContent,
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
