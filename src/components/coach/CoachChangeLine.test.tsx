import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CoachChangeRecord } from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  notebookUndoCoachChange: vi.fn(),
  notebookUndoCoachTurn: vi.fn(),
  lookup: { kind: "list", databases: [] } as { kind: string; databases?: unknown[] },
  reviewSources: [
    { sourceId: "database:games.db3", database: { id: { id: "games-db" }, kind: "database" } },
  ],
}));

// An undo restores the Coach's game comments in the Library's sources as they are when it runs.
vi.mock("@/utils/coach/lookupDatabases", () => ({
  loadTurnDatabases: vi.fn(async () => ({
    lookup: mocks.lookup,
    reviewSources: mocks.reviewSources,
  })),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en-US" },
  }),
}));

// The lesson dialog's picture part links to the AI settings through the tab commands.
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: vi.fn() }),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    notebookUndoCoachChange: mocks.notebookUndoCoachChange,
    notebookUndoCoachTurn: mocks.notebookUndoCoachTurn,
  },
}));

const { CoachChangeLine, CoachUndoAll } = await import("./CoachChangeLine");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

function makeChange(overrides: Partial<CoachChangeRecord> = {}): CoachChangeRecord {
  return {
    entryDate: null,
    id: "chg-1",
    changedAt: 1732876800000,
    turnId: "turn-1",
    action: "written",
    entryId: "entry-1",
    entryKind: "coachNote",
    entryTitle: "Plays 15+10 rapid",
    undone: false,
    canUndo: true,
    ...overrides,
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

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

describe("CoachChangeLine", () => {
  test("renders action labels, title, optional timestamp and Open slot", async () => {
    const onOpen = vi.fn();
    for (const [action, key] of [
      ["written", "Coach.Notebook.Changes.Action.Written"],
      ["changed", "Coach.Notebook.Changes.Action.Changed"],
      ["archived", "Coach.Notebook.Changes.Action.Archived"],
      ["focused", "Coach.Notebook.Changes.Action.Focused"],
      ["unfocused", "Coach.Notebook.Changes.Action.Unfocused"],
      ["restored", "Coach.Notebook.Changes.Action.Restored"],
    ] as const) {
      const change = makeChange({ id: `chg-${action}`, action, entryTitle: `Title ${action}` });
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <CoachChangeLine change={change} timestamp="Nov 29, 2026" onOpen={onOpen} />
          </MantineProvider>,
        );
      });
      const line = host.querySelector(`[data-testid="coach-change-line-${change.id}"]`)!;
      expect(line.textContent).toContain(key);
      expect(line.textContent).toContain(`Title ${action}`);
      expect(line.textContent).toContain("Nov 29, 2026");

      const openBtn = host.querySelector(
        `[data-testid="coach-change-open-${change.id}"]`,
      ) as HTMLButtonElement;
      expect(openBtn).not.toBeNull();
      await act(async () => {
        openBtn.click();
      });
      expect(onOpen).toHaveBeenCalledWith(change);
    }
  });

  test("a change of the chess background is named by its translated label (step 19, E)", async () => {
    await act(async () => {
      root.render(
        <MantineProvider>
          <CoachChangeLine
            change={makeChange({
              action: "changed",
              entryKind: "profile",
              entryId: "background",
              entryTitle: "Chess background",
            })}
          />
        </MantineProvider>,
      );
    });
    expect(host.textContent).toContain("Coach.Profile.Field.Background");
    expect(host.textContent).not.toContain("Chess background");
  });

  test.each([
    { entryKind: "material" as const, label: "Coach.Notebook.Changes.Kind.Material" },
    { entryKind: "lesson" as const, label: "Coach.Notebook.Kind.Lesson" },
    { entryKind: "gameNote" as const, label: "Coach.Notebook.Changes.Kind.GameNote" },
    { entryKind: "gameComment" as const, label: "Coach.Notebook.Changes.Kind.GameComment" },
    { entryKind: "plan" as const, label: "Coach.Notebook.Changes.Kind.Plan" },
    { entryKind: "task" as const, label: "Coach.Notebook.Changes.Kind.Task" },
    { entryKind: "event" as const, label: "Coach.Notebook.Changes.Kind.Event" },
    { entryKind: "sessionNote" as const, label: "Coach.Notebook.Changes.Kind.SessionNote" },
    { entryKind: "review" as const, label: "Coach.Notebook.Changes.Kind.Review" },
    { entryKind: "procedure" as const, label: "Coach.Notebook.Kind.Procedure" },
    { entryKind: "mistakeKind" as const, label: "Coach.Notebook.Changes.Kind.MistakeKind" },
    { entryKind: "puzzleNote" as const, label: "Coach.Notebook.Changes.Kind.PuzzleNote" },
    { entryKind: "keptMove" as const, label: "Coach.Notebook.Changes.Kind.KeptMove" },
    { entryKind: "game" as const, label: "Coach.Notebook.Changes.Kind.Game" },
    { entryKind: "repertoire" as const, label: "Coach.Notebook.Changes.Kind.Repertoire" },
    { entryKind: "folder" as const, label: "Library.Folder" },
  ])(
    "a $entryKind change names its kind beside its title (step 21)",
    async ({ entryKind, label }) => {
      const change = makeChange({
        id: `chg-${entryKind}`,
        entryKind,
        entryTitle: "Michel's notes",
      });
      await act(async () => {
        root.render(
          <MantineProvider>
            <CoachChangeLine change={change} />
          </MantineProvider>,
        );
      });
      expect(
        host.querySelector(`[data-testid="coach-change-kind-chg-${entryKind}"]`)?.textContent,
      ).toBe(label);
      expect(host.textContent).toContain("Michel's notes");
    },
  );

  test("a deleted training item reads as deleted and can be opened and undone (area 3)", async () => {
    const onOpen = vi.fn();
    const change = makeChange({
      id: "chg-del",
      action: "deleted",
      entryKind: "event",
      entryDate: "2026-12-16",
      entryTitle: "Club evening",
    });
    await act(async () => {
      root.render(
        <MantineProvider>
          <CoachChangeLine change={change} onOpen={onOpen} />
        </MantineProvider>,
      );
    });
    expect(host.textContent).toContain("Coach.Notebook.Changes.Action.Deleted");
    expect(host.querySelector('[data-testid="coach-change-undo-chg-del"]')).not.toBeNull();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-testid="coach-change-open-chg-del"]')!.click(),
    );
    expect(onOpen).toHaveBeenCalledWith(change);
  });

  test.each([
    { entryKind: "principle" as const, undone: false, opens: false },
    { entryKind: "gameNote" as const, undone: false, opens: false },
    { entryKind: "material" as const, undone: false, opens: false },
    { entryKind: "material" as const, undone: true, opens: true },
    { entryKind: "task" as const, undone: false, opens: true },
    { entryKind: "sessionNote" as const, undone: false, opens: true },
    { entryKind: "mistakeKind" as const, undone: false, opens: true },
  ])(
    "a deleted $entryKind (undone: $undone) offers Open: $opens",
    async ({ entryKind, undone, opens }) => {
      const change = makeChange({ id: "chg-gone", action: "deleted", entryKind, undone });
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <CoachChangeLine change={change} onOpen={vi.fn()} />
          </MantineProvider>,
        );
      });
      const open = host.querySelector('[data-testid="coach-change-open-chg-gone"]');
      expect(open !== null).toBe(opens);
    },
  );

  test.each([
    { entryKind: "gameComment" as const },
    { entryKind: "game" as const },
    { entryKind: "repertoire" as const },
    { entryKind: "folder" as const },
    { entryKind: "puzzleNote" as const },
    { entryKind: "keptMove" as const },
  ])("a $entryKind change offers Undo but no Open button (area 2)", async ({ entryKind }) => {
    const change = makeChange({ id: "chg-game", entryKind });
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={change} onOpen={vi.fn()} />
        </MantineProvider>,
      );
    });
    expect(host.querySelector('[data-testid="coach-change-open-chg-game"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-change-undo-chg-game"]')).not.toBeNull();
  });

  test("without a Library listing a game comment's undo fails and can be tried again; a note's undo runs", async () => {
    mocks.lookup = { kind: "unavailable" };
    try {
      const game = makeChange({ id: "chg-game", entryKind: "gameComment" });
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <CoachChangeLine change={game} />
          </MantineProvider>,
        );
      });
      await act(async () => {
        (
          host.querySelector('[data-testid="coach-change-undo-chg-game"]') as HTMLButtonElement
        ).click();
      });
      expect(mocks.notebookUndoCoachChange).not.toHaveBeenCalled();
      expect(host.textContent).toContain("Coach.Notebook.Error.GameNotRestored");
      expect(host.querySelector('[data-testid="coach-change-undo-chg-game"]')).not.toBeNull();

      mocks.notebookUndoCoachChange.mockResolvedValueOnce(null);
      const note = makeChange({ id: "chg-note" });
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <CoachChangeLine change={note} />
          </MantineProvider>,
        );
      });
      await act(async () => {
        (
          host.querySelector('[data-testid="coach-change-undo-chg-note"]') as HTMLButtonElement
        ).click();
      });
      expect(mocks.notebookUndoCoachChange).toHaveBeenCalledWith("chg-note", mocks.reviewSources);
    } finally {
      mocks.lookup = { kind: "list", databases: [] };
    }
  });

  test("disables Undo while running and transitions to undone on success", async () => {
    const pending = deferred<null>();
    mocks.notebookUndoCoachChange.mockReturnValueOnce(pending.promise);
    const onUndone = vi.fn();
    const change = makeChange();

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={change} onUndone={onUndone} />
        </MantineProvider>,
      );
    });

    const undoBtn = host.querySelector(
      '[data-testid="coach-change-undo-chg-1"]',
    ) as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(false);

    await act(async () => {
      undoBtn.click();
    });
    expect(mocks.notebookUndoCoachChange).toHaveBeenCalledWith("chg-1", mocks.reviewSources);
    expect(undoBtn.disabled).toBe(true);

    await act(async () => {
      pending.resolve(null);
      await pending.promise;
    });

    expect(onUndone).toHaveBeenCalledWith(change);
    expect(host.querySelector('[data-testid="coach-change-undo-chg-1"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-change-status-chg-1"]')?.textContent).toBe(
      "Coach.Notebook.Changes.Undone",
    );
  });

  test("shows refused reason for invalidInput and notFound, failed text for storage, and nothing for cancelled", async () => {
    // invalidInput -> changed in the meantime
    mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("invalidInput"));
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={makeChange({ id: "chg-inv" })} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-inv"]') as HTMLButtonElement
      ).click();
    });
    expect(host.querySelector('[data-testid="coach-change-status-chg-inv"]')?.textContent).toBe(
      "Coach.Notebook.Changes.RefusedChanged",
    );
    expect(host.querySelector('[data-testid="coach-change-undo-chg-inv"]')).toBeNull();

    // notFound -> nothing left to undo
    mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("notFound"));
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={makeChange({ id: "chg-nf" })} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      (host.querySelector('[data-testid="coach-change-undo-chg-nf"]') as HTMLButtonElement).click();
    });
    expect(host.querySelector('[data-testid="coach-change-status-chg-nf"]')?.textContent).toBe(
      "Coach.Notebook.Changes.RefusedNotFound",
    );
    expect(host.querySelector('[data-testid="coach-change-undo-chg-nf"]')).toBeNull();

    // storage -> failed error message, Undo button remains available for retry
    mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={makeChange({ id: "chg-fail" })} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-fail"]') as HTMLButtonElement
      ).click();
    });
    expect(host.querySelector('[data-testid="coach-change-status-chg-fail"]')?.textContent).toBe(
      "Coach.Notebook.Error.Storage",
    );
    expect(host.querySelector('[data-testid="coach-change-undo-chg-fail"]')).not.toBeNull();

    // cancelled -> shows nothing, returns to idle
    mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={makeChange({ id: "chg-can" })} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-can"]') as HTMLButtonElement
      ).click();
    });
    expect(host.querySelector('[data-testid="coach-change-status-chg-can"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-change-undo-chg-can"]')).not.toBeNull();
  });

  test("a late undo answer still reaches the host after the line is replaced or unmounted, and shows on no other line", async () => {
    const pending = deferred<null>();
    mocks.notebookUndoCoachChange.mockReturnValueOnce(pending.promise);
    const onUndone = vi.fn();

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={makeChange({ id: "chg-old" })} onUndone={onUndone} />
        </MantineProvider>,
      );
    });

    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-old"]') as HTMLButtonElement
      ).click();
    });

    // Replace with a different change before the first undo settles.
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={makeChange({ id: "chg-new" })} onUndone={onUndone} />
        </MantineProvider>,
      );
    });

    await act(async () => {
      pending.resolve(null);
      await pending.promise;
    });

    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="coach-change-status-chg-new"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-change-undo-chg-new"]')).not.toBeNull();

    // An unmounted line reports it too: the host's lists must not keep the change as not undone.
    const pending2 = deferred<null>();
    mocks.notebookUndoCoachChange.mockReturnValueOnce(pending2.promise);
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-new"]') as HTMLButtonElement
      ).click();
    });
    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      pending2.resolve(null);
      await pending2.promise;
    });
    expect(onUndone).toHaveBeenCalledTimes(2);
  });

  test("a record read again ends a failed state, and leaves an undo that is running its answer", async () => {
    // 1) Failed state clears when host reloads same id with canUndo: false.
    mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("storage"));
    const base = makeChange({ id: "chg-same", canUndo: true, undone: false });
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={base} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-same"]') as HTMLButtonElement
      ).click();
    });
    expect(host.querySelector('[data-testid="coach-change-status-chg-same"]')?.textContent).toBe(
      "Coach.Notebook.Error.Storage",
    );

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={{ ...base, canUndo: false }} />
        </MantineProvider>,
      );
    });
    expect(host.querySelector('[data-testid="coach-change-status-chg-same"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-change-undo-chg-same"]')).toBeNull();

    // 2) Failed state clears when undone toggles for the same id (observable once undone returns false).
    mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={base} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-same"]') as HTMLButtonElement
      ).click();
    });
    expect(host.querySelector('[data-testid="coach-change-status-chg-same"]')?.textContent).toBe(
      "Coach.Notebook.Error.Storage",
    );

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={{ ...base, undone: true }} />
        </MantineProvider>,
      );
    });
    expect(host.querySelector('[data-testid="coach-change-status-chg-same"]')?.textContent).toBe(
      "Coach.Notebook.Changes.Undone",
    );

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={{ ...base, undone: false }} />
        </MantineProvider>,
      );
    });
    expect(host.querySelector('[data-testid="coach-change-status-chg-same"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-change-undo-chg-same"]')).not.toBeNull();

    // 3) An undo that answers after its record was read again still counts.
    const pending = deferred<null>();
    const onUndone = vi.fn();
    mocks.notebookUndoCoachChange.mockReturnValueOnce(pending.promise);
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={base} onUndone={onUndone} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      (
        host.querySelector('[data-testid="coach-change-undo-chg-same"]') as HTMLButtonElement
      ).click();
    });

    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={{ ...base, canUndo: false }} onUndone={onUndone} />
        </MantineProvider>,
      );
    });
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachChangeLine change={base} onUndone={onUndone} />
        </MantineProvider>,
      );
    });

    // Still running: the records read meanwhile do not offer it a second time.
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="coach-change-undo-chg-same"]')?.disabled,
    ).toBe(true);

    await act(async () => {
      pending.resolve(null);
      await pending.promise;
    });
    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="coach-change-status-chg-same"]')?.textContent).toBe(
      "Coach.Notebook.Changes.Undone",
    );
    expect(host.querySelector('[data-testid="coach-change-undo-chg-same"]')).toBeNull();
  });

  test.each(["gameComment", "note"] as const)(
    "a refused undo of a %s is offered again once the host has read the change again",
    async (entryKind) => {
      const change = makeChange({ id: "chg-older", entryKind });
      const show = (record: CoachChangeRecord) =>
        act(async () => {
          root.render(
            <MantineProvider env="test">
              <CoachChangeLine change={record} />
            </MantineProvider>,
          );
        });
      const undoButton = () =>
        host.querySelector<HTMLButtonElement>('[data-testid="coach-change-undo-chg-older"]');
      mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("invalidInput"));
      await show(change);
      await act(async () => undoButton()!.click());
      // The same record shown again changes nothing.
      await show(change);
      expect(undoButton()).toBeNull();

      await show({ ...change });
      expect(undoButton()).not.toBeNull();
      expect(host.querySelector('[data-testid="coach-change-status-chg-older"]')).toBeNull();
    },
  );

  test.each(["damaged", "tooNew", "unavailable"] as const)(
    "escalates fatal store error %s via onStoreFatal",
    async (fatalCode) => {
      const onStoreFatal = vi.fn();
      mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError(fatalCode));
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <CoachChangeLine
              change={makeChange({ id: `chg-${fatalCode}` })}
              onStoreFatal={onStoreFatal}
            />
          </MantineProvider>,
        );
      });
      await act(async () => {
        (
          host.querySelector(
            `[data-testid="coach-change-undo-chg-${fatalCode}"]`,
          ) as HTMLButtonElement
        ).click();
      });
      expect(onStoreFatal).toHaveBeenCalledWith(fatalCode);
    },
  );
});

describe("CoachUndoAll", () => {
  const twoUndoable = [
    makeChange({ id: "chg-a", entryKind: "gameNote" }),
    makeChange({ id: "chg-b", entryKind: "gameNote" }),
  ];

  async function renderUndoAll(changes: CoachChangeRecord[], onUndone = vi.fn()) {
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <CoachUndoAll turnId="turn-1" changes={changes} onUndone={onUndone} />
        </MantineProvider>,
      );
    });
    return { onUndone };
  }

  function clickUndoAll() {
    return act(async () => {
      (
        host.querySelector('[data-testid="coach-changes-undo-all-button"]') as HTMLButtonElement
      ).click();
    });
  }

  test("shows only while two or more changes can be undone", async () => {
    await renderUndoAll([twoUndoable[0], makeChange({ id: "chg-x", canUndo: false })]);
    expect(host.querySelector('[data-testid="coach-changes-undo-all"]')).toBeNull();
    await renderUndoAll(twoUndoable);
    expect(host.querySelector('[data-testid="coach-changes-undo-all-button"]')?.textContent).toBe(
      "Coach.Notebook.Changes.Action.UndoAll",
    );
  });

  test("undoes the turn, reports skipped changes, and lets the host reload", async () => {
    mocks.notebookUndoCoachTurn.mockResolvedValueOnce({ undone: 1, skipped: 1, failed: 0 });
    const { onUndone } = await renderUndoAll(twoUndoable);
    await clickUndoAll();
    expect(mocks.notebookUndoCoachTurn).toHaveBeenCalledWith("turn-1", mocks.reviewSources);
    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="coach-changes-undo-all-skipped"]')?.textContent).toBe(
      "Coach.Notebook.Changes.UndoAllSkipped",
    );
    expect(host.querySelector('[data-testid="coach-changes-undo-all-games-failed"]')).toBeNull();
  });

  test("games that could not be written back are named apart from skipped changes", async () => {
    mocks.notebookUndoCoachTurn.mockResolvedValueOnce({ undone: 1, skipped: 0, failed: 1 });
    const { onUndone } = await renderUndoAll(twoUndoable);
    await clickUndoAll();
    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="coach-changes-undo-all-skipped"]')).toBeNull();
    expect(
      host.querySelector('[data-testid="coach-changes-undo-all-games-failed"]')?.textContent,
    ).toBe("Coach.Notebook.Changes.UndoAllGamesFailed");
  });

  test("a failed undo shows its typed error and still reloads: games may have been restored", async () => {
    mocks.notebookUndoCoachTurn.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    const { onUndone } = await renderUndoAll(twoUndoable);
    await clickUndoAll();
    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="coach-changes-undo-all-failed"]')).not.toBeNull();
  });

  test("after a full undo nothing is left to show", async () => {
    mocks.notebookUndoCoachTurn.mockResolvedValueOnce({ undone: 2, skipped: 0, failed: 0 });
    const onUndone = vi.fn();
    await renderUndoAll(twoUndoable, onUndone);
    await clickUndoAll();
    await renderUndoAll(
      twoUndoable.map((change) => ({ ...change, undone: true, canUndo: false })),
      onUndone,
    );
    expect(host.querySelector('[data-testid="coach-changes-undo-all"]')).toBeNull();
  });

  test.each(["answer", "failure"])(
    "an earlier turn's %s reaches the host and is not shown under the next turn",
    async (outcome) => {
      const pending = deferred<{ undone: number; skipped: number; failed: number }>();
      mocks.notebookUndoCoachTurn.mockReturnValueOnce(pending.promise);
      const onUndone = vi.fn();
      await renderUndoAll(twoUndoable, onUndone);
      await clickUndoAll();
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <CoachUndoAll turnId="turn-2" changes={twoUndoable} onUndone={onUndone} />
          </MantineProvider>,
        );
      });
      await act(async () => {
        if (outcome === "answer") pending.resolve({ undone: 1, skipped: 1, failed: 0 });
        else pending.reject(new NotebookCommandError("damaged"));
      });
      expect(onUndone).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[data-testid="coach-changes-undo-all-skipped"]')).toBeNull();
      expect(host.querySelector('[data-testid="coach-changes-undo-all-failed"]')).toBeNull();
      expect(
        (host.querySelector('[data-testid="coach-changes-undo-all-button"]') as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    },
  );

  test("a cancelled undo returns to the button without a message and reloads", async () => {
    mocks.notebookUndoCoachTurn.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    const { onUndone } = await renderUndoAll(twoUndoable);
    await clickUndoAll();
    expect(onUndone).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="coach-changes-undo-all-failed"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-changes-undo-all-button"]')).not.toBeNull();
  });
});
