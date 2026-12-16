import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NotebookEntry } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const PICTURE = "data:image/jpeg;base64,AAAA";
const PICTURE_ID = "d".repeat(64);

const mocks = vi.hoisted(() => ({
  scoresheetReadPhotos: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/components/common/MiniBoard", () => ({
  MiniBoard: () => <div data-testid="mock-mini-board" />,
}));
vi.mock("@/platform/tauri", () => ({
  tauri: { scoresheetReadPhotos: mocks.scoresheetReadPhotos },
}));

const { NotebookEntryCard } = await import("./NotebookEntryCard");
const { clearAllScoresheetPhotosForTests } = await import("@/state/scoresheetPhotos");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

/** An observer the test makes intersect by hand; undefined in jsdom otherwise. */
class TestIntersectionObserver {
  static instances: TestIntersectionObserver[] = [];
  disconnected = false;
  constructor(private readonly callback: IntersectionObserverCallback) {
    TestIntersectionObserver.instances.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
  intersect() {
    this.callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

let host: HTMLDivElement;
let root: Root;

function lesson(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
  return {
    id: "l-1",
    kind: "lesson",
    writer: "user",
    title: "From a book",
    body: "",
    group: null,
    source: null,
    inFocus: false,
    archived: false,
    positionFen: null,
    orientation: null,
    lineSan: [],
    createdAt: 1000,
    updatedAt: 1000,
    pictureId: PICTURE_ID,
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

async function show(
  entry: NotebookEntry,
  onOpenOrigin?: (
    entry: NotebookEntry,
  ) => Promise<
    | { status: "opened"; tabId: string }
    | { status: "declined" }
    | { status: "changed" }
    | { status: "ambiguous" }
    | { status: "positionMissing" }
    | { status: "cancelled" }
    | { status: "failed"; error: unknown }
    | null
  >,
) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <NotebookEntryCard
          entry={entry}
          pending={false}
          onEdit={() => {}}
          onToggleFocus={() => {}}
          onToggleArchived={() => {}}
          onRequestDelete={() => {}}
          onOpenOrigin={onOpenOrigin}
        />
      </MantineProvider>,
    ),
  );
  await act(async () => {});
}

function originLesson(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
  return lesson({
    pictureId: null,
    positionFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    source: "Silman",
    sourceId: "database:ref.db3",
    contentId: "a".repeat(64),
    rowNumberHint: 57216,
    originLabel: "Capablanca – Treybal, Karlsbad 1929",
    originWhite: "Capablanca",
    ...overrides,
  });
}

const query = (testId: string) => document.querySelector(`[data-testid="${testId}"]`);

beforeEach(() => {
  clearAllScoresheetPhotosForTests();
  TestIntersectionObserver.instances = [];
  mocks.scoresheetReadPhotos.mockReset().mockResolvedValue([{ status: "ok", dataUrl: PICTURE }]);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("a lesson card's picture", () => {
  test("is read only once the card is in view, and shows where the board would stand", async () => {
    vi.stubGlobal("IntersectionObserver", TestIntersectionObserver);
    await show(lesson());
    expect(mocks.scoresheetReadPhotos).not.toHaveBeenCalled();
    await act(async () => TestIntersectionObserver.instances[0].intersect());
    await act(async () => {});
    expect(mocks.scoresheetReadPhotos).toHaveBeenCalledWith([PICTURE_ID], expect.anything());
    expect(
      query(`notebook-lesson-picture-thumbnail-l-1`)?.querySelector("img")?.getAttribute("src"),
    ).toBe(PICTURE);
    expect(TestIntersectionObserver.instances[0].disconnected).toBe(true);
  });

  test("a lesson with a valid position shows its board, not the picture", async () => {
    await show(lesson({ positionFen: "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", orientation: "white" }));
    expect(query("mock-mini-board")).not.toBeNull();
    expect(query("notebook-lesson-picture-l-1")).toBeNull();
    expect(mocks.scoresheetReadPhotos).not.toHaveBeenCalled();
  });

  test("missing, unreadable and a failed read have their lines; Try again reads again", async () => {
    mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "missing" }]);
    await show(lesson());
    expect(query("notebook-lesson-picture-l-1")?.textContent).toBe(
      "Coach.Notebook.Picture.Missing",
    );

    clearAllScoresheetPhotosForTests();
    mocks.scoresheetReadPhotos.mockRejectedValueOnce(new CoachCommandError("busy"));
    await show(lesson({ id: "l-2", pictureId: "e".repeat(64) }));
    const failed = query("notebook-lesson-picture-l-2");
    expect(failed?.textContent).toContain("Coach.Notebook.Picture.LoadFailed");
    await act(async () => failed?.querySelector("button")?.click());
    await act(async () => {});
    expect(query("notebook-lesson-picture-thumbnail-l-2")).not.toBeNull();
  });

  test("leaving the page aborts a read still running", async () => {
    let signal: AbortSignal | undefined;
    mocks.scoresheetReadPhotos.mockImplementationOnce(
      (_ids: string[], options: { signal: AbortSignal }) => {
        signal = options.signal;
        return new Promise(() => {});
      },
    );
    await show(lesson());
    expect(query("notebook-lesson-picture-l-1")?.querySelector('[role="status"]')).not.toBeNull();
    act(() => root.unmount());
    expect(signal?.aborted).toBe(true);
    root = createRoot(host);
  });
});

describe("a lesson card's origin link", () => {
  test("the origin label is a link and the free-text source stays", async () => {
    await show(originLesson(), async () => ({ status: "opened", tabId: "t" }));
    expect(query("notebook-origin-link-l-1")?.textContent).toBe(
      "Capablanca – Treybal, Karlsbad 1929",
    );
    expect(host.textContent).toContain("Coach.Notebook.Card.Source");
  });

  test("a missing game keeps the label as text with a sticky note", async () => {
    await show(originLesson(), async () => ({ status: "changed" }));
    await act(async () => {
      (query("notebook-origin-link-l-1") as HTMLButtonElement).click();
    });
    expect(query("notebook-origin-link-l-1")).toBeNull();
    expect(query("notebook-origin-label-l-1")?.textContent).toBe(
      "Capablanca – Treybal, Karlsbad 1929",
    );
    expect(query("notebook-origin-note-l-1")?.textContent).toBe("Coach.Notebook.Card.GameNotFound");
  });

  test("a label that fits several games keeps the label as text and says so", async () => {
    await show(originLesson(), async () => ({ status: "ambiguous" }));
    await act(async () => {
      (query("notebook-origin-link-l-1") as HTMLButtonElement).click();
    });
    expect(query("notebook-origin-link-l-1")).toBeNull();
    expect(query("notebook-origin-label-l-1")?.textContent).toBe(
      "Capablanca – Treybal, Karlsbad 1929",
    );
    expect(query("notebook-origin-note-l-1")?.textContent).toBe("Coach.Games.GameAmbiguous");
  });

  test("a missing position keeps the label as text with a sticky note", async () => {
    await show(originLesson(), async () => ({ status: "positionMissing" }));
    await act(async () => {
      (query("notebook-origin-link-l-1") as HTMLButtonElement).click();
    });
    expect(query("notebook-origin-link-l-1")).toBeNull();
    expect(query("notebook-origin-note-l-1")?.textContent).toBe(
      "Coach.Notebook.Card.PositionNotInGame",
    );
  });

  test("failed leaves the link, writes no sticky note, and stays the toast path", async () => {
    await show(originLesson(), async () => ({ status: "failed", error: new Error("open failed") }));
    await act(async () => {
      (query("notebook-origin-link-l-1") as HTMLButtonElement).click();
    });
    expect(query("notebook-origin-link-l-1")).not.toBeNull();
    expect(query("notebook-origin-note-l-1")).toBeNull();
  });

  test("cancelled and declined leave the link and write no note", async () => {
    const onOpenOrigin = vi
      .fn()
      .mockResolvedValueOnce({ status: "cancelled" })
      .mockResolvedValueOnce({ status: "declined" });
    await show(originLesson(), onOpenOrigin);
    await act(async () => {
      (query("notebook-origin-link-l-1") as HTMLButtonElement).click();
    });
    await act(async () => {
      (query("notebook-origin-link-l-1") as HTMLButtonElement).click();
    });
    expect(query("notebook-origin-link-l-1")).not.toBeNull();
    expect(query("notebook-origin-note-l-1")).toBeNull();
  });
});

describe("a procedure card", () => {
  test("shows when to use under the title", async () => {
    await show(
      lesson({
        id: "proc-1",
        kind: "procedure",
        title: "Ask before a long line",
        pictureId: null,
        whenToUse: "Before calculating a long line",
      }),
    );
    expect(query("notebook-when-to-use-proc-1")?.textContent).toBe("Coach.Notebook.Card.WhenToUse");
  });
});

describe("a lesson card's picture when it cannot be shown or changes", () => {
  test("an unreadable picture has the failure line", async () => {
    mocks.scoresheetReadPhotos.mockResolvedValueOnce([{ status: "unreadable" }]);
    await show(lesson());
    expect(query("notebook-lesson-picture-l-1")?.textContent).toContain(
      "Coach.Notebook.Picture.LoadFailed",
    );
  });

  test("a changed picture id aborts the read of the one before and waits until in view", async () => {
    vi.stubGlobal("IntersectionObserver", TestIntersectionObserver);
    let firstSignal: AbortSignal | undefined;
    mocks.scoresheetReadPhotos.mockImplementationOnce(
      (_ids: string[], options: { signal: AbortSignal }) => {
        firstSignal = options.signal;
        return new Promise(() => {});
      },
    );
    await show(lesson());
    await act(async () => TestIntersectionObserver.instances[0].intersect());
    await act(async () => {});
    expect(mocks.scoresheetReadPhotos).toHaveBeenCalledTimes(1);

    await show(lesson({ pictureId: "f".repeat(64) }));
    expect(firstSignal?.aborted).toBe(true);
    expect(TestIntersectionObserver.instances[0].disconnected).toBe(true);
    // The new id is not read before the card is in view again.
    expect(mocks.scoresheetReadPhotos).toHaveBeenCalledTimes(1);
    await act(async () => TestIntersectionObserver.instances[1].intersect());
    await act(async () => {});
    expect(mocks.scoresheetReadPhotos).toHaveBeenLastCalledWith(
      ["f".repeat(64)],
      expect.anything(),
    );
  });
});

describe("an entry the Coach changed (step 21)", () => {
  test("shows Changed by the Coach while the mark is set, and no Written by the Coach on a player's entry", async () => {
    vi.stubGlobal("IntersectionObserver", TestIntersectionObserver);
    await show(lesson({ id: "n-1", kind: "note", pictureId: null, coachChanged: true }));
    expect(query("notebook-coach-changed-badge-n-1")?.textContent).toBe(
      "Coach.Notebook.Badge.ChangedByCoach",
    );
    expect(query("notebook-coach-badge-n-1")).toBeNull();

    await show(lesson({ id: "n-2", kind: "note", pictureId: null, coachChanged: false }));
    expect(query("notebook-coach-changed-badge-n-2")).toBeNull();
  });
});
