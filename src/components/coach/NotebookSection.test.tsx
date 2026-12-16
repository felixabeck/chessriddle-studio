import { MantineProvider } from "@mantine/core";
import { createStore, Provider, useAtom } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NotebookEntry, NotebookListResult } from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import {
  NOTEBOOK_MAX_BODY_BYTES,
  NOTEBOOK_MAX_GROUP_CHARS,
  NOTEBOOK_MAX_SEARCH_CHARS,
  NOTEBOOK_MAX_SOURCE_CHARS,
  NOTEBOOK_MAX_TITLE_CHARS,
  NOTEBOOK_MAX_WHEN_TO_USE_CHARS,
} from "@/utils/coach/notebook";
import {
  coachNotebookKindAtom,
  coachNotebookRevisionAtom,
  coachNotebookShowArchivedAtom,
  coachNotebookSnapshotAtom,
} from "./coachPageState";
import { moveNotationTypeAtom } from "@/state/atoms";

const mocks = vi.hoisted(() => ({
  notificationsShow: vi.fn(),
  navigate: vi.fn(),
  coachAvailable: vi.fn(),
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
  notebookListCoachChanges: vi.fn(),
  notebookUndoCoachChange: vi.fn(),
  createTab: vi.fn(),
  openResult: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => () => ({}),
  useNavigate: () => mocks.navigate,
}));

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));

vi.mock("@/components/common/MiniBoard", () => ({
  MiniBoard: ({ fen, orientation }: { fen: string; orientation: string }) => (
    <div data-testid="mock-mini-board" data-fen={fen} data-orientation={orientation} />
  ),
}));

vi.mock("@/utils/tabs", () => ({
  createTab: mocks.createTab,
}));

vi.mock("./useOpenReviewedGame", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useOpenReviewedGame")>();
  return {
    ...actual,
    useOpenReviewedGame: () => {
      const hook = actual.useOpenReviewedGame();
      return { ...hook, openResult: mocks.openResult };
    },
  };
});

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

// A small page keeps the paging tests to a handful of cards: 201 real cards rendered twice took
// longer than the 5 s test timeout on the loaded CI runner (CI run 48509388942).
vi.mock("@/utils/coach/notebook", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/notebook")>()),
  NOTEBOOK_PAGE_SIZE: 2,
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    coachAvailable: mocks.coachAvailable,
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
    notebookListCoachChanges: mocks.notebookListCoachChanges,
    notebookUndoCoachChange: mocks.notebookUndoCoachChange,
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

let host: HTMLDivElement;
let root: Root;

function makeEntry(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
  return {
    id: "p-1",
    kind: "principle",
    writer: "user",
    title: "Check forcing moves",
    body: "Look for **checks**, *captures*, and `threats`.",
    group: null,
    source: "Club game",
    inFocus: false,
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

function makeListResult(overrides: Partial<NotebookListResult> = {}): NotebookListResult {
  return {
    entries: [],
    total: 0,
    counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
    focusCount: 0,
    groups: [],
    latestBackupDate: null,
    ...overrides,
  };
}

function createTestStore() {
  const store = createStore();
  // These tests read moves in English SAN; the notation setting has its own tests.
  store.set(moveNotationTypeAtom, "english");
  store.set(coachNotebookKindAtom, "principle");
  store.set(coachNotebookShowArchivedAtom, false);
  return store;
}

function ControlledNotebookSection({
  onNavigateToBoard,
  onlyKind,
}: {
  onNavigateToBoard?: () => void;
  onlyKind?: "coachNote" | "procedure";
}) {
  const [kind, setKind] = useAtom(coachNotebookKindAtom);
  return (
    <NotebookSection
      activeKind={kind}
      onKindChange={setKind}
      onNavigateToBoard={onNavigateToBoard}
      onlyKind={onlyKind}
    />
  );
}

async function renderNotebook(
  store = createTestStore(),
  props: { onNavigateToBoard?: () => void; onlyKind?: "coachNote" | "procedure" } = {},
) {
  await act(async () => {
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <ControlledNotebookSection {...props} />
        </MantineProvider>
      </Provider>,
    );
  });
  await act(async () => {});
  return store;
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
  setter.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.notebookListEntries.mockResolvedValue(makeListResult());
  mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
  mocks.notebookExportMarkdown.mockResolvedValue(undefined);
  mocks.notebookRestoreBackup.mockResolvedValue(undefined);
  mocks.notebookStartEmpty.mockResolvedValue(undefined);
  mocks.notebookPrincipleCounts.mockResolvedValue([]);
  mocks.notebookListGameNotes.mockResolvedValue({
    notes: [],
    total: 0,
    counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
    categories: [],
    latestBackupDate: null,
  });
  mocks.notebookMistakeTally.mockResolvedValue({
    window: "last10",
    totalNotesInWindow: 0,
    categories: [],
    categoryTotals: [],
    uncategorizedTotal: 0,
    rows: [],
  });
  mocks.openResult.mockResolvedValue({ status: "opened", tabId: "t" });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("NotebookSection states (N3, N7)", () => {
  test("renders unavailable, damaged, and tooNew store states with plain explanations", async () => {
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("unavailable"));
    await renderNotebook();
    expect(host.querySelector('[data-testid="notebook-store-unavailable"]')).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);

    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await renderNotebook();
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);

    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("tooNew"));
    await renderNotebook();
    expect(host.querySelector('[data-testid="notebook-store-too-new"]')).not.toBeNull();
  });

  test("renders empty notebook explaining all three kinds with no sample content", async () => {
    await renderNotebook();
    const empty = host.querySelector('[data-testid="notebook-empty"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain("Coach.Notebook.Empty.PrincipleTitle");
    expect(empty?.textContent).toContain("Coach.Notebook.Empty.LessonTitle");
    expect(empty?.textContent).toContain("Coach.Notebook.Empty.NoteTitle");
  });

  test("renders failed list with retry that reloads entries", async () => {
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await renderNotebook();
    expect(host.querySelector('[data-testid="notebook-list-error"]')).not.toBeNull();

    mocks.notebookListEntries.mockResolvedValueOnce(
      makeListResult({
        entries: [makeEntry()],
        total: 1,
        counts: { principles: 1, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );
    const retry = host.querySelector('[data-testid="notebook-retry-button"]') as HTMLButtonElement;
    await act(async () => retry.click());
    await act(async () => {});

    expect(host.querySelector('[data-testid="notebook-list-error"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).not.toBeNull();
  });

  test("renders empty search state and both clear-search controls restore entries", async () => {
    const seeded = makeListResult({
      entries: [makeEntry()],
      total: 1,
      counts: { principles: 1, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
    });
    const empty = makeListResult({
      entries: [],
      total: 0,
      counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
    });
    mocks.notebookListEntries.mockImplementation(async (query) =>
      query.search === "zugzwang" ? empty : seeded,
    );
    await renderNotebook();
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).not.toBeNull();

    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    await act(async () => setNativeValue(searchInput, "zugzwang"));
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-empty-search"]')).not.toBeNull();

    // Clear via the empty-state button
    const emptyClearBtn = host.querySelector(
      '[data-testid="notebook-empty-clear-search"]',
    ) as HTMLButtonElement;
    await act(async () => emptyClearBtn.click());
    await act(async () => {});
    expect(searchInput.value).toBe("");
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).not.toBeNull();

    // Repeat and clear via the input's inline clear IconAction
    await act(async () => setNativeValue(searchInput, "zugzwang"));
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-empty-search"]')).not.toBeNull();
    const inlineClearBtn = host.querySelector(
      '[data-testid="notebook-clear-search"]',
    ) as HTMLButtonElement;
    await act(async () => inlineClearBtn.click());
    await act(async () => {});
    expect(searchInput.value).toBe("");
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).not.toBeNull();
  });

  test("validates search length client-side without calling native or showing list retry alert", async () => {
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [makeEntry()],
        total: 1,
        counts: { principles: 1, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );
    await renderNotebook();
    expect(mocks.notebookListEntries).toHaveBeenCalledTimes(1);

    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    await act(async () => setNativeValue(searchInput, "q".repeat(NOTEBOOK_MAX_SEARCH_CHARS + 1)));
    await act(async () => {});

    expect(mocks.notebookListEntries).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Coach.Notebook.Validation.SearchTooLong");
    expect(host.querySelector('[data-testid="notebook-list-error"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).toBeNull();
  });

  test("switching tabs clears prior kind entries and never renders principles or Load more inside Notes on failure", async () => {
    mocks.notebookListEntries.mockResolvedValueOnce(
      makeListResult({
        entries: [makeEntry({ id: "p-1", kind: "principle", title: "Principle One" })],
        total: 5,
        counts: { principles: 5, lessons: 0, notes: 2, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );
    await renderNotebook();
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-load-more"]')).not.toBeNull();

    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const noteTab = host.querySelector('[data-testid="notebook-tab-note"]') as HTMLButtonElement;
    await act(async () => noteTab.click());
    await act(async () => {});

    expect(host.querySelector('[data-testid="notebook-list-error"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-load-more"]')).toBeNull();
  });

  test("ignores an older list answer when a newer request resolves first", async () => {
    let resolveFirst!: (value: NotebookListResult) => void;
    let resolveSecond!: (value: NotebookListResult) => void;
    mocks.notebookListEntries
      .mockImplementationOnce(() => new Promise<NotebookListResult>((r) => (resolveFirst = r)))
      .mockImplementationOnce(() => new Promise<NotebookListResult>((r) => (resolveSecond = r)));

    await renderNotebook();

    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    await act(async () => setNativeValue(searchInput, "second"));

    await act(async () => {
      resolveSecond(
        makeListResult({
          entries: [makeEntry({ id: "newer", title: "Newer result" })],
          total: 1,
          counts: {
            principles: 1,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 0,
            procedures: 0,
          },
        }),
      );
    });
    expect(host.textContent).toContain("Newer result");

    await act(async () => {
      resolveFirst(
        makeListResult({
          entries: [makeEntry({ id: "stale", title: "Stale result" })],
          total: 1,
          counts: {
            principles: 1,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 0,
            procedures: 0,
          },
        }),
      );
    });
    expect(host.textContent).toContain("Newer result");
    expect(host.textContent).not.toContain("Stale result");
  });

  test("shows focus hint only above three in focus, below the cards, and keeps focused principles in their groups", async () => {
    // At exactly 3 focused principles, the quiet hint must be absent.
    const threeFocused = [
      makeEntry({ id: "f1", title: "F1", inFocus: true }),
      makeEntry({ id: "f2", title: "F2", inFocus: true }),
      makeEntry({ id: "f3", title: "F3", inFocus: true }),
    ];
    mocks.notebookListEntries.mockResolvedValueOnce(
      makeListResult({
        entries: threeFocused,
        total: threeFocused.length,
        counts: {
          principles: threeFocused.length,
          lessons: 0,
          notes: 0,
          coachNotes: 0,
          gameNotes: 0,
          procedures: 0,
        },
        focusCount: 3,
      }),
    );
    await renderNotebook();
    // No separate section or heading for principles in focus: each card marks its own focus.
    expect(host.querySelector('[data-testid="notebook-focus-section"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-focus-hint"]')).toBeNull();

    await act(async () => root.unmount());
    root = createRoot(host);

    const entries = [
      makeEntry({ id: "f1", title: "F1", inFocus: true, group: "Endgame" }),
      makeEntry({ id: "f2", title: "F2", inFocus: true }),
      makeEntry({ id: "f3", title: "F3", inFocus: true }),
      makeEntry({ id: "f4", title: "F4", inFocus: true }),
      makeEntry({ id: "u1", title: "Ungrouped", inFocus: false, group: null }),
      makeEntry({ id: "g1", title: "Grouped", inFocus: false, group: "Opening" }),
    ];
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries,
        total: entries.length,
        counts: {
          principles: entries.length,
          lessons: 0,
          notes: 0,
          coachNotes: 0,
          gameNotes: 0,
          procedures: 0,
        },
        focusCount: 4,
        groups: ["Endgame", "Opening"],
      }),
    );

    await renderNotebook();

    expect(host.querySelector('[data-testid="notebook-focus-section"]')).toBeNull();
    const hint = host.querySelector('[data-testid="notebook-focus-hint"]');
    expect(hint).not.toBeNull();
    // The hint sits after every card, so its appearing on a toggle cannot push a card down.
    for (const card of host.querySelectorAll('[data-testid^="notebook-entry-card-"]')) {
      expect(card.compareDocumentPosition(hint!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // A principle in focus stays in its own group.
    expect(
      host
        .querySelector('[data-testid="notebook-group-Endgame"]')
        ?.querySelector('[data-testid="notebook-entry-card-f1"]'),
    ).not.toBeNull();

    const ungroupedEl = host.querySelector('[data-testid="notebook-group-ungrouped"]');
    const openingEl = host.querySelector('[data-testid="notebook-group-Opening"]');
    expect(ungroupedEl).not.toBeNull();
    expect(openingEl).not.toBeNull();
    expect(
      ungroupedEl!.compareDocumentPosition(openingEl!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("every listed principle shows its kept count and an In focus badge that keeps its space", async () => {
    const entries = [
      makeEntry({ id: "f1", title: "Focused", inFocus: true }),
      makeEntry({ id: "o1", title: "Out of focus", inFocus: false }),
    ];
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries,
        total: entries.length,
        counts: {
          principles: entries.length,
          lessons: 0,
          notes: 0,
          coachNotes: 0,
          gameNotes: 0,
          procedures: 0,
        },
        focusCount: 1,
      }),
    );
    mocks.notebookPrincipleCounts.mockResolvedValue([
      { principleId: "f1", kept: 2, rated: 3 },
      { principleId: "o1", kept: 1, rated: 4 },
    ]);
    await renderNotebook();
    await act(async () => {});

    // Counts are read for every principle, so toggling focus neither adds nor removes the line.
    expect(mocks.notebookPrincipleCounts).toHaveBeenCalledWith(["f1", "o1"]);
    expect(host.querySelector('[data-testid="notebook-principle-count-f1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-principle-count-o1"]')).not.toBeNull();

    const focusedBadge = host.querySelector('[data-testid="notebook-focus-badge-f1"]');
    const hiddenBadge = host.querySelector('[data-testid="notebook-focus-badge-o1"]');
    expect(focusedBadge?.hasAttribute("data-in-focus")).toBe(true);
    expect(focusedBadge?.getAttribute("aria-hidden")).toBeNull();
    // Out of focus the badge is still laid out (hidden by CSS) and silent to screen readers.
    expect(hiddenBadge).not.toBeNull();
    expect(hiddenBadge?.hasAttribute("data-in-focus")).toBe(false);
    expect(hiddenBadge?.getAttribute("aria-hidden")).toBe("true");
  });

  test("dialog validates bounds beside fields and stays open with typed text on store error", async () => {
    await renderNotebook();

    const newBtn = host.querySelector('[data-testid="notebook-new-button"]') as HTMLButtonElement;
    await act(async () => newBtn.click());

    const saveBtn = document.querySelector(
      '[data-testid="notebook-dialog-save"]',
    ) as HTMLButtonElement;
    // Empty title refusal
    await act(async () => saveBtn.click());
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.TitleRequired");
    expect(mocks.notebookCreateEntry).not.toHaveBeenCalled();

    // Overlong title, body, group, source
    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    const bodyInput = document.querySelector(
      '[data-testid="notebook-dialog-body"]',
    ) as HTMLTextAreaElement;
    const groupInput = document.querySelector(
      '[data-testid="notebook-dialog-group"]',
    ) as HTMLInputElement;
    const sourceInput = document.querySelector(
      '[data-testid="notebook-dialog-source"]',
    ) as HTMLInputElement;

    await act(async () => {
      setNativeValue(titleInput, "t".repeat(NOTEBOOK_MAX_TITLE_CHARS + 1));
      setNativeValue(bodyInput, "b".repeat(NOTEBOOK_MAX_BODY_BYTES + 1));
      setNativeValue(groupInput, "g".repeat(NOTEBOOK_MAX_GROUP_CHARS + 1));
      setNativeValue(sourceInput, "s".repeat(NOTEBOOK_MAX_SOURCE_CHARS + 1));
    });
    await act(async () => saveBtn.click());
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.TitleTooLong");
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.BodyTooLarge");
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.GroupTooLong");
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.SourceTooLong");
    expect(mocks.notebookCreateEntry).not.toHaveBeenCalled();

    // Valid values, but native returns focusLimit -> dialog stays open with text intact
    mocks.notebookCreateEntry.mockRejectedValueOnce(new NotebookCommandError("focusLimit"));
    await act(async () => {
      setNativeValue(titleInput, "Keep rooks active");
      setNativeValue(bodyInput, "Place rooks on open files.");
      setNativeValue(groupInput, "Endgame");
      setNativeValue(sourceInput, "Study");
    });
    await act(async () => saveBtn.click());
    await act(async () => {});

    expect(document.querySelector('[data-testid="notebook-dialog-error"]')?.textContent).toContain(
      "Coach.Notebook.Error.FocusLimit",
    );
    expect(titleInput.value).toBe("Keep rooks active");
    expect(bodyInput.value).toBe("Place rooks on open files.");
  });

  test("failed focus, archive, restore, and delete show a notice and leave the card unchanged", async () => {
    const activeEntry = makeEntry({ id: "p-1", title: "Active principle", archived: false });
    const archivedEntry = makeEntry({ id: "p-2", title: "Archived principle", archived: true });
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [activeEntry, archivedEntry],
        total: 2,
        counts: { principles: 2, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );

    await renderNotebook();

    // Failed focus
    mocks.notebookSetPrincipleFocus.mockRejectedValueOnce(new NotebookCommandError("focusLimit"));
    const focusBtn = host.querySelector('[data-testid="notebook-focus-p-1"]') as HTMLButtonElement;
    await act(async () => focusBtn.click());
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Coach.Notebook.Error.FocusLimit" }),
    );
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).not.toBeNull();

    // Failed archive leaves p-1 unarchived
    mocks.notebookSetEntryArchived.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const archiveBtn = host.querySelector(
      '[data-testid="notebook-archive-p-1"]',
    ) as HTMLButtonElement;
    await act(async () => archiveBtn.click());
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Coach.Notebook.Error.Storage" }),
    );
    expect(
      host.querySelector('[data-testid="notebook-entry-card-p-1"]')?.textContent,
    ).not.toContain("Coach.Notebook.Badge.Archived");
    expect(archiveBtn.getAttribute("aria-label")).toBe("Coach.Notebook.Action.Archive");

    // Failed restore leaves p-2 archived
    mocks.notebookSetEntryArchived.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const restoreBtn = host.querySelector(
      '[data-testid="notebook-archive-p-2"]',
    ) as HTMLButtonElement;
    await act(async () => restoreBtn.click());
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Coach.Notebook.Error.Storage" }),
    );
    expect(host.querySelector('[data-testid="notebook-entry-card-p-2"]')?.textContent).toContain(
      "Coach.Notebook.Badge.Archived",
    );
    expect(restoreBtn.getAttribute("aria-label")).toBe("Coach.Notebook.Action.Restore");

    // Delete modal asks once; failed delete shows notice and keeps card
    mocks.notebookDeleteEntry.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const deleteBtn = host.querySelector(
      '[data-testid="notebook-delete-p-1"]',
    ) as HTMLButtonElement;
    await act(async () => deleteBtn.click());
    expect(document.querySelector('[data-testid="notebook-delete-modal"]')).not.toBeNull();
    const confirmBtn = document.querySelector(
      '[data-testid="notebook-delete-confirm"]',
    ) as HTMLButtonElement;
    await act(async () => confirmBtn.click());
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Coach.Notebook.Error.Storage" }),
    );
    expect(host.querySelector('[data-testid="notebook-entry-card-p-1"]')).not.toBeNull();
  });

  test("primary workflows: create principle, create note (focus switch hidden), edit, focus, archive, restore, delete, tabs, show archived, and load more", async () => {
    const initialPrinciple = makeEntry({
      id: "p-1",
      kind: "principle",
      title: "Initial principle",
      body: "Original body",
      group: "Opening",
      source: "Coach",
      inFocus: false,
      archived: false,
    });
    const archivedPrinciple = makeEntry({
      id: "p-2",
      kind: "principle",
      title: "Archived principle",
      archived: true,
    });
    const secondPagePrinciple = makeEntry({
      id: "p-3",
      kind: "principle",
      title: "Page two principle",
    });
    const initialNote = makeEntry({
      id: "n-1",
      kind: "note",
      title: "Tournament note",
      body: "Sleep well before round one.",
      inFocus: false,
    });

    mocks.notebookListEntries.mockImplementation(async (query) => {
      if (query.kind === "note") {
        return makeListResult({
          entries: [initialNote],
          total: 1,
          counts: {
            principles: 2,
            lessons: 0,
            notes: 1,
            coachNotes: 0,
            gameNotes: 0,
            procedures: 0,
          },
        });
      }
      if (query.offset > 0) {
        return makeListResult({
          entries: [secondPagePrinciple],
          total: 2,
          counts: {
            principles: 2,
            lessons: 0,
            notes: 1,
            coachNotes: 0,
            gameNotes: 0,
            procedures: 0,
          },
        });
      }
      if (query.includeArchived) {
        return makeListResult({
          entries: [initialPrinciple, archivedPrinciple],
          total: 2,
          counts: {
            principles: 2,
            lessons: 0,
            notes: 1,
            coachNotes: 0,
            gameNotes: 0,
            procedures: 0,
          },
        });
      }
      return makeListResult({
        entries: [initialPrinciple],
        total: 2,
        counts: { principles: 2, lessons: 0, notes: 1, coachNotes: 0, gameNotes: 0, procedures: 0 },
        groups: ["Opening"],
      });
    });

    await renderNotebook();

    // Verify tab counts render
    expect(host.querySelector('[data-testid="notebook-tab-principle"]')?.textContent).toContain(
      "2",
    );
    expect(host.querySelector('[data-testid="notebook-tab-note"]')?.textContent).toContain("1");

    // 1. Create a principle with inFocus: true
    mocks.notebookCreateEntry.mockResolvedValueOnce(
      makeEntry({ id: "p-new", kind: "principle", title: "Castle early", inFocus: true }),
    );
    await act(async () => {
      (host.querySelector('[data-testid="notebook-new-button"]') as HTMLButtonElement).click();
    });
    expect(document.querySelector('[data-testid="notebook-dialog-focus"]')).not.toBeNull();
    await act(async () => {
      setNativeValue(
        document.querySelector('[data-testid="notebook-dialog-title"]') as HTMLInputElement,
        "Castle early",
      );
      setNativeValue(
        document.querySelector('[data-testid="notebook-dialog-body"]') as HTMLTextAreaElement,
        "Keep the king safe.",
      );
      setNativeValue(
        document.querySelector('[data-testid="notebook-dialog-group"]') as HTMLInputElement,
        "Opening",
      );
      setNativeValue(
        document.querySelector('[data-testid="notebook-dialog-source"]') as HTMLInputElement,
        "Game 1",
      );
      (document.querySelector('[data-testid="notebook-dialog-focus"]') as HTMLInputElement).click();
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith({
      kind: "principle",
      title: "Castle early",
      body: "Keep the king safe.",
      group: "Opening",
      source: "Game 1",
      inFocus: true,
      positionFen: null,
      orientation: null,
      lineSan: [],
      pictureId: null,
      whenToUse: null,
      sourceId: null,
      contentId: null,
      rowNumberHint: null,
      originLabel: null,
      originWhite: null,
    });
    expect(document.querySelector('[data-testid="notebook-entry-dialog"]')).toBeNull();

    // 2. Edit an existing entry
    mocks.notebookUpdateEntry.mockResolvedValueOnce(
      makeEntry({ id: "p-1", title: "Updated principle", body: "Revised body" }),
    );
    await act(async () => {
      (host.querySelector('[data-testid="notebook-edit-p-1"]') as HTMLButtonElement).click();
    });
    const editTitle = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    expect(editTitle.value).toBe("Initial principle");
    await act(async () => {
      setNativeValue(editTitle, "Updated principle");
      setNativeValue(
        document.querySelector('[data-testid="notebook-dialog-body"]') as HTMLTextAreaElement,
        "Revised body",
      );
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookUpdateEntry).toHaveBeenCalledWith(
      {
        id: "p-1",
        title: "Updated principle",
        body: "Revised body",
        group: "Opening",
        source: "Coach",
        inFocus: false,
        positionFen: null,
        orientation: null,
        lineSan: [],
        pictureId: null,
        whenToUse: null,
        sourceId: null,
        contentId: null,
        rowNumberHint: null,
        originLabel: null,
        originWhite: null,
      },
      { kind: "loaded", updatedAt: 1700000000000 },
    );

    // 3. Successful focus (in place, no reload that would reorder the list), archive, restore, and delete
    const callsBeforeFocus = mocks.notebookListEntries.mock.calls.length;
    const cardBeforeFocus = host.querySelector('[data-testid="notebook-entry-card-p-1"]');
    const indexOfCard = (card: Element | null) =>
      Array.from(host.querySelectorAll('[data-testid^="notebook-entry-card-"]')).indexOf(card!);
    const indexBeforeFocus = indexOfCard(cardBeforeFocus);
    // The store answers with the same entry, focus flipped and a newer update time.
    mocks.notebookSetPrincipleFocus.mockResolvedValueOnce({
      ...initialPrinciple,
      inFocus: true,
      updatedAt: initialPrinciple.updatedAt + 1,
    });
    await act(async () => {
      (host.querySelector('[data-testid="notebook-focus-p-1"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookSetPrincipleFocus).toHaveBeenCalledWith("p-1", true);
    expect(mocks.notebookListEntries.mock.calls.length).toBe(callsBeforeFocus);
    const cardAfterFocus = host.querySelector('[data-testid="notebook-entry-card-p-1"]');
    expect(cardAfterFocus).toBe(cardBeforeFocus);
    expect(indexOfCard(cardAfterFocus)).toBe(indexBeforeFocus);
    expect(
      host.querySelector('[data-testid="notebook-focus-badge-p-1"]')?.hasAttribute("data-in-focus"),
    ).toBe(true);

    mocks.notebookSetEntryArchived.mockResolvedValueOnce(makeEntry({ id: "p-1", archived: true }));
    await act(async () => {
      (host.querySelector('[data-testid="notebook-archive-p-1"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookSetEntryArchived).toHaveBeenCalledWith("p-1", true);

    // Toggle Show archived -> restores p-2
    await act(async () => {
      (host.querySelector('[data-testid="notebook-show-archived"]') as HTMLInputElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookListEntries).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeArchived: true }),
    );
    mocks.notebookSetEntryArchived.mockResolvedValueOnce(makeEntry({ id: "p-2", archived: false }));
    await act(async () => {
      (host.querySelector('[data-testid="notebook-archive-p-2"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookSetEntryArchived).toHaveBeenCalledWith("p-2", false);

    // Toggle Show archived back off and test Load more pagination
    await act(async () => {
      (host.querySelector('[data-testid="notebook-show-archived"]') as HTMLInputElement).click();
    });
    await act(async () => {});
    await act(async () => {
      (host.querySelector('[data-testid="notebook-load-more"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-entry-card-p-3"]')).not.toBeNull();

    // Successful delete via confirmation modal
    mocks.notebookDeleteEntry.mockResolvedValueOnce(undefined);
    await act(async () => {
      (host.querySelector('[data-testid="notebook-delete-p-1"]') as HTMLButtonElement).click();
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="notebook-delete-confirm"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {});
    expect(mocks.notebookDeleteEntry).toHaveBeenCalledWith("p-1");

    // 4. Switch to Notes tab and create a note (focus switch hidden for notes)
    await act(async () => {
      (host.querySelector('[data-testid="notebook-tab-note"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookListEntries).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "note" }),
    );
    expect(host.querySelector('[data-testid="notebook-entry-card-n-1"]')).not.toBeNull();

    mocks.notebookCreateEntry.mockResolvedValueOnce(
      makeEntry({ id: "n-new", kind: "note", title: "Endgame study" }),
    );
    await act(async () => {
      (host.querySelector('[data-testid="notebook-new-button"]') as HTMLButtonElement).click();
    });
    expect(document.querySelector('[data-testid="notebook-dialog-focus"]')).toBeNull();
    await act(async () => {
      setNativeValue(
        document.querySelector('[data-testid="notebook-dialog-title"]') as HTMLInputElement,
        "Endgame study",
      );
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith({
      kind: "note",
      title: "Endgame study",
      body: "",
      group: null,
      source: null,
      inFocus: false,
      positionFen: null,
      orientation: null,
      lineSan: [],
      pictureId: null,
      whenToUse: null,
      sourceId: null,
      contentId: null,
      rowNumberHint: null,
      originLabel: null,
      originWhite: null,
    });
  });

  test("lessons tab shows MiniBoard, move-numbered line, opens analysis tab, and handles invalid stored position/line", async () => {
    const blackAt15 = "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15";
    const validLesson = makeEntry({
      id: "l-valid",
      kind: "lesson",
      title: "Black counterplay",
      body: "Use the **c-file**.",
      positionFen: blackAt15,
      orientation: "black",
      lineSan: ["Bd7", "a3"],
    });
    const badPositionLesson = makeEntry({
      id: "l-bad-pos",
      kind: "lesson",
      title: "Corrupt stored FEN",
      body: "No kings in FEN.",
      positionFen: "8/8/8/8/8/8/8/8 w - - 0 1",
      orientation: "white",
      lineSan: ["e4"],
    });
    const badLineLesson = makeEntry({
      id: "l-bad-line",
      kind: "lesson",
      title: "Unreplayable stored line",
      body: "Stored line no longer replays.",
      positionFen: blackAt15,
      orientation: "white",
      lineSan: ["Qxh8", "Kxh8"],
    });

    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [validLesson, badPositionLesson, badLineLesson],
        total: 3,
        counts: { principles: 0, lessons: 3, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );
    mocks.createTab.mockResolvedValue("tab-new-1");
    const onNavigateToBoard = vi.fn();

    const store = createTestStore();
    store.set(coachNotebookKindAtom, "lesson");
    await renderNotebook(store, { onNavigateToBoard });

    // Valid lesson renders MiniBoard with orientation and move-numbered line
    const validCard = host.querySelector('[data-testid="notebook-entry-card-l-valid"]')!;
    const validBoard = validCard.querySelector('[data-testid="mock-mini-board"]')!;
    expect(validBoard.getAttribute("data-fen")).toBe(blackAt15);
    expect(validBoard.getAttribute("data-orientation")).toBe("black");
    expect(host.querySelector('[data-testid="notebook-lesson-line-l-valid"]')?.textContent).toBe(
      "15... Bd7 16. a3",
    );

    // Invalid stored position renders NO board and NO open button, line as plain text
    const badPosCard = host.querySelector('[data-testid="notebook-entry-card-l-bad-pos"]')!;
    expect(badPosCard.querySelector('[data-testid="mock-mini-board"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-open-lesson-l-bad-pos"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-lesson-line-l-bad-pos"]')?.textContent).toBe(
      "e4",
    );

    // Unreplayable line renders as plain text, board still opens without the line
    expect(host.querySelector('[data-testid="notebook-lesson-line-l-bad-line"]')?.textContent).toBe(
      "Qxh8 Kxh8",
    );

    // Lesson lines follow the notation setting, the unreplayable plain line too.
    await act(async () => store.set(moveNotationTypeAtom, "symbols"));
    expect(host.querySelector('[data-testid="notebook-lesson-line-l-valid"]')?.textContent).toBe(
      "15... ♗d7 16. a3",
    );
    expect(host.querySelector('[data-testid="notebook-lesson-line-l-bad-line"]')?.textContent).toBe(
      "♕xh8 ♔xh8",
    );
    await act(async () => store.set(moveNotationTypeAtom, "english"));

    // Clicking valid lesson board creates analysis tab with orientation + main line
    await act(async () => {
      (
        host.querySelector('[data-testid="notebook-open-lesson-l-valid"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {});
    expect(mocks.createTab).toHaveBeenCalledTimes(1);
    const validCall = mocks.createTab.mock.calls[0][0];
    expect(validCall.tab).toEqual({ name: "Black counterplay", type: "analysis" });
    expect(validCall.initialTree.headers.orientation).toBe("black");
    expect(validCall.initialTree.root.fen).toBe(blackAt15);
    expect(validCall.initialTree.root.children[0].san).toBe("Bd7");
    expect(validCall.initialTree.root.children[0].children[0].san).toBe("a3");
    expect(onNavigateToBoard).toHaveBeenCalledTimes(1);

    // Clicking lesson with broken line opens position WITHOUT the line
    await act(async () => {
      (
        host.querySelector('[data-testid="notebook-open-lesson-l-bad-line"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {});
    const badLineCall = mocks.createTab.mock.calls[1][0];
    expect(badLineCall.initialTree.root.fen).toBe(blackAt15);
    expect(badLineCall.initialTree.root.children).toEqual([]);
  });

  test("lesson dialog validates position and line, supports flip and clear line, and saves normalised lesson", async () => {
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );
    const store = createTestStore();
    store.set(coachNotebookKindAtom, "lesson");
    await renderNotebook(store);

    await act(async () => {
      (host.querySelector('[data-testid="notebook-new-button"]') as HTMLButtonElement).click();
    });

    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    const posInput = document.querySelector(
      '[data-testid="notebook-dialog-position"]',
    ) as HTMLInputElement;
    const lineInput = document.querySelector(
      '[data-testid="notebook-dialog-line"]',
    ) as HTMLInputElement;
    const saveBtn = document.querySelector(
      '[data-testid="notebook-dialog-save"]',
    ) as HTMLButtonElement;

    await act(async () => {
      setNativeValue(titleInput, "Fork tactic");
      setNativeValue(lineInput, "e4 e5");
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.LineRequiresPosition");

    // Enter invalid position -> rejected
    await act(async () => {
      setNativeValue(posInput, "8/8/8/8/8/8/8/8 w - - 0 1");
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.PositionInvalid");

    // Enter valid position -> board preview appears, flip toggles orientation
    const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    await act(async () => {
      setNativeValue(posInput, startFen);
    });
    const previewBoard = document.querySelector(
      '[data-testid="notebook-dialog-board-preview"] [data-testid="mock-mini-board"]',
    )!;
    expect(previewBoard.getAttribute("data-orientation")).toBe("white");

    await act(async () => {
      (
        document.querySelector('[data-testid="notebook-dialog-flip-board"]') as HTMLButtonElement
      ).click();
    });
    expect(
      document
        .querySelector(
          '[data-testid="notebook-dialog-board-preview"] [data-testid="mock-mini-board"]',
        )
        ?.getAttribute("data-orientation"),
    ).toBe("black");

    // Clear line button works
    await act(async () => {
      (
        document.querySelector('[data-testid="notebook-dialog-clear-line"]') as HTMLButtonElement
      ).click();
    });
    expect(lineInput.value).toBe("");

    // Illegal move rejected
    await act(async () => {
      setNativeValue(lineInput, "e4 e5 Bg5");
    });
    await act(async () => {
      saveBtn.click();
    });
    expect(document.body.textContent).toContain("Coach.Notebook.Validation.LineIllegalMove");

    // Valid line saves cleanly with flipped orientation
    mocks.notebookCreateEntry.mockResolvedValueOnce(
      makeEntry({
        id: "l-created",
        kind: "lesson",
        title: "Fork tactic",
        positionFen: startFen,
        orientation: "black",
        lineSan: ["e4", "e5"],
      }),
    );
    await act(async () => {
      setNativeValue(lineInput, "1. e4 e5");
    });
    await act(async () => {
      saveBtn.click();
    });
    await act(async () => {});
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith({
      kind: "lesson",
      title: "Fork tactic",
      body: "",
      group: null,
      source: null,
      inFocus: false,
      positionFen: startFen,
      orientation: "black",
      lineSan: ["e4", "e5"],
      pictureId: null,
      whenToUse: null,
      sourceId: null,
      contentId: null,
      rowNumberHint: null,
      originLabel: null,
      originWhite: null,
    });
  });

  test("Train lessons opens a puzzle tab on the lessons source and shows only on the lessons tab", async () => {
    mocks.notebookListEntries.mockResolvedValue(makeListResult({ entries: [], total: 0 }));
    mocks.createTab.mockResolvedValue("tab-train-1");
    const onNavigateToBoard = vi.fn();
    const store = createTestStore();
    store.set(coachNotebookKindAtom, "principle");
    await renderNotebook(store, { onNavigateToBoard });
    expect(host.querySelector('[data-testid="notebook-train-lessons-button"]')).toBeNull();
    await act(async () => store.set(coachNotebookKindAtom, "lesson"));
    await act(async () => {});
    const button = host.querySelector<HTMLButtonElement>(
      '[data-testid="notebook-train-lessons-button"]',
    )!;
    await act(async () => button.click());
    await act(async () => {});
    expect(mocks.createTab).toHaveBeenCalledWith(
      expect.objectContaining({
        tab: { name: "LessonTraining.TabName", type: "puzzles", puzzleSource: "lessons" },
      }),
    );
    expect(onNavigateToBoard).toHaveBeenCalledTimes(1);
  });

  test("Train lessons stays put when the tab is declined and reports a failed tab", async () => {
    mocks.notebookListEntries.mockResolvedValue(makeListResult({ entries: [], total: 0 }));
    const onNavigateToBoard = vi.fn();
    const store = createTestStore();
    store.set(coachNotebookKindAtom, "lesson");
    await renderNotebook(store, { onNavigateToBoard });
    const button = () =>
      host.querySelector<HTMLButtonElement>('[data-testid="notebook-train-lessons-button"]')!;
    mocks.createTab.mockResolvedValueOnce(null);
    await act(async () => button().click());
    await act(async () => {});
    expect(onNavigateToBoard).not.toHaveBeenCalled();
    mocks.createTab.mockRejectedValueOnce(new Error("tab refused"));
    await act(async () => button().click());
    await act(async () => {});
    expect(onNavigateToBoard).not.toHaveBeenCalled();
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({ title: "LessonTraining.OpenFailed" }),
    );
    expect(button().disabled).toBe(false);
  });

  test("handleOpenLesson handles declined tab creation (null) and rejected createTab cleanly", async () => {
    const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const lesson = makeEntry({
      id: "l-open-edge",
      kind: "lesson",
      title: "Opening drill",
      positionFen: startFen,
      orientation: "white",
      lineSan: ["e4", "e5"],
    });
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [lesson],
        total: 1,
        counts: { principles: 0, lessons: 1, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );

    const onNavigateToBoard = vi.fn();
    const store = createTestStore();
    store.set(coachNotebookKindAtom, "lesson");
    await renderNotebook(store, { onNavigateToBoard });

    // 1. createTab resolves null (e.g. declined by storage check) -> no navigation, no extra notice, button enabled again
    mocks.createTab.mockResolvedValueOnce(null);
    const openBtn = host.querySelector(
      '[data-testid="notebook-open-lesson-l-open-edge"]',
    ) as HTMLButtonElement;
    await act(async () => {
      openBtn.click();
    });
    await act(async () => {});
    expect(onNavigateToBoard).not.toHaveBeenCalled();
    expect(mocks.notificationsShow).not.toHaveBeenCalled();
    expect(openBtn.disabled).toBe(false);

    // 2. createTab rejects -> error notice shown, pending cleared, no navigation
    mocks.createTab.mockRejectedValueOnce(new Error("storage full"));
    await act(async () => {
      openBtn.click();
    });
    await act(async () => {});
    expect(onNavigateToBoard).not.toHaveBeenCalled();
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({
        color: "danger",
        title: "Coach.Notebook.OpenLessonFailed",
      }),
    );
    expect(openBtn.disabled).toBe(false);
  });

  test("saving an edited lesson keeps its stored picture", async () => {
    const pictureId = "a".repeat(64);
    const lesson = makeEntry({
      id: "l-picture",
      kind: "lesson",
      title: "From a book",
      pictureId,
    });
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [lesson],
        total: 1,
        counts: { principles: 0, lessons: 1, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );
    const store = createTestStore();
    store.set(coachNotebookKindAtom, "lesson");
    await renderNotebook(store);

    await act(async () => {
      (host.querySelector('[data-testid="notebook-edit-l-picture"]') as HTMLButtonElement).click();
    });
    mocks.notebookUpdateEntry.mockResolvedValueOnce(lesson);
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await act(async () => {});

    expect(mocks.notebookUpdateEntry).toHaveBeenCalledWith(
      expect.objectContaining({ id: "l-picture", pictureId }),
      { kind: "loaded", updatedAt: 1700000000000 },
    );
  });

  test("editing a lesson hydrates position, orientation and move-numbered line and sends them to notebookUpdateEntry", async () => {
    const blackAt15 = "r1bq1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQ1RK1 b - - 4 15";
    const lesson = makeEntry({
      id: "l-edit",
      kind: "lesson",
      title: "C-file counterplay",
      body: "Original body",
      group: "Middlegame",
      source: "Felix – Elena, Club Rapid 2026",
      positionFen: blackAt15,
      orientation: "black",
      lineSan: ["Bd7", "a3"],
    });
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [lesson],
        total: 1,
        counts: { principles: 0, lessons: 1, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );

    const store = createTestStore();
    store.set(coachNotebookKindAtom, "lesson");
    await renderNotebook(store);

    await act(async () => {
      (host.querySelector('[data-testid="notebook-edit-l-edit"]') as HTMLButtonElement).click();
    });

    const posInput = document.querySelector(
      '[data-testid="notebook-dialog-position"]',
    ) as HTMLInputElement;
    const lineInput = document.querySelector(
      '[data-testid="notebook-dialog-line"]',
    ) as HTMLInputElement;
    const previewBoard = document.querySelector(
      '[data-testid="notebook-dialog-board-preview"] [data-testid="mock-mini-board"]',
    )!;
    expect(posInput.value).toBe(blackAt15);
    expect(lineInput.value).toBe("15... Bd7 16. a3");
    expect(previewBoard.getAttribute("data-orientation")).toBe("black");

    // Flip orientation to white and extend the line
    await act(async () => {
      (
        document.querySelector('[data-testid="notebook-dialog-flip-board"]') as HTMLButtonElement
      ).click();
      setNativeValue(lineInput, "15... Bd7 16. a3 Rc8");
    });

    mocks.notebookUpdateEntry.mockResolvedValueOnce({
      ...lesson,
      orientation: "white",
      lineSan: ["Bd7", "a3", "Rc8"],
    });
    await act(async () => {
      (document.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await act(async () => {});

    expect(mocks.notebookUpdateEntry).toHaveBeenCalledWith(
      {
        id: "l-edit",
        title: "C-file counterplay",
        body: "Original body",
        group: "Middlegame",
        source: "Felix – Elena, Club Rapid 2026",
        inFocus: false,
        positionFen: blackAt15,
        orientation: "white",
        lineSan: ["Bd7", "a3", "Rc8"],
        pictureId: null,
        whenToUse: null,
        sourceId: null,
        contentId: null,
        rowNumberHint: null,
        originLabel: null,
        originWhite: null,
      },
      { kind: "loaded", updatedAt: 1700000000000 },
    );
  });
});

describe("NotebookSection export, backup date, and recovery (N5, N7)", () => {
  test("menu shows the newest backup date when available and NoBackupYet when none exists", async () => {
    mocks.notebookListEntries.mockResolvedValueOnce(
      makeListResult({ latestBackupDate: "2026-11-28" }),
    );
    await renderNotebook();

    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});

    const backupLabel = document.querySelector('[data-testid="notebook-menu-backup-date"]');
    expect(backupLabel?.textContent).toContain("Coach.Notebook.Menu.LatestBackup");
    expect(backupLabel?.textContent).toContain("2026");

    await act(async () => root.unmount());
    root = createRoot(host);

    mocks.notebookListEntries.mockResolvedValueOnce(makeListResult({ latestBackupDate: null }));
    await renderNotebook();
    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});

    const noBackupLabel = document.querySelector('[data-testid="notebook-menu-backup-date"]');
    expect(noBackupLabel?.textContent).toBe("Coach.Notebook.Menu.NoBackupYet");
  });

  test("export is silent on cancelled, shows writeFailed notice on write failure, and store notice on read failure", async () => {
    await renderNotebook();

    // 1. Cancelled -> silent
    mocks.notebookExportMarkdown.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    await act(async () => {
      (document.querySelector('[data-testid="notebook-menu-export"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notificationsShow).not.toHaveBeenCalled();

    // 2. Write failure -> writeFailed notice
    mocks.notebookExportMarkdown.mockRejectedValueOnce(new NotebookCommandError("writeFailed"));
    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    await act(async () => {
      (document.querySelector('[data-testid="notebook-menu-export"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        color: "danger",
        message: "Coach.Notebook.Error.WriteFailed",
      }),
    );

    // 3. Read failure -> store's own notice (distinct from writeFailed)
    mocks.notebookExportMarkdown.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    await act(async () => {
      (document.querySelector('[data-testid="notebook-menu-export"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        color: "danger",
        message: "Coach.Notebook.Error.Storage",
      }),
    );
  });

  test("damaged state offers restore when a valid backup exists and reloads after restoring", async () => {
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    mocks.notebookDamagedStatus.mockResolvedValueOnce({ restorableBackupDate: "2026-11-27" });
    await renderNotebook();

    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
    const restoreBtn = host.querySelector(
      '[data-testid="notebook-recover-restore"]',
    ) as HTMLButtonElement;
    const emptyBtn = host.querySelector(
      '[data-testid="notebook-recover-empty"]',
    ) as HTMLButtonElement;
    expect(restoreBtn).not.toBeNull();
    expect(restoreBtn.textContent).toContain("Coach.Notebook.Recovery.RestoreBackup");
    expect(emptyBtn).not.toBeNull();

    // Next list after recovery succeeds with restored entry
    mocks.notebookListEntries.mockResolvedValueOnce(
      makeListResult({
        entries: [makeEntry({ id: "restored-1", title: "Restored principle" })],
        total: 1,
        counts: { principles: 1, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
        latestBackupDate: "2026-11-27",
      }),
    );

    await act(async () => {
      restoreBtn.click();
    });
    await act(async () => {});

    expect(mocks.notebookRestoreBackup).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-entry-card-restored-1"]')).not.toBeNull();
  });

  test("damaged state without usable backup offers only Start empty, and failed recovery keeps damaged state with notice", async () => {
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    mocks.notebookDamagedStatus.mockResolvedValueOnce({ restorableBackupDate: null });
    await renderNotebook();

    expect(host.querySelector('[data-testid="notebook-recover-restore"]')).toBeNull();
    const emptyBtn = host.querySelector(
      '[data-testid="notebook-recover-empty"]',
    ) as HTMLButtonElement;
    expect(emptyBtn).not.toBeNull();

    // Failed start_empty -> notice and stays in damaged state
    mocks.notebookStartEmpty.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      emptyBtn.click();
    });
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenCalledWith(
      expect.objectContaining({
        color: "danger",
        message: "Coach.Notebook.Recovery.Failed",
      }),
    );
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();

    // Successful start_empty -> recovers to empty notebook
    mocks.notebookStartEmpty.mockResolvedValueOnce(undefined);
    mocks.notebookListEntries.mockResolvedValueOnce(makeListResult());
    await act(async () => {
      (host.querySelector('[data-testid="notebook-recover-empty"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-empty"]')).not.toBeNull();
  });

  test("tooNew state explains a newer Studio wrote the notebook and offers no recovery actions", async () => {
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("tooNew"));
    await renderNotebook();

    const alert = host.querySelector('[data-testid="notebook-store-too-new"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Coach.Notebook.StoreState.TooNewBody");
    expect(host.querySelector('[data-testid="notebook-recover-restore"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-recover-empty"]')).toBeNull();
    expect(mocks.notebookDamagedStatus).not.toHaveBeenCalled();
  });

  test("export shows success notice and moves to damaged/tooNew store state on fatal errors", async () => {
    await renderNotebook();

    // 1. Export succeeds -> success notice
    mocks.notebookExportMarkdown.mockResolvedValueOnce(undefined);
    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    await act(async () => {
      (document.querySelector('[data-testid="notebook-menu-export"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        color: "success",
        message: "Coach.Notebook.Export.Succeeded",
      }),
    );

    // 2. Export fails with damaged -> moves to damaged store state
    mocks.notebookExportMarkdown.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    await act(async () => {
      (document.querySelector('[data-testid="notebook-menu-export"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();

    // 3. Re-mount healthy, export fails with tooNew -> moves to tooNew store state
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderNotebook();
    mocks.notebookExportMarkdown.mockRejectedValueOnce(new NotebookCommandError("tooNew"));
    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    await act(async () => {
      (document.querySelector('[data-testid="notebook-menu-export"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-store-too-new"]')).not.toBeNull();
  });

  test("handleRecover handles notFound by refreshing status and moves to unavailable/tooNew on those errors", async () => {
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    mocks.notebookDamagedStatus.mockResolvedValueOnce({ restorableBackupDate: "2026-11-27" });
    await renderNotebook();

    // notFound from restore refreshes damaged status (now null) and shows NoUsableBackup notice
    mocks.notebookRestoreBackup.mockRejectedValueOnce(new NotebookCommandError("notFound"));
    mocks.notebookDamagedStatus.mockResolvedValueOnce({ restorableBackupDate: null });
    await act(async () => {
      (host.querySelector('[data-testid="notebook-recover-restore"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notificationsShow).toHaveBeenLastCalledWith(
      expect.objectContaining({
        color: "danger",
        message: "Coach.Notebook.Recovery.NoUsableBackup",
      }),
    );
    expect(host.querySelector('[data-testid="notebook-recover-restore"]')).toBeNull();

    // unavailable from start_empty moves to unavailable store state
    mocks.notebookStartEmpty.mockRejectedValueOnce(new NotebookCommandError("unavailable"));
    await act(async () => {
      (host.querySelector('[data-testid="notebook-recover-empty"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-store-unavailable"]')).not.toBeNull();
  });

  test("damagedStatus storage error shows quiet backup-check notice while Start empty stays available, and unavailable/tooNew transition state", async () => {
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    mocks.notebookDamagedStatus.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await renderNotebook();

    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-backup-check-failed"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-recover-restore"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-recover-empty"]')).not.toBeNull();

    // damagedStatus returning tooNew transitions to tooNew
    await act(async () => root.unmount());
    root = createRoot(host);
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    mocks.notebookDamagedStatus.mockRejectedValueOnce(new NotebookCommandError("tooNew"));
    await renderNotebook();
    expect(host.querySelector('[data-testid="notebook-store-too-new"]')).not.toBeNull();
  });

  test("stale damagedStatus response arriving after leaving damaged state is ignored", async () => {
    let resolveFirstStatus!: (value: { restorableBackupDate: string | null }) => void;
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    mocks.notebookDamagedStatus.mockImplementationOnce(
      () => new Promise((resolve) => (resolveFirstStatus = resolve)),
    );
    await renderNotebook();

    // Recover via start_empty while damagedStatus #1 is still in flight
    mocks.notebookStartEmpty.mockResolvedValueOnce(undefined);
    mocks.notebookListEntries.mockResolvedValueOnce(makeListResult());
    await act(async () => {
      (host.querySelector('[data-testid="notebook-recover-empty"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-empty"]')).not.toBeNull();

    // Late resolution from stale damagedStatus #1 must not write a stale restorableBackupDate
    await act(async () => {
      resolveFirstStatus({ restorableBackupDate: "2026-11-27" });
    });
    await act(async () => {});

    // Re-enter damaged while damagedStatus #2 is still pending: stale 2026-11-27 must NOT appear
    mocks.notebookDamagedStatus.mockImplementationOnce(() => new Promise(() => {}));
    mocks.notebookExportMarkdown.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    await act(async () => {
      (document.querySelector('[data-testid="notebook-menu-export"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-recover-restore"]')).toBeNull();

    // Also verify a stale rejection (e.g. tooNew) arriving after leaving damaged is ignored
    await act(async () => root.unmount());
    root = createRoot(host);
    let rejectStaleStatus!: (reason?: unknown) => void;
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    mocks.notebookDamagedStatus.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (rejectStaleStatus = reject)),
    );
    await renderNotebook();

    mocks.notebookStartEmpty.mockResolvedValueOnce(undefined);
    mocks.notebookListEntries.mockResolvedValueOnce(makeListResult());
    await act(async () => {
      (host.querySelector('[data-testid="notebook-recover-empty"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-empty"]')).not.toBeNull();

    await act(async () => {
      rejectStaleStatus(new NotebookCommandError("tooNew"));
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-empty"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-store-too-new"]')).toBeNull();
  });
});

describe("NotebookSection kind descriptions", () => {
  const DESCRIPTION_KEYS = {
    principle: "Coach.Notebook.KindDescription.Principle",
    lesson: "Coach.Notebook.KindDescription.Lesson",
    note: "Coach.Notebook.KindDescription.Note",
    gameNote: "Coach.Notebook.KindDescription.GameNote",
  } as const;
  const ENTRY_KINDS = ["principle", "lesson", "note"] as const;
  const ALL_KINDS = [...ENTRY_KINDS, "gameNote"] as const;

  function activeLineKinds(prefix: string, root: ParentNode = host) {
    return Array.from(root.querySelectorAll(`[data-testid^="${prefix}-"][data-active]`)).map(
      (element) => element.getAttribute("data-testid")!.slice(prefix.length + 1),
    );
  }

  function lineText(kind: (typeof ALL_KINDS)[number]) {
    return host.querySelector(`[data-testid="notebook-kind-description-${kind}"]`)?.textContent;
  }

  async function clickTab(kind: (typeof ALL_KINDS)[number]) {
    await act(async () => {
      (host.querySelector(`[data-testid="notebook-tab-${kind}"]`) as HTMLButtonElement).click();
    });
    await act(async () => {});
  }

  function notEmptyList() {
    return makeListResult({
      entries: [],
      total: 0,
      counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 1, procedures: 0 },
    });
  }

  test("the line under the tabs shows only the shown tab's description and follows the tab", async () => {
    mocks.notebookListEntries.mockResolvedValue(notEmptyList());
    await renderNotebook();
    expect(activeLineKinds("notebook-kind-description")).toEqual(["principle"]);
    expect(lineText("principle")).toBe(DESCRIPTION_KEYS.principle);

    for (const kind of ["lesson", "note", "gameNote", "principle"] as const) {
      await clickTab(kind);
      expect(activeLineKinds("notebook-kind-description")).toEqual([kind]);
      expect(lineText(kind)).toBe(DESCRIPTION_KEYS[kind]);
    }
  });

  test("each tab is described by its kind's description", async () => {
    await renderNotebook();
    for (const kind of ALL_KINDS) {
      const tab = host.querySelector(`[data-testid="notebook-tab-${kind}"]`)!;
      const describedBy = tab.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy!)?.textContent).toBe(DESCRIPTION_KEYS[kind]);
    }
  });

  test("a tab shows its description as a tooltip on keyboard focus", async () => {
    vi.useFakeTimers();
    try {
      await renderNotebook();
      const lessonTab = host.querySelector('[data-testid="notebook-tab-lesson"]') as HTMLElement;
      await act(async () => {
        lessonTab.focus();
        lessonTab.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      });
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      const tooltip = document.querySelector('[role="tooltip"]');
      expect(tooltip?.textContent).toBe(DESCRIPTION_KEYS.lesson);
    } finally {
      vi.useRealTimers();
    }
  });

  test("the New entry dialog describes the chosen kind and follows the choice", async () => {
    mocks.notebookListEntries.mockResolvedValue(notEmptyList());
    await renderNotebook();
    await act(async () => {
      (host.querySelector('[data-testid="notebook-new-button"]') as HTMLButtonElement).click();
    });
    const dialog = document.querySelector('[data-testid="notebook-entry-dialog"]')!;
    expect(activeLineKinds("notebook-dialog-kind-description", dialog)).toEqual(["principle"]);

    for (const kind of ["lesson", "note", "principle"] as const) {
      await act(async () => {
        (dialog.querySelector(`input[type="radio"][value="${kind}"]`) as HTMLInputElement).click();
      });
      expect(activeLineKinds("notebook-dialog-kind-description", dialog)).toEqual([kind]);
      const active = dialog.querySelector(
        `[data-testid="notebook-dialog-kind-description-${kind}"]`,
      )!;
      expect(active.textContent).toBe(DESCRIPTION_KEYS[kind]);
      const describedBy = dialog
        .querySelector('[aria-label="Coach.Notebook.Dialog.KindLabel"]')
        ?.getAttribute("aria-describedby");
      expect(describedBy).toBe(active.id);
    }
  });

  test("the board's Save position dialog shows only the Lesson description and no kind choice", async () => {
    const { NotebookEntryDialog } = await import("./NotebookEntryDialog");
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <NotebookEntryDialog
            opened
            mode="create"
            initialKind="lesson"
            lockKind
            entry={null}
            groups={[]}
            onClose={() => {}}
            onSaved={() => {}}
          />
        </MantineProvider>,
      );
    });
    const dialog = document.querySelector('[data-testid="notebook-entry-dialog"]')!;
    // The only choice is the lesson's "Side to move", never the kind.
    const radios = Array.from(dialog.querySelectorAll('input[type="radio"]'));
    expect(
      radios.filter((radio) => !radio.closest('[data-testid="notebook-dialog-side-to-move"]')),
    ).toEqual([]);
    const descriptions = dialog.querySelectorAll(
      '[data-testid^="notebook-dialog-kind-description-"]',
    );
    expect(Array.from(descriptions).map((element) => element.textContent)).toEqual([
      DESCRIPTION_KEYS.lesson,
    ]);
  });

  test("the edit dialog has no kind choice and no kind description", async () => {
    const { NotebookEntryDialog } = await import("./NotebookEntryDialog");
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <NotebookEntryDialog
            opened
            mode="edit"
            initialKind="principle"
            entry={makeEntry()}
            groups={[]}
            onClose={() => {}}
            onSaved={() => {}}
          />
        </MantineProvider>,
      );
    });
    const dialog = document.querySelector('[data-testid="notebook-entry-dialog"]')!;
    expect(dialog.querySelector('input[type="radio"]')).toBeNull();
    expect(dialog.querySelector('[data-testid="notebook-dialog-kind-description"]')).toBeNull();
  });

  test("empty tabs show their description and how to create an entry of that kind", async () => {
    mocks.notebookListEntries.mockResolvedValue(notEmptyList());
    await renderNotebook();

    const expectations = {
      principle: "Coach.Notebook.EmptyKind.Principles",
      lesson: "Coach.Notebook.EmptyKind.Lessons",
      note: "Coach.Notebook.EmptyKind.Notes",
    } as const;
    for (const kind of ENTRY_KINDS) {
      await clickTab(kind);
      const card = host.querySelector('[data-testid="notebook-empty-kind"]')!;
      expect(card.textContent).toContain(expectations[kind]);
      expect(
        card.querySelector('[data-testid="notebook-empty-kind-description"]')?.textContent,
      ).toBe(DESCRIPTION_KEYS[kind]);
      expect(card.querySelector("button")?.textContent).toBe("Coach.Notebook.Action.New");
      const howTo = card.querySelector('[data-testid="notebook-empty-kind-howto"]');
      expect(howTo?.textContent ?? null).toBe(
        kind === "lesson"
          ? `Coach.Notebook.EmptyKind.LessonsHowTo:${JSON.stringify({
              more: "Board.Action.More",
              item: "Board.Action.SavePositionToNotebook",
            })}`
          : null,
      );
    }

    mocks.notebookListGameNotes.mockResolvedValue({
      notes: [],
      total: 0,
      counts: { principles: 1, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      categories: [],
      latestBackupDate: null,
    });
    await clickTab("gameNote");
    const gameNotesCard = host.querySelector('[data-testid="notebook-empty-game-notes"]')!;
    expect(
      gameNotesCard.querySelector('[data-testid="notebook-empty-kind-howto"]')?.textContent,
    ).toBe("Coach.Notebook.EmptyKind.GameNotes");
    expect(
      gameNotesCard.querySelector('[data-testid="notebook-empty-kind-description"]')?.textContent,
    ).toBe(DESCRIPTION_KEYS.gameNote);
  });

  test("every place that describes a kind uses that kind's one description key", async () => {
    // The empty notebook's overview.
    await renderNotebook();
    const overview = host.querySelector('[data-testid="notebook-empty"]')!;
    for (const kind of ENTRY_KINDS) {
      expect(overview.textContent).toContain(DESCRIPTION_KEYS[kind]);
    }
    await act(async () => root.unmount());
    root = createRoot(host);

    mocks.notebookListEntries.mockResolvedValue(notEmptyList());
    await renderNotebook();
    for (const kind of ENTRY_KINDS) {
      await clickTab(kind);
      const tab = host.querySelector(`[data-testid="notebook-tab-${kind}"]`)!;
      const places = [
        lineText(kind),
        document.getElementById(tab.getAttribute("aria-describedby")!)?.textContent,
        host.querySelector('[data-testid="notebook-empty-kind-description"]')?.textContent,
      ];
      await act(async () => {
        (host.querySelector('[data-testid="notebook-new-button"]') as HTMLButtonElement).click();
      });
      const dialog = document.querySelector('[data-testid="notebook-entry-dialog"]')!;
      places.push(
        dialog.querySelector('[data-testid^="notebook-dialog-kind-description-"][data-active]')
          ?.textContent,
      );
      expect(places).toEqual(Array(4).fill(DESCRIPTION_KEYS[kind]));
      const cancel = Array.from(dialog.querySelectorAll("button")).find(
        (button) => button.textContent === "Common.Cancel",
      )!;
      await act(async () => cancel.click());
      await act(async () => {});
    }
  });
});

describe("Coach's notes tab and writer badge", () => {
  test("a notebook with only the Coach's notes shows the Notebook's onboarding (step 21)", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [],
        total: 0,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 3, gameNotes: 0, procedures: 0 },
      }),
    );
    await renderNotebook();
    expect(host.querySelector('[data-testid="notebook-empty"]')).not.toBeNull();
  });

  test.each([true, false])(
    "the Notebook never shows a Coach's notes tab and a remembered Coach-notes kind falls back to Principles (Coach available: %s)",
    async (available) => {
      mocks.coachAvailable.mockResolvedValue(available);
      mocks.notebookListEntries.mockResolvedValue(
        makeListResult({
          entries: [makeEntry({ id: "p-1", title: "Default principle" })],
          total: 1,
          counts: {
            principles: 1,
            lessons: 0,
            notes: 0,
            coachNotes: 2,
            gameNotes: 0,
            procedures: 0,
          },
        }),
      );

      const store = createTestStore();
      store.set(coachNotebookKindAtom, "coachNote");
      await renderNotebook(store);

      expect(host.querySelector('[data-testid="notebook-tab-coachNote"]')).toBeNull();
      expect(host.querySelector('[data-testid="notebook-tab-principle"]')).not.toBeNull();
      expect(mocks.notebookListEntries).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "principle" }),
      );
      expect(mocks.notebookListCoachChanges).not.toHaveBeenCalled();
    },
  );

  test("the Coach-notes mode shows the notes with mark, change list, failed list retry beside intact notes, undo reload, and mark removal after edit", async () => {
    mocks.coachAvailable.mockResolvedValue(true);

    const coachNoteEntry = makeEntry({
      id: "cn-1",
      kind: "coachNote",
      writer: "coach",
      title: "Time trouble pattern",
      body: "Often spends 8 minutes on move 12.",
    });
    const editedEntry: NotebookEntry = {
      ...coachNoteEntry,
      writer: "user",
      title: "Time trouble pattern (edited)",
    };
    const changeRecord = {
      id: "chg-1",
      changedAt: 1732876800000,
      turnId: "turn-1",
      action: "written" as const,
      entryId: "cn-1",
      entryKind: "coachNote" as const,
      entryTitle: "Time trouble pattern",
      undone: false,
      canUndo: true,
    };

    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [coachNoteEntry],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 1, gameNotes: 0, procedures: 0 },
      }),
    );
    // First change-list load fails; notes above must stay intact.
    mocks.notebookListCoachChanges
      .mockRejectedValueOnce(new NotebookCommandError("storage"))
      .mockResolvedValueOnce([changeRecord])
      .mockResolvedValue([{ ...changeRecord, undone: true, canUndo: false }]);
    mocks.notebookUndoCoachChange.mockResolvedValueOnce(null);

    const store = createTestStore();
    await renderNotebook(store, { onlyKind: "coachNote" });
    await act(async () => {});

    expect(host.querySelector('[data-testid="coach-notes-section"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-tab-coachNote"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-new-button"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-menu-trigger"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-entry-card-cn-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-coach-badge-cn-1"]')?.textContent).toBe(
      "Coach.Notebook.Badge.WrittenByCoach",
    );

    // Failed change list shows error with Retry while the note card stays visible.
    expect(host.querySelector('[data-testid="notebook-coach-changes-error"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-entry-card-cn-1"]')).not.toBeNull();

    // Clicking Retry loads the change list.
    await act(async () => {
      (
        host.querySelector('[data-testid="notebook-coach-changes-retry"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-coach-changes-list"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-change-line-chg-1"]')).not.toBeNull();

    // Clicking Undo reloads BOTH notes list and change list.
    const listCallsBeforeUndo = mocks.notebookListEntries.mock.calls.length;
    const changeCallsBeforeUndo = mocks.notebookListCoachChanges.mock.calls.length;
    await act(async () => {
      (host.querySelector('[data-testid="coach-change-undo-chg-1"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookUndoCoachChange).toHaveBeenCalledWith("chg-1", expect.any(Array));
    expect(mocks.notebookListEntries.mock.calls.length).toBe(listCallsBeforeUndo + 1);
    expect(mocks.notebookListCoachChanges.mock.calls.length).toBe(changeCallsBeforeUndo + 1);

    // Editing the Coach's note turns it into the user's and removes the mark.
    mocks.notebookUpdateEntry.mockResolvedValueOnce(editedEntry);
    mocks.notebookListEntries.mockResolvedValueOnce(
      makeListResult({
        entries: [editedEntry],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 1, gameNotes: 0, procedures: 0 },
      }),
    );
    await act(async () => {
      (host.querySelector('[data-testid="notebook-edit-cn-1"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    const titleInput = document.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    const saveBtn = document.querySelector(
      '[data-testid="notebook-dialog-save"]',
    ) as HTMLButtonElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(titleInput, "Time trouble pattern (edited)");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      saveBtn.click();
    });
    await act(async () => {});

    expect(host.querySelector('[data-testid="notebook-coach-badge-cn-1"]')).toBeNull();
  });

  test("cancelled coach-changes load shows error with retry instead of empty state, and preserves previous list on cancelled reload", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [],
        total: 0,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );

    const changeRecord = {
      id: "chg-keep",
      changedAt: 1732876800000,
      turnId: "turn-1",
      action: "written" as const,
      entryId: "cn-1",
      entryKind: "coachNote" as const,
      entryTitle: "Kept note",
      undone: false,
      canUndo: true,
    };

    // 1) Initial load cancelled -> shows error with retry, never empty-success text.
    mocks.notebookListCoachChanges
      .mockRejectedValueOnce(new NotebookCommandError("cancelled"))
      .mockResolvedValueOnce([changeRecord])
      .mockRejectedValueOnce(new NotebookCommandError("cancelled"));

    const store = createTestStore();
    await renderNotebook(store, { onlyKind: "coachNote" });
    await act(async () => {});

    expect(host.querySelector('[data-testid="notebook-coach-changes-empty"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-coach-changes-error"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-coach-changes-retry"]')).not.toBeNull();

    // 2) Retry succeeds -> list renders.
    await act(async () => {
      (
        host.querySelector('[data-testid="notebook-coach-changes-retry"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="coach-change-line-chg-keep"]')).not.toBeNull();

    // 3) Subsequent reload cancelled -> previous successful list stays visible, no empty text.
    mocks.notebookUndoCoachChange.mockResolvedValueOnce(null);
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-keep"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-coach-changes-empty"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-change-line-chg-keep"]')).not.toBeNull();
  });

  test("ignores late coach-changes responses across retry, reload, and unmount", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [],
        total: 0,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );

    let resolveFirst!: (value: unknown) => void;
    let rejectStaleWhileMounted!: (reason?: unknown) => void;
    let rejectAfterUnmount!: (reason?: unknown) => void;
    const firstPromise = new Promise((res) => {
      resolveFirst = res;
    });
    const staleRejectPromise = new Promise((_res, rej) => {
      rejectStaleWhileMounted = rej;
    });
    const unmountRejectPromise = new Promise((_res, rej) => {
      rejectAfterUnmount = rej;
    });

    const staleChange = {
      id: "chg-stale",
      changedAt: 1732876000000,
      turnId: "turn-old",
      action: "written" as const,
      entryId: "cn-old",
      entryKind: "coachNote" as const,
      entryTitle: "Stale item",
      undone: false,
      canUndo: true,
    };
    const freshChange = {
      id: "chg-fresh",
      changedAt: 1732876800000,
      turnId: "turn-new",
      action: "written" as const,
      entryId: "cn-new",
      entryKind: "coachNote" as const,
      entryTitle: "Fresh item",
      undone: false,
      canUndo: true,
    };

    mocks.notebookListCoachChanges
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce([freshChange])
      .mockReturnValueOnce(staleRejectPromise)
      .mockResolvedValueOnce([freshChange])
      .mockReturnValueOnce(unmountRejectPromise);

    const store = createTestStore();
    await renderNotebook(store, { onlyKind: "coachNote" });
    await act(async () => {});

    // 1) While the first request is still pending, a revision bump starts a newer one.
    await act(async () => {
      store.set(coachNotebookRevisionAtom, (n) => n + 1);
    });
    await act(async () => {});

    expect(host.querySelector('[data-testid="coach-change-line-chg-fresh"]')).not.toBeNull();

    // Late resolution of the earlier request must NOT overwrite the newer list.
    await act(async () => {
      resolveFirst([staleChange]);
      await firstPromise;
    });
    expect(host.querySelector('[data-testid="coach-change-line-chg-fresh"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-change-line-chg-stale"]')).toBeNull();

    // 2) An earlier request that REJECTS late while mounted after a newer load succeeded must NOT
    // overwrite the fresh list or show an error.
    await act(async () => {
      store.set(coachNotebookRevisionAtom, (n) => n + 1);
    });
    await act(async () => {});
    // Now staleRejectPromise is in flight; another bump makes a newer load succeed.
    await act(async () => {
      store.set(coachNotebookRevisionAtom, (n) => n + 1);
    });
    await act(async () => {});
    expect(host.querySelector('[data-testid="coach-change-line-chg-fresh"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-coach-changes-error"]')).toBeNull();

    await act(async () => {
      rejectStaleWhileMounted(new NotebookCommandError("storage"));
      await staleRejectPromise.catch(() => {});
    });
    expect(host.querySelector('[data-testid="coach-change-line-chg-fresh"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-coach-changes-error"]')).toBeNull();

    // 3) Unmount before an in-flight request rejects.
    await act(async () => {
      store.set(coachNotebookRevisionAtom, (n) => n + 1);
    });
    await act(async () => {});
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      rejectAfterUnmount(new NotebookCommandError("storage"));
      await unmountRejectPromise.catch(() => {});
    });
    // Re-initialize root so afterEach unmount succeeds cleanly.
    root = createRoot(host);
  });

  test.each(["damaged", "tooNew", "unavailable"] as const)(
    "escalates fatal store error %s from coach-changes load to NotebookStoreFatalCard",
    async (fatalCode) => {
      mocks.coachAvailable.mockResolvedValue(true);
      mocks.notebookListEntries.mockResolvedValue(
        makeListResult({
          entries: [],
          total: 0,
          counts: {
            principles: 0,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 0,
            procedures: 0,
          },
        }),
      );
      mocks.notebookListCoachChanges.mockRejectedValueOnce(new NotebookCommandError(fatalCode));

      const store = createTestStore();
      await renderNotebook(store, { onlyKind: "coachNote" });
      await act(async () => {});

      const expectedTestId =
        fatalCode === "tooNew" ? "notebook-store-too-new" : `notebook-store-${fatalCode}`;
      expect(host.querySelector(`[data-testid="${expectedTestId}"]`)).not.toBeNull();
    },
  );

  test("reloads entries and coach changes when coachNotebookRevisionAtom bumps while already on the same tab", async () => {
    mocks.coachAvailable.mockResolvedValue(true);

    const initialEntry = makeEntry({
      id: "cn-initial",
      kind: "coachNote",
      writer: "coach",
      title: "Initial coach note",
    });
    const addedEntry = makeEntry({
      id: "cn-new",
      kind: "coachNote",
      writer: "coach",
      title: "Newly noted by Coach",
    });

    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [initialEntry],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 1, gameNotes: 0, procedures: 0 },
      }),
    );
    mocks.notebookListCoachChanges.mockResolvedValue([]);

    const store = createTestStore();
    await renderNotebook(store, { onlyKind: "coachNote" });
    await act(async () => {});

    expect(host.querySelector('[data-testid="notebook-entry-card-cn-initial"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-entry-card-cn-new"]')).toBeNull();
    const listCallsBefore = mocks.notebookListEntries.mock.calls.length;
    const changeCallsBefore = mocks.notebookListCoachChanges.mock.calls.length;

    // Bumping coachNotebookRevisionAtom reloads both the entries list and the change log on the same tab.
    mocks.notebookListEntries.mockResolvedValueOnce(
      makeListResult({
        entries: [addedEntry, initialEntry],
        total: 2,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 2, gameNotes: 0, procedures: 0 },
      }),
    );
    await act(async () => {
      store.set(coachNotebookRevisionAtom, (n) => n + 1);
    });
    await act(async () => {});

    expect(mocks.notebookListEntries.mock.calls.length).toBeGreaterThan(listCallsBefore);
    expect(mocks.notebookListCoachChanges.mock.calls.length).toBeGreaterThan(changeCallsBefore);
    expect(host.querySelector('[data-testid="notebook-entry-card-cn-new"]')).not.toBeNull();
  });

  test("a reload keeps the shown entries until the new list replaces them, with no spinner (2026-12-10)", async () => {
    const shown = makeEntry({ id: "p-shown", title: "Shown principle" });
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [shown],
        total: 1,
        counts: { principles: 1, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );
    const store = createTestStore();
    await renderNotebook(store);
    expect(host.querySelector('[data-testid="notebook-entry-card-p-shown"]')).not.toBeNull();

    let resolveReload!: (value: NotebookListResult) => void;
    mocks.notebookListEntries.mockImplementationOnce(
      () => new Promise<NotebookListResult>((r) => (resolveReload = r)),
    );
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));

    // While the reload runs the list stays as it was: no empty moment, no spinner.
    expect(host.querySelector('[data-testid="notebook-entry-card-p-shown"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-loading"]')).toBeNull();

    await act(async () =>
      resolveReload(
        makeListResult({
          entries: [shown, makeEntry({ id: "p-added", title: "Added principle" })],
          total: 2,
          counts: {
            principles: 2,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 0,
            procedures: 0,
          },
        }),
      ),
    );
    expect(host.querySelector('[data-testid="notebook-entry-card-p-added"]')).not.toBeNull();

    // Another query never shows the old rows: the search shows the spinner until it answers.
    mocks.notebookListEntries.mockImplementationOnce(
      () => new Promise<NotebookListResult>(() => {}),
    );
    const searchInput = host.querySelector(
      '[data-testid="notebook-search-input"]',
    ) as HTMLInputElement;
    await act(async () => setNativeValue(searchInput, "other"));
    expect(host.querySelector('[data-testid="notebook-entry-card-p-shown"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-loading"]')).not.toBeNull();
  });

  test("the Coach's empty change log keeps its line while it is read again (2026-12-10)", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    mocks.notebookListCoachChanges.mockResolvedValue([]);
    const store = createTestStore();
    await renderNotebook(store, { onlyKind: "coachNote" });
    await act(async () => {});
    const emptyLine = () => host.querySelector('[data-testid="notebook-coach-changes-empty"]');
    expect(emptyLine()).not.toBeNull();
    mocks.notebookListCoachChanges.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    expect(emptyLine()).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-coach-changes-loading"]')).toBeNull();
  });

  test("a reload after Load more reads as many entries as are shown, page by page (2026-12-10)", async () => {
    // NOTEBOOK_PAGE_SIZE is 2 in this file: three entries make one full page and one short page.
    const entries = Array.from({ length: 3 }, (_, i) =>
      makeEntry({ id: `p-${i}`, title: `Principle ${i}` }),
    );
    const page = (offset: number) =>
      makeListResult({
        entries: entries.slice(offset, offset + 2),
        total: 3,
        counts: { principles: 3, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      });
    mocks.notebookListEntries.mockImplementation(async ({ offset }: { offset: number }) =>
      page(offset),
    );
    const store = createTestStore();
    await renderNotebook(store);
    await act(async () =>
      (host.querySelector('[data-testid="notebook-load-more"]') as HTMLButtonElement).click(),
    );
    const cards = () => host.querySelectorAll('[data-testid^="notebook-entry-card-p-"]').length;
    expect(cards()).toBe(3);

    mocks.notebookListEntries.mockClear();
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    await act(async () => {});
    expect(
      mocks.notebookListEntries.mock.calls.map((call) => (call[0] as { offset: number }).offset),
    ).toEqual([0, 2]);
    expect(cards()).toBe(3);
  });

  test("an empty tab stays empty through a reload, with no spinner in between (2026-12-10)", async () => {
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        counts: { principles: 0, lessons: 0, notes: 1, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );
    const store = createTestStore();
    await renderNotebook(store);
    const empty = () => host.querySelector('[data-testid="notebook-empty-kind"]');
    expect(empty()).not.toBeNull();
    mocks.notebookListEntries.mockImplementationOnce(
      () => new Promise<NotebookListResult>(() => {}),
    );
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    expect(empty()).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-loading"]')).toBeNull();
  });
});

describe("Import notes in the Notebook's menu (Coach 5a, I1)", () => {
  async function openMenu() {
    await act(async () => {
      (host.querySelector('[data-testid="notebook-menu-trigger"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
  }

  test("has no menu item while the Coach is unavailable", async () => {
    mocks.coachAvailable.mockResolvedValue(false);
    await renderNotebook();
    await openMenu();
    expect(document.querySelector('[data-testid="notebook-menu-export"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="notebook-menu-import"]')).toBeNull();
  });

  test("opens the import dialog while the Coach is available", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    const { noteImportOpenAtom } = await import("@/state/noteImport");
    const store = createTestStore();
    await renderNotebook(store);
    await act(async () => {});
    await openMenu();
    const item = document.querySelector('[data-testid="notebook-menu-import"]') as HTMLElement;
    expect(item?.textContent).toBe("Coach.Notebook.Menu.Import");
    await act(async () => item.click());
    expect(store.get(noteImportOpenAtom)).toBe(true);
  });
});

describe("Notes from my annotated games on the Game notes tab (Coach 5b, H1)", () => {
  test("has no entry while the Coach is unavailable", async () => {
    mocks.coachAvailable.mockResolvedValue(false);
    const store = createTestStore();
    store.set(coachNotebookKindAtom, "gameNote");
    await renderNotebook(store);
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-game-import-button"]')).toBeNull();
  });

  test("opens the dialog while the Coach is available, and only on the Game notes tab", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    const { gameNoteImportOpenAtom } = await import("@/state/gameNoteImport");
    const store = createTestStore();
    await renderNotebook(store);
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-game-import-button"]')).toBeNull();
    await act(async () => store.set(coachNotebookKindAtom, "gameNote"));
    await act(async () => {});
    const button = host.querySelector(
      '[data-testid="notebook-game-import-button"]',
    ) as HTMLButtonElement;
    expect(button?.textContent).toBe("Coach.GameImport.Entry");
    expect(button.querySelector(".mantine-Button-label")?.querySelector("span")).toBeNull();
    await act(async () => button.click());
    expect(store.get(gameNoteImportOpenAtom)).toBe(true);
  });

  test("Notes from my tracking sheet opens its dialog on the Game notes tab while the Coach is available", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    const { trackingSheetImportOpenAtom } = await import("@/state/trackingSheetImport");
    const store = createTestStore();
    await renderNotebook(store);
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-sheet-import-button"]')).toBeNull();
    await act(async () => store.set(coachNotebookKindAtom, "gameNote"));
    await act(async () => {});
    const button = host.querySelector(
      '[data-testid="notebook-sheet-import-button"]',
    ) as HTMLButtonElement;
    expect(button?.textContent).toBe("Coach.SheetImport.Entry");
    expect(button.querySelector(".mantine-Button-label")?.querySelector("span")).toBeNull();
    await act(async () => button.click());
    expect(store.get(trackingSheetImportOpenAtom)).toBe(true);
  });

  test("a change of the notebook's revision loads the tally again", async () => {
    mocks.coachAvailable.mockResolvedValue(true);
    const store = createTestStore();
    store.set(coachNotebookKindAtom, "gameNote");
    await renderNotebook(store);
    await act(async () => {});
    const before = mocks.notebookMistakeTally.mock.calls.length;
    await act(async () => store.set(coachNotebookRevisionAtom, (n) => n + 1));
    await act(async () => {});
    expect(mocks.notebookMistakeTally.mock.calls.length).toBeGreaterThan(before);
  });
});

describe("Procedures on the Profile section", () => {
  test("the Profile procedures list shows the player's procedures and a New button", async () => {
    const procedure = makeEntry({
      id: "proc-1",
      kind: "procedure",
      title: "Ask before a long line",
      body: "Stop and ask.",
      whenToUse: "Before calculating a long line",
    });
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [procedure],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 1 },
      }),
    );
    await renderNotebook(createTestStore(), { onlyKind: "procedure" });
    await act(async () => {});

    expect(host.querySelector('[data-testid="coach-procedures-section"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-tab-principle"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-menu-trigger"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-coach-changes-card"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-new-button"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-entry-card-proc-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-when-to-use-proc-1"]')?.textContent).toBe(
      'Coach.Notebook.Card.WhenToUse:{"when":"Before calculating a long line"}',
    );
    expect(mocks.notebookListEntries).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "procedure" }),
    );
  });

  test("the Profile procedures list does not write the Notebook snapshot", async () => {
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [
          makeEntry({
            id: "proc-1",
            kind: "procedure",
            title: "Ask before a long line",
            whenToUse: "Before calculating a long line",
          }),
        ],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 1 },
      }),
    );
    const store = createTestStore();
    const before = store.get(coachNotebookSnapshotAtom);
    await renderNotebook(store, { onlyKind: "procedure" });
    await act(async () => {});
    expect(store.get(coachNotebookSnapshotAtom)).toEqual(before);
  });

  test("a new procedure on Profile requires when-to-use and saves kind procedure", async () => {
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [],
        total: 0,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      }),
    );
    await renderNotebook(createTestStore(), { onlyKind: "procedure" });
    await act(async () => {});
    expect(host.querySelector('[data-testid="notebook-empty-procedures"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-empty"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-empty-kind"]')).toBeNull();

    await act(async () => {
      (host.querySelector('[data-testid="notebook-new-button"]') as HTMLButtonElement).click();
    });
    const dialog = document.querySelector('[data-testid="notebook-entry-dialog"]')!;
    expect(dialog.querySelector('input[type="radio"]')).toBeNull();
    expect(dialog.querySelector('[data-testid="notebook-dialog-kind-description"]')).toBeNull();

    const saveBtn = dialog.querySelector(
      '[data-testid="notebook-dialog-save"]',
    ) as HTMLButtonElement;
    const titleInput = dialog.querySelector(
      '[data-testid="notebook-dialog-title"]',
    ) as HTMLInputElement;
    await act(async () => setNativeValue(titleInput, "Ask before a long line"));
    await act(async () => saveBtn.click());
    expect(dialog.textContent).toContain("Coach.Notebook.Validation.WhenToUseRequired");
    expect(mocks.notebookCreateEntry).not.toHaveBeenCalled();

    const whenInput = dialog.querySelector(
      '[data-testid="notebook-dialog-when-to-use"]',
    ) as HTMLInputElement;
    await act(async () =>
      setNativeValue(whenInput, "w".repeat(NOTEBOOK_MAX_WHEN_TO_USE_CHARS + 1)),
    );
    await act(async () => saveBtn.click());
    expect(dialog.textContent).toContain("Coach.Notebook.Validation.WhenToUseTooLong");
    expect(mocks.notebookCreateEntry).not.toHaveBeenCalled();

    mocks.notebookCreateEntry.mockResolvedValueOnce(
      makeEntry({
        id: "proc-new",
        kind: "procedure",
        title: "Ask before a long line",
        body: "Stop and ask.",
        whenToUse: "Before calculating a long line",
      }),
    );
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [
          makeEntry({
            id: "proc-new",
            kind: "procedure",
            title: "Ask before a long line",
            whenToUse: "Before calculating a long line",
          }),
        ],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 1 },
      }),
    );
    await act(async () => setNativeValue(whenInput, "Before calculating a long line"));
    await act(async () =>
      setNativeValue(
        dialog.querySelector('[data-testid="notebook-dialog-body"]') as HTMLTextAreaElement,
        "Stop and ask.",
      ),
    );
    await act(async () => saveBtn.click());
    await act(async () => {});
    expect(mocks.notebookCreateEntry).toHaveBeenCalledWith({
      kind: "procedure",
      title: "Ask before a long line",
      body: "Stop and ask.",
      group: null,
      source: null,
      inFocus: false,
      positionFen: null,
      orientation: null,
      lineSan: [],
      pictureId: null,
      whenToUse: "Before calculating a long line",
      sourceId: null,
      contentId: null,
      rowNumberHint: null,
      originLabel: null,
      originWhite: null,
    });
    expect(document.querySelector('[data-testid="notebook-entry-dialog"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-entry-card-proc-new"]')).not.toBeNull();
  });

  test("editing a procedure on Profile prefills when-to-use and saves the trimmed line", async () => {
    const procedure = makeEntry({
      id: "proc-1",
      kind: "procedure",
      title: "Ask before a long line",
      body: "Stop and ask.",
      whenToUse: "Before calculating a long line",
    });
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [procedure],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 1 },
      }),
    );
    await renderNotebook(createTestStore(), { onlyKind: "procedure" });
    await act(async () => {});

    await act(async () => {
      (host.querySelector('[data-testid="notebook-edit-proc-1"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    const dialog = document.querySelector('[data-testid="notebook-entry-dialog"]')!;
    const whenInput = dialog.querySelector(
      '[data-testid="notebook-dialog-when-to-use"]',
    ) as HTMLInputElement;
    expect(whenInput.value).toBe("Before calculating a long line");

    mocks.notebookUpdateEntry.mockResolvedValueOnce(
      makeEntry({
        ...procedure,
        whenToUse: "After a blunder",
      }),
    );
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [makeEntry({ ...procedure, whenToUse: "After a blunder" })],
        total: 1,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 1 },
      }),
    );
    await act(async () => setNativeValue(whenInput, "  After a blunder  "));
    await act(async () => {
      (dialog.querySelector('[data-testid="notebook-dialog-save"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
    expect(mocks.notebookUpdateEntry).toHaveBeenCalledWith(
      {
        id: "proc-1",
        title: "Ask before a long line",
        body: "Stop and ask.",
        group: null,
        source: "Club game",
        inFocus: false,
        positionFen: null,
        orientation: null,
        lineSan: [],
        pictureId: null,
        whenToUse: "After a blunder",
        sourceId: null,
        contentId: null,
        rowNumberHint: null,
        originLabel: null,
        originWhite: null,
      },
      { kind: "loaded", updatedAt: 1700000000000 },
    );
    expect(document.querySelector('[data-testid="notebook-entry-dialog"]')).toBeNull();
  });

  test("undoing a procedure change on Coach notes reloads the Profile procedures list", async () => {
    const procedure = makeEntry({
      id: "proc-1",
      kind: "procedure",
      title: "Ask before a long line",
      body: "Stop and ask.",
      whenToUse: "Before calculating a long line",
    });
    const changeRecord = {
      id: "chg-proc",
      changedAt: 1732876800000,
      turnId: "turn-1",
      action: "written" as const,
      entryId: "proc-1",
      entryKind: "procedure" as const,
      entryTitle: "Ask before a long line",
      undone: false,
      canUndo: true,
    };
    let procedures = [procedure];
    mocks.notebookListEntries.mockImplementation(async (query: { kind?: string }) => {
      if (query.kind === "procedure") {
        return makeListResult({
          entries: procedures,
          total: procedures.length,
          counts: {
            principles: 0,
            lessons: 0,
            notes: 0,
            coachNotes: 0,
            gameNotes: 0,
            procedures: procedures.length,
          },
        });
      }
      return makeListResult({
        entries: [],
        total: 0,
        counts: { principles: 0, lessons: 0, notes: 0, coachNotes: 0, gameNotes: 0, procedures: 0 },
      });
    });
    mocks.notebookListCoachChanges.mockResolvedValue([changeRecord]);
    mocks.notebookUndoCoachChange.mockImplementation(async () => {
      procedures = [];
      return null;
    });

    const store = createTestStore();
    await act(async () => {
      root.render(
        <Provider store={store}>
          <MantineProvider env="test">
            <NotebookSection activeKind="principle" onKindChange={() => {}} onlyKind="coachNote" />
            <NotebookSection activeKind="principle" onKindChange={() => {}} onlyKind="procedure" />
          </MantineProvider>
        </Provider>,
      );
    });
    await act(async () => {});

    expect(host.querySelector('[data-testid="notebook-entry-card-proc-1"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-change-line-chg-proc"]')).not.toBeNull();
    const procedureCallsBefore = mocks.notebookListEntries.mock.calls.filter(
      (call) => call[0]?.kind === "procedure",
    ).length;

    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-proc"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {});

    expect(mocks.notebookUndoCoachChange).toHaveBeenCalledWith("chg-proc", expect.any(Array));
    expect(
      mocks.notebookListEntries.mock.calls.filter((call) => call[0]?.kind === "procedure").length,
    ).toBeGreaterThan(procedureCallsBefore);
    expect(host.querySelector('[data-testid="notebook-entry-card-proc-1"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-empty-procedures"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="notebook-empty"]')).toBeNull();
    expect(host.querySelector('[data-testid="notebook-empty-kind"]')).toBeNull();
  });
});

describe("NotebookSection origin click", () => {
  const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

  function originLesson(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
    return makeEntry({
      id: "l-origin",
      kind: "lesson",
      title: "Isolani",
      positionFen: START_FEN,
      originLabel: "Capablanca – Treybal, Karlsbad 1929",
      originWhite: "Capablanca",
      sourceId: "database:ref.db3",
      contentId: "a".repeat(64),
      rowNumberHint: 7,
      ...overrides,
    });
  }

  async function showLesson(entry: NotebookEntry) {
    mocks.notebookListEntries.mockResolvedValue(
      makeListResult({
        entries: [entry],
        total: 1,
        counts: {
          principles: 0,
          lessons: 1,
          notes: 0,
          coachNotes: 0,
          gameNotes: 0,
          procedures: 0,
        },
      }),
    );
    await renderNotebook();
    await act(async () => {
      (host.querySelector('[data-testid="notebook-tab-lesson"]') as HTMLButtonElement).click();
    });
    await act(async () => {});
  }

  test("the origin click passes landingFen and originWhite as narrowToPlayer", async () => {
    await showLesson(originLesson());
    await act(async () => {
      (
        host.querySelector('[data-testid="notebook-origin-link-l-origin"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.openResult).toHaveBeenCalledWith({
      sourceId: "database:ref.db3",
      contentId: "a".repeat(64),
      rowNumberHint: 7,
      landingFen: START_FEN,
      narrowToPlayer: "Capablanca",
      identity: {
        kind: "lesson",
        label: "Capablanca – Treybal, Karlsbad 1929",
        positionFen: START_FEN,
      },
    });
  });

  test("an originWhite outside query bounds is omitted from the open", async () => {
    await showLesson(originLesson({ originWhite: "x".repeat(129) }));
    await act(async () => {
      (
        host.querySelector('[data-testid="notebook-origin-link-l-origin"]') as HTMLButtonElement
      ).click();
    });
    expect(mocks.openResult).toHaveBeenCalledWith({
      sourceId: "database:ref.db3",
      contentId: "a".repeat(64),
      rowNumberHint: 7,
      landingFen: START_FEN,
      identity: {
        kind: "lesson",
        label: "Capablanca – Treybal, Karlsbad 1929",
        positionFen: START_FEN,
      },
    });
    expect(mocks.openResult.mock.calls[0][0]).not.toHaveProperty("narrowToPlayer");
  });
});
