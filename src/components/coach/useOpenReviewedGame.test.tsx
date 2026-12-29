import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, GameNote } from "@/bindings";
import type { OpenReviewedGameDeps, OpenReviewedGameResult } from "./openReviewedGame";

const mocks = vi.hoisted(() => ({
  openReviewedGame: vi.fn(),
  openGameNoteOnBoard: vi.fn(),
  openDepartureInRepertoire: vi.fn(),
  openRepertoireLink: vi.fn(),
  resolveSourceDatabase: vi.fn(),
  navigate: vi.fn(),
  notify: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
}));

vi.mock("./openReviewedGame", () => ({ openReviewedGame: mocks.openReviewedGame }));
vi.mock("./openGameNote", () => ({ openGameNoteOnBoard: mocks.openGameNoteOnBoard }));
vi.mock("./openDepartureInRepertoire", () => ({
  openDepartureInRepertoire: mocks.openDepartureInRepertoire,
}));
vi.mock("./openRepertoireLink", () => ({
  openRepertoireLink: mocks.openRepertoireLink,
  repertoireLinkKey: () => "repertoire-key",
}));
vi.mock("@/utils/coach/gameSources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/gameSources")>()),
  resolveSourceDatabase: mocks.resolveSourceDatabase,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/components/files/notifyError", () => ({
  notifyUnlessCancelled: mocks.notifyUnlessCancelled,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { useOpenReviewedGame } from "./useOpenReviewedGame";

const database = { id: "db-1" } as unknown as DatabaseHandle;
const target = { sourceId: "database:my.db3", contentId: "c".repeat(64), rowNumberHint: 7 };

let hook: ReturnType<typeof useOpenReviewedGame> | null = null;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function Probe({ resolve }: { resolve?: OpenReviewedGameDeps["resolveDatabase"] }) {
  hook = useOpenReviewedGame(resolve);
  return null;
}

async function render(
  store: ReturnType<typeof createStore>,
  resolve?: OpenReviewedGameDeps["resolveDatabase"],
) {
  await act(async () => {
    root!.render(
      <Provider store={store}>
        <Probe resolve={resolve} />
      </Provider>,
    );
  });
}

async function mount(store = createStore(), resolve?: OpenReviewedGameDeps["resolveDatabase"]) {
  container = document.createElement("div");
  root = createRoot(container);
  await render(store, resolve);
  return store;
}

/** The dependencies the hook handed to `openReviewedGame` in its `call`-th open. */
function depsOf(call = 0): OpenReviewedGameDeps {
  return mocks.openReviewedGame.mock.calls[call][1] as OpenReviewedGameDeps;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  hook = null;
});

afterEach(async () => {
  if (root) {
    await act(async () => root!.unmount());
    root = null;
  }
  container = null;
});

describe("useOpenReviewedGame (step 9)", () => {
  test("opens the target and resolves the listing at the click", async () => {
    await mount();
    mocks.resolveSourceDatabase.mockResolvedValue({
      database,
      databaseTitle: "My games",
    });
    mocks.openReviewedGame.mockImplementation(
      async (_target, deps: OpenReviewedGameDeps): Promise<OpenReviewedGameResult> => {
        await deps.resolveDatabase(target.sourceId);
        return { status: "opened", tabId: "tab-2" };
      },
    );
    expect(mocks.resolveSourceDatabase).not.toHaveBeenCalled();

    await act(async () => hook!.open(target));

    expect(mocks.openReviewedGame).toHaveBeenCalledWith(target, expect.any(Object));
    expect(mocks.resolveSourceDatabase).toHaveBeenCalledWith(
      target.sourceId,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await expect(depsOf().resolveDatabase(target.sourceId)).resolves.toEqual({
      database,
      databaseTitle: "My games",
    });
    await depsOf().navigateToBoard();
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  });

  test("a failed load is not kept: the next click loads again", async () => {
    await mount();
    const failure = new Error("listing failed");
    mocks.resolveSourceDatabase.mockRejectedValueOnce(failure).mockResolvedValueOnce(null);
    mocks.openReviewedGame.mockImplementation(
      async (_target, deps: OpenReviewedGameDeps): Promise<OpenReviewedGameResult> => {
        try {
          return (await deps.resolveDatabase(target.sourceId))
            ? { status: "declined" }
            : { status: "changed" };
        } catch (error) {
          return { status: "failed", error };
        }
      },
    );

    await act(async () => hook!.open(target));
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Coach.Games.OpenFailed", failure);

    await act(async () => hook!.open(target));
    expect(mocks.resolveSourceDatabase).toHaveBeenCalledTimes(2);
    expect(mocks.notify).toHaveBeenCalledWith({
      color: "warning",
      message: "Coach.Games.GameChanged",
    });
  });

  test("the page's resolver of its latest render is used instead of loading", async () => {
    const stale = vi.fn().mockResolvedValue(null);
    const resolve = vi.fn().mockResolvedValue({ database });
    const store = await mount(createStore(), stale);
    // The page rendered again with a resolver over its newer catalog before the click.
    await render(store, resolve);
    mocks.openReviewedGame.mockImplementation(
      async (_target, deps: OpenReviewedGameDeps): Promise<OpenReviewedGameResult> => {
        await deps.resolveDatabase(target.sourceId);
        return { status: "opened", tabId: "t" };
      },
    );
    await act(async () => hook!.open(target));
    expect(resolve).toHaveBeenCalledWith(target.sourceId);
    expect(stale).not.toHaveBeenCalled();
    expect(mocks.resolveSourceDatabase).not.toHaveBeenCalled();
  });

  test("a listed source that is not ready resolves to nothing", async () => {
    await mount();
    mocks.resolveSourceDatabase.mockResolvedValue(null);
    mocks.openReviewedGame.mockResolvedValue({ status: "opened", tabId: "t" });
    await act(async () => hook!.open(target));
    await expect(depsOf().resolveDatabase(target.sourceId)).resolves.toBeNull();
  });

  test("declined and cancelled tell nothing", async () => {
    await mount();
    for (const outcome of [{ status: "declined" }, { status: "cancelled" }]) {
      mocks.openReviewedGame.mockResolvedValueOnce(outcome);
      await act(async () => hook!.open(target));
    }
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  });

  test("a link that could mean several games says so", async () => {
    await mount();
    const told = { color: "warning", message: "Coach.Games.GameAmbiguous" };
    mocks.openReviewedGame.mockResolvedValueOnce({ status: "ambiguous" });
    await act(async () => hook!.open(target));
    expect(mocks.notify.mock.calls).toEqual([[told]]);
    mocks.openDepartureInRepertoire.mockResolvedValueOnce({ status: "ambiguous" });
    await act(async () =>
      hook!.openInRepertoire({ game: { ...target, ply: 7 }, fileName: "e4.pgn" }),
    );
    expect(mocks.notify.mock.calls).toEqual([[told], [told]]);
    mocks.openReviewedGame.mockResolvedValueOnce({ status: "ambiguous" });
    await act(async () => hook!.openResult(target));
    expect(mocks.notify).toHaveBeenCalledTimes(2);
  });

  test("open tells that the position is gone", async () => {
    await mount();
    mocks.openReviewedGame.mockResolvedValueOnce({ status: "positionMissing" });
    await act(async () => hook!.open(target));
    expect(mocks.notify.mock.calls).toEqual([
      [{ color: "warning", message: "Coach.Notebook.Card.PositionNotInGame" }],
    ]);
  });

  test("openResult toasts only a failed open", async () => {
    await mount();
    mocks.openReviewedGame.mockResolvedValueOnce({ status: "changed" });
    let changed: OpenReviewedGameResult | null = null;
    await act(async () => {
      changed = await hook!.openResult(target);
    });
    expect(changed).toEqual({ status: "changed" });
    expect(mocks.notify).not.toHaveBeenCalled();

    mocks.openReviewedGame.mockResolvedValueOnce({ status: "positionMissing" });
    let missing: OpenReviewedGameResult | null = null;
    await act(async () => {
      missing = await hook!.openResult(target);
    });
    expect(missing).toEqual({ status: "positionMissing" });
    expect(mocks.notify).not.toHaveBeenCalled();

    const error = new Error("open failed");
    mocks.openReviewedGame.mockResolvedValueOnce({ status: "failed", error });
    let failed: OpenReviewedGameResult | null = null;
    await act(async () => {
      failed = await hook!.openResult(target);
    });
    expect(failed).toEqual({ status: "failed", error });
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Coach.Games.OpenFailed", error);
  });

  test("an aborted open that settles while a newer one runs leaves the newer one's key", async () => {
    await mount();
    const first = deferred<OpenReviewedGameResult>();
    const second = deferred<OpenReviewedGameResult>();
    mocks.openReviewedGame.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    let firstOpen: Promise<void> | undefined;
    let secondOpen: Promise<void> | undefined;
    await act(async () => {
      firstOpen = hook!.open(target);
    });
    const other = { ...target, contentId: "d".repeat(64) };
    await act(async () => {
      secondOpen = hook!.open(other);
    });
    first.resolve({ status: "cancelled" });
    await act(async () => firstOpen);
    expect(hook!.openingKey).toBe(`${other.sourceId}:${other.contentId}`);
    second.resolve({ status: "opened", tabId: "t" });
    await act(async () => secondOpen);
    expect(hook!.openingKey).toBeNull();
  });

  test("a newer click aborts the running open, whose outcome then tells nothing", async () => {
    await mount();
    const first = deferred<OpenReviewedGameResult>();
    mocks.openReviewedGame
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ status: "opened", tabId: "t" });
    let firstOpen: Promise<void> | undefined;
    await act(async () => {
      firstOpen = hook!.open(target);
    });
    expect(hook!.openingKey).toBe(`${target.sourceId}:${target.contentId}`);
    const other = { ...target, contentId: "d".repeat(64) };
    await act(async () => hook!.open(other));
    expect(depsOf(0).signal?.aborted).toBe(true);
    expect(depsOf(1).signal?.aborted).toBe(false);
    first.resolve({ status: "changed" });
    await act(async () => firstOpen);
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(hook!.openingKey).toBeNull();
  });

  test("unmounting aborts the running open", async () => {
    await mount();
    const pending = deferred<OpenReviewedGameResult>();
    mocks.openReviewedGame.mockReturnValueOnce(pending.promise);
    await act(async () => {
      void hook!.open(target);
    });
    await act(async () => root!.unmount());
    root = null;
    expect(depsOf().signal?.aborted).toBe(true);
    pending.resolve({ status: "failed", error: new Error("late") });
    await act(async () => pending.promise);
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  });

  test("openNote uses the note analysis key and GameNote OpenFailed toast", async () => {
    await mount();
    const note = { analysisKey: "a".repeat(64) } as GameNote;
    const takeaway = { id: "tk-1", movesBefore: 0 } as GameNote["takeaways"][number];
    mocks.openGameNoteOnBoard.mockResolvedValue(undefined);
    await act(async () => hook!.openNote(note, takeaway));
    expect(mocks.openGameNoteOnBoard).toHaveBeenCalledWith(
      note,
      takeaway,
      expect.objectContaining({ addRecentFile: expect.any(Function) }),
    );
    expect(mocks.openReviewedGame).not.toHaveBeenCalled();
    const openDeps = mocks.openGameNoteOnBoard.mock.calls[0][2] as {
      notifyOpenFailed: (error: unknown) => void;
    };
    const error = new Error("nav");
    openDeps.notifyOpenFailed(error);
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith(
      "Coach.Notebook.GameNote.OpenFailed",
      error,
    );
  });
});

describe("useOpenReviewedGame: Show in repertoire (sheet row 58)", () => {
  const departure = { game: { ...target, ply: 7 }, fileName: "e4.pgn" };

  test("opens the repertoire with the open's shared dependencies and tells nothing on success", async () => {
    const resolve = vi.fn().mockResolvedValue({ database });
    const store = await mount(createStore(), resolve);
    mocks.openDepartureInRepertoire.mockResolvedValue({ status: "opened", tabId: "tab-rep" });

    await act(async () => hook!.openInRepertoire(departure));

    expect(mocks.openDepartureInRepertoire).toHaveBeenCalledWith(departure, expect.any(Object));
    const deps = mocks.openDepartureInRepertoire.mock.calls[0][1];
    expect(deps.store).toBe(store);
    await deps.resolveDatabase(target.sourceId);
    expect(resolve).toHaveBeenCalledWith(target.sourceId);
    await deps.navigateToBoard();
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
    expect(mocks.openReviewedGame).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  });

  test("a position the repertoire no longer has is told, and a partly read repertoire says so", async () => {
    await mount();
    mocks.openDepartureInRepertoire.mockResolvedValueOnce({
      status: "not-in-repertoire",
      partial: false,
    });
    await act(async () => hook!.openInRepertoire(departure));
    expect(mocks.notify).toHaveBeenLastCalledWith({
      color: "warning",
      message: "Coach.Insights.RepertoirePositionGone",
    });

    mocks.openDepartureInRepertoire.mockResolvedValueOnce({
      status: "not-in-repertoire",
      partial: true,
    });
    await act(async () => hook!.openInRepertoire(departure));
    expect(mocks.notify).toHaveBeenLastCalledWith({
      color: "warning",
      message: "Board.Analysis.Report.RepertoireIncomplete",
    });
  });

  test("a repertoire link's place that cannot be opened is told, each reason in its words", async () => {
    const link = { fileKey: "f1", fileName: "Dutch", chapter: null };
    const store = await mount();
    for (const [status, message] of [
      ["gone", "PersonalCoach.RepertoireLink.Gone"],
      ["ambiguous", "PersonalCoach.RepertoireLink.Ambiguous"],
      ["incomplete", "Board.Analysis.Report.RepertoireIncomplete"],
    ]) {
      mocks.openRepertoireLink.mockResolvedValueOnce({ status });
      await act(async () => hook!.openLinkedRepertoire(link));
      expect(mocks.notify).toHaveBeenLastCalledWith({ color: "warning", message });
    }
    expect(mocks.openRepertoireLink).toHaveBeenLastCalledWith(
      link,
      expect.objectContaining({ store }),
    );

    mocks.notify.mockClear();
    for (const status of ["opened", "declined", "cancelled"]) {
      mocks.openRepertoireLink.mockResolvedValueOnce({ status });
      await act(async () => hook!.openLinkedRepertoire(link));
    }
    expect(mocks.notify).not.toHaveBeenCalled();

    const error = new Error("unreadable");
    mocks.openRepertoireLink.mockResolvedValueOnce({ status: "failed", error });
    await act(async () => hook!.openLinkedRepertoire(link));
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith(
      "PersonalCoach.RepertoireLink.Failed",
      error,
    );
  });

  test("a failed or changed open is told like a game open", async () => {
    await mount();
    const failure = new Error("unreadable");
    mocks.openDepartureInRepertoire.mockResolvedValueOnce({ status: "failed", error: failure });
    await act(async () => hook!.openInRepertoire(departure));
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Coach.Games.OpenFailed", failure);

    mocks.openDepartureInRepertoire.mockResolvedValueOnce({ status: "changed" });
    await act(async () => hook!.openInRepertoire(departure));
    expect(mocks.notify).toHaveBeenCalledWith({
      color: "warning",
      message: "Coach.Games.GameChanged",
    });
  });

  test("an open that throws is told, and the row is free again", async () => {
    await mount();
    const failure = new Error("unexpected");
    mocks.openDepartureInRepertoire.mockRejectedValue(failure);
    await act(async () => hook!.openInRepertoire(departure));
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Coach.Games.OpenFailed", failure);
    expect(hook!.openingKey).toBeNull();
  });

  test("an aborted open that then throws tells nothing", async () => {
    await mount();
    const pending = deferred<never>();
    let reject!: (error: unknown) => void;
    mocks.openDepartureInRepertoire.mockReturnValueOnce(
      new Promise((_, r) => {
        reject = r;
      }),
    );
    mocks.openReviewedGame.mockReturnValue(pending.promise);
    let running!: Promise<void>;
    await act(async () => {
      running = hook!.openInRepertoire(departure);
    });
    // A game open starts and aborts the repertoire open, which then fails.
    await act(async () => {
      void hook!.open(target);
    });
    await act(async () => {
      reject(new Error("late failure"));
      await running;
    });
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  });

  test("marks the game being read while the repertoire opens, and a game open aborts it", async () => {
    await mount();
    const pending = deferred<{ status: "opened"; tabId: string }>();
    mocks.openDepartureInRepertoire.mockReturnValue(pending.promise);
    mocks.openReviewedGame.mockResolvedValue({ status: "opened", tabId: "tab-game" });

    let running!: Promise<void>;
    await act(async () => {
      running = hook!.openInRepertoire(departure);
    });
    expect(hook!.openingKey).toBe(`${target.sourceId}:${target.contentId}`);
    const signal = mocks.openDepartureInRepertoire.mock.calls[0][1].signal as AbortSignal;

    await act(async () => hook!.open(target));
    expect(signal.aborted).toBe(true);
    await act(async () => {
      pending.resolve({ status: "opened", tabId: "tab-rep" });
      await running;
    });
    expect(hook!.openingKey).toBeNull();
  });
});

describe("useOpenReviewedGame: background opens", () => {
  test("run side by side and outlive the panel; only a click is aborted", async () => {
    await mount();
    const link = { fileKey: "f1", fileName: "Dutch", chapter: null };
    const pending = deferred<{ status: "gone" }>();
    mocks.openRepertoireLink.mockReturnValue(pending.promise);
    mocks.openReviewedGame.mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      void hook!.openLinkedRepertoire(link, { background: true });
      void hook!.openLinkedRepertoire(link, { background: true });
    });
    expect(hook!.openingKey).toBeNull();
    await act(async () => void hook!.open(target));
    expect(hook!.openingKey).not.toBeNull();
    const signals = mocks.openRepertoireLink.mock.calls.map(([, deps]) => {
      expect(deps.background).toBe(true);
      return deps.signal as AbortSignal;
    });
    expect(depsOf().background).toBe(false);

    await act(async () => root!.unmount());
    root = null;
    expect(depsOf().signal?.aborted).toBe(true);
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false]);
    pending.resolve({ status: "gone" });
    await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledTimes(2));
  });
});
