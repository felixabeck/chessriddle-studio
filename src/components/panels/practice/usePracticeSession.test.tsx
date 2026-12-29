import { Provider, createStore } from "jotai";
import { createEmptyCard } from "ts-fsrs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { buildFromTree } from "@/components/files/opening";
import {
  activeTabAtom,
  evalOpenFamily,
  invisibleFamily,
  practiceGradingAtom,
  practiceMoveControllerFamily,
  practiceNewPerSessionAtom,
  practiceCompletedSummaryFamily,
  practiceRunRequestFamily,
  practiceRunSummaryFamily,
  practiceSegmentProgressAtom,
  practiceSessionEndAtom,
  practiceStateFamily,
  showCommentsFamily,
  tabsAtom,
} from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { defaultTree, getBoardState, getNodeAtPath } from "@/utils/treeReducer";
import type { Position } from "@/utils/practicePosition";
import { partCardKeys } from "@/utils/repertoireCounts";
import * as sound from "@/utils/sound";
import { PRACTICE_REPLAY_STEP_MS } from "./session";
import type { UseDeckSyncResult } from "./useDeckSync";
import { usePracticeSession } from "./usePracticeSession";

const recording = vi.hoisted(() => ({
  append: vi.fn(),
  end: vi.fn(),
  settled: vi.fn(),
  auto: vi.fn(),
  /** The flush each session's owner handed over, by session id. */
  pending: new Map<string, () => void>(),
}));
vi.mock("@/utils/coach/practiceSessionRecorder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/practiceSessionRecorder")>()),
  practiceSessionRecorder: {
    append: recording.append,
    // As the recorder does: the owner's open card goes before the end.
    end: (id: string) => {
      const flush = recording.pending.get(id);
      recording.pending.delete(id);
      flush?.();
      recording.end(id);
    },
    settled: recording.settled,
    holdPending: (id: string, flush: () => void) => {
      recording.pending.set(id, flush);
      return () => {
        if (recording.pending.get(id) === flush) recording.pending.delete(id);
      };
    },
  },
}));
vi.mock("@/utils/coach/practiceFeedback", () => ({
  autoBoardPracticeFeedback: recording.auto,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let mounted = false;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-21T12:00:00Z"));
  sessionStorage.clear();
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mounted = true;
});

afterEach(async () => {
  if (mounted) {
    mounted = false;
    await act(async () => root.unmount());
  }
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  sessionStorage.clear();
  localStorage.clear();
});

async function mountSession(options?: {
  syncedWithTreeAndScope?: boolean;
  deckStatus?: "ready" | "write-pending" | "write-blocked";
  /** Adds to the tree after 1. e4 e5 2. Nf3 Nc6 3. Bb5 is played; the cursor returns to the start. */
  extend?: (tree: TreeStore) => void;
  /** Chooses the deck from all cards of the tree; by default only the deepest card, due. */
  positions?: (cards: Position[]) => Position[];
  /** The repertoire's side; White by default. */
  orientation?: "white" | "black";
}) {
  const orientation = options?.orientation ?? "white";
  const tree = createTreeStore(undefined, defaultTree());
  tree.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] });
  tree.getState().setHeaders({ ...tree.getState().headers, orientation, start: [] });
  options?.extend?.(tree);
  tree.getState().goToMove([]);

  // Keep only the deeper card (after 1. e4 e5 2. Nf3 Nc6) so replay takes multiple timed steps.
  const allCards = buildFromTree(tree.getState().root, orientation, []);
  // A test that marks 3. Bb5 as a mistake has no such card and chooses its own deck.
  const deepCard = allCards.find(({ answer }) => answer === "Bb5");
  if (deepCard) deepCard.card = { ...deepCard.card, reps: 1, due: new Date(Date.now() - 1_000) };

  let deck: UseDeckSyncResult["deck"] = {
    status: options?.deckStatus ?? "ready",
    positions: options?.positions ? options.positions(allCards) : deepCard ? [deepCard] : [],
    revision: 1,
    generation: 0,
    epoch: "no-map",
    unappliedReviews: 0,
    orphansAcknowledged: true,
  };
  const setDeck = vi.fn() as unknown as UseDeckSyncResult["setDeck"];
  const clearSyncMessageTimer = vi.fn();

  const atoms = createStore();
  const tabId = crypto.randomUUID();
  atoms.set(tabsAtom, []);
  atoms.set(activeTabAtom, tabId);
  atoms.set(practiceGradingAtom, "auto");
  atoms.set(practiceNewPerSessionAtom, 10);

  let deckIdentity = { file: "file-a", game: 0 };
  let latest!: ReturnType<typeof usePracticeSession>;
  function Harness({ store }: { store: TreeStore }) {
    const treeRoot = useStore(store, (s) => s.root);
    const headers = useStore(store, (s) => s.headers);
    const currentFen = useStore(store, (s) => s.currentNode().fen);
    latest = usePracticeSession({
      store,
      root: treeRoot,
      headers,
      currentFen,
      deck,
      setDeck,
      deckIdentity,
      currentTabId: tabId,
      currentTabTreeKey: "tree-a",
      clearSyncMessageTimer,
      syncedWithTreeAndScope: options?.syncedWithTreeAndScope ?? false,
      fileName: "Ruy Lopez.pgn",
    });
    return null;
  }

  /** Mounts the hook, or unmounts it as leaving the Practice strip tab does. */
  async function renderTab(shown: boolean) {
    await act(async () =>
      root.render(
        <Provider store={atoms}>
          <WorkspaceTabScope tabId={tabId}>
            <TreeStateContext.Provider value={tree}>
              {shown && <Harness store={tree} />}
            </TreeStateContext.Provider>
          </WorkspaceTabScope>
        </Provider>,
      ),
    );
  }

  await renderTab(true);

  return {
    tree,
    atoms,
    tabId,
    deck,
    setDeck,
    clearSyncMessageTimer,
    getLatest: () => latest,
    renderTab,
    /** The tab goes to another chapter, of its own file or another one. */
    async showChapter(game: number, file = "file-a") {
      deckIdentity = { file, game };
      await renderTab(true);
    },
    /** A new deck snapshot, as a rating written by `setDeck` produces. */
    async replaceDeck(positions: Position[]) {
      deck = { ...deck, positions, revision: deck.revision + 1 };
      await renderTab(true);
    },
    /** The deck's write state changes, as a refused write reports. */
    async setDeckStatus(status: UseDeckSyncResult["deck"]["status"]) {
      deck = { ...deck, status };
      await renderTab(true);
    },
  };
}

test("a scheduled replay timer superseded by endPracticeSession never fires its callback", async () => {
  const { tree, atoms, tabId, getLatest } = await mountSession();

  const capturedReplayCallbacks: (() => void)[] = [];
  const realSetTimeout = globalThis.setTimeout;
  const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    handler: TimerHandler,
    timeout?: number,
    ...args: unknown[]
  ) => {
    if (typeof handler === "function" && timeout === PRACTICE_REPLAY_STEP_MS) {
      capturedReplayCallbacks.push(handler as () => void);
    }
    return realSetTimeout(handler, timeout, ...args);
  }) as typeof setTimeout);

  try {
    await act(async () => {
      getLatest().startPractice();
    });
    expect(getLatest().practiceState.phase).toBe("replaying");
    expect(capturedReplayCallbacks).toHaveLength(1);
    const staleCallback = capturedReplayCallbacks[0];

    await act(async () => {
      getLatest().endPracticeSession();
    });
    expect(getLatest().practiceState.phase).toBe("idle");
    expect(tree.getState().position).toEqual([]);

    // Invoking the stale timer wrapper directly exercises the idle guard even if clearTimeout raced.
    await act(async () => {
      staleCallback();
    });
    expect(getLatest().practiceState.phase).toBe("idle");
    expect(atoms.get(practiceStateFamily(tabId)).phase).toBe("idle");
    expect(tree.getState().position).toEqual([]);

    // Starting a fresh session bumps the token; invoking the token-1 callback must also be ignored.
    await act(async () => {
      getLatest().startPractice();
    });
    expect(getLatest().practiceState.phase).toBe("replaying");
    expect(tree.getState().position).toEqual([]);

    await act(async () => {
      staleCallback();
    });
    expect(tree.getState().position).toEqual([]);
  } finally {
    setTimeoutSpy.mockRestore();
  }
});

test("unmount clears pending timers and ends the session", async () => {
  const { atoms, tabId, clearSyncMessageTimer, getLatest } = await mountSession();
  const baseline = vi.getTimerCount();

  await act(async () => {
    getLatest().startPractice();
  });
  expect(getLatest().practiceState.phase).toBe("replaying");
  expect(vi.getTimerCount()).toBeGreaterThan(baseline);
  clearSyncMessageTimer.mockClear();

  mounted = false;
  await act(async () => root.unmount());

  expect(vi.getTimerCount()).toBe(baseline);
  expect(atoms.get(practiceStateFamily(tabId)).phase).toBe("idle");
  expect(clearSyncMessageTimer).toHaveBeenCalled();
});

test("leaving the Practice panel ends an active session", async () => {
  const { atoms, tabId, getLatest, renderTab } = await mountSession();

  await act(async () => {
    getLatest().startPractice();
  });
  expect(getLatest().practiceState.phase).toBe("replaying");

  await renderTab(false);

  expect(atoms.get(practiceStateFamily(tabId)).phase).toBe("idle");
});

test("an explicit run queue does not auto-start when the deck is not writable", async () => {
  const session = await mountSession({
    syncedWithTreeAndScope: true,
    deckStatus: "write-pending",
  });
  const key = getBoardState(session.deck.positions[0].fen);
  await act(async () => {
    session.atoms.set(practiceRunRequestFamily(session.tabId), {
      runId: "run-blocked",
      segmentId: "seg-blocked",
      positionKeys: [key],
      deadline: Date.now() + 60_000,
    });
  });
  expect(session.getLatest().practiceState.phase).toBe("idle");
});

test("a timed-run segment starts a spaced anki session", async () => {
  const { atoms, tabId, deck, getLatest } = await mountSession({ syncedWithTreeAndScope: true });
  const key = getBoardState(deck.positions[0].fen);
  await act(async () => {
    atoms.set(practiceRunRequestFamily(tabId), {
      runId: "run-anki",
      segmentId: "seg-anki",
      positionKeys: [key],
      deadline: Date.now() + 60_000,
    });
  });
  expect(getLatest().sessionStats.mode).toBe("anki");
});

test("an explicit run queue starts only after the deck reports synced and ready", async () => {
  const first = await mountSession({ syncedWithTreeAndScope: false });
  const firstKey = getBoardState(first.deck.positions[0].fen);
  await act(async () => {
    first.atoms.set(practiceRunRequestFamily(first.tabId), {
      runId: "run-1",
      segmentId: "seg-1",
      positionKeys: [firstKey],
      deadline: Date.now() + 60_000,
    });
  });
  expect(first.getLatest().practiceState.phase).toBe("idle");

  mounted = false;
  await act(async () => root.unmount());
  root = createRoot(host);
  mounted = true;
  const second = await mountSession({ syncedWithTreeAndScope: true });
  const secondKey = getBoardState(second.deck.positions[0].fen);
  await act(async () => {
    second.atoms.set(practiceRunRequestFamily(second.tabId), {
      runId: "run-2",
      segmentId: "seg-2",
      positionKeys: [secondKey],
      deadline: Date.now() + 60_000,
    });
  });
  expect(second.getLatest().practiceState.phase).toBe("replaying");
});

test("an explicit queue whose every card fails to resolve reports queue exhausted once", async () => {
  const { atoms, tabId, getLatest } = await mountSession({ syncedWithTreeAndScope: true });
  await act(async () => {
    atoms.set(practiceRunRequestFamily(tabId), {
      runId: "run-empty",
      segmentId: "seg-empty",
      positionKeys: ["missing-a", "missing-b"],
      deadline: Date.now() + 60_000,
    });
  });
  expect(getLatest().practiceState.phase).toBe("idle");
  expect(atoms.get(practiceSessionEndAtom)).toMatchObject({
    runId: "run-empty",
    segmentId: "seg-empty",
    reason: "queue-exhausted",
  });
  await act(async () => {
    getLatest().endPracticeSession("stop");
  });
  expect(atoms.get(practiceSessionEndAtom)?.reason).toBe("queue-exhausted");
});

test("a deadline after the current card ends the session once the card completes", async () => {
  const { atoms, tabId, deck, getLatest } = await mountSession({ syncedWithTreeAndScope: true });
  const key = getBoardState(deck.positions[0].fen);
  await act(async () => {
    atoms.set(practiceRunRequestFamily(tabId), {
      runId: "run-deadline",
      segmentId: "seg-deadline",
      positionKeys: [key],
      deadline: Date.now() + 60_000,
    });
  });
  expect(getLatest().practiceState.phase).toBe("replaying");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(getLatest().practiceState.phase).toBe("waiting");
  await act(async () => {
    atoms.set(practiceRunRequestFamily(tabId), {
      runId: "run-deadline",
      segmentId: "seg-deadline",
      positionKeys: [key],
      deadline: Date.now() - 1,
    });
  });
  expect(getLatest().practiceState.phase).toBe("waiting");
  const controller = atoms.get(practiceMoveControllerFamily(tabId));
  expect(controller?.canMove).toBe(true);
  await act(async () => {
    controller?.submitMove(deck.positions[0].answer);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(atoms.get(practiceSessionEndAtom)).toMatchObject({
    runId: "run-deadline",
    segmentId: "seg-deadline",
    reason: "deadline",
  });
});

/** 3. Bc4 beside 3. Bb5 at the deep card's node: a second reply of the player's, no mark. */
function addBc4(tree: TreeStore) {
  tree.getState().goToMove([0, 0, 0, 0]);
  tree.getState().makeMove({ payload: "Bc4" });
}

/** addBc4, with a comment on each of the two replies. */
function addBc4WithComments(tree: TreeStore) {
  addBc4(tree);
  tree.getState().goToMove([0, 0, 0, 0, 0]);
  tree.getState().setComment("Bb5 idea");
  tree.getState().goToMove([0, 0, 0, 0, 1]);
  tree.getState().setComment("Bc4 idea");
}

test("a played second reply stays the answer, with its comment, when the rating changes the deck", async () => {
  const session = await mountSession({ extend: addBc4WithComments });
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  await act(async () =>
    session.atoms.get(practiceMoveControllerFamily(session.tabId))?.submitMove("Bc4"),
  );
  expect(session.getLatest().practiceState).toMatchObject({ phase: "correct", answer: "Bc4" });
  expect(session.getLatest().answerComment).toBe("Bc4 idea");

  // The rating writes a new deck; the session must not fall back to the card's answer.
  await session.replaceDeck(
    session.deck.positions.map((position) => ({
      ...position,
      card: { ...position.card, reps: 2, due: new Date(Date.now() + 86_400_000) },
    })),
  );
  expect(session.getLatest().practiceState).toMatchObject({ phase: "correct", answer: "Bc4" });
  expect(session.getLatest().answerComment).toBe("Bc4 idea");
  expect(session.tree.getState().position).toEqual([0, 0, 0, 0, 1]);

  // Once the reply is marked as a mistake, the answer is the card's own again.
  await act(async () => session.tree.getState().setAnnotation("?"));
  expect(session.getLatest().practiceState.answer).toBe("Bb5");
});

test("a Coach comment alone on the answer is shown and holds the session like the player's", async () => {
  const session = await mountSession({
    extend: (tree) => {
      addBc4(tree);
      const state = tree.getState();
      const root = structuredClone(state.root);
      root.children[0].children[0].children[0].children[0].children[1].coachComment =
        "The Coach's view.";
      state.setState({ ...state, root });
    },
  });
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  await act(async () =>
    session.atoms.get(practiceMoveControllerFamily(session.tabId))?.submitMove("Bc4"),
  );
  expect(session.getLatest().practiceState).toMatchObject({ phase: "correct", answer: "Bc4" });
  expect(session.getLatest().answerComment).toBe("");
  expect(session.getLatest().answerCoachComment).toBe("The Coach's view.");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(session.getLatest().practiceState.phase).toBe("correct");
});

test("a second reply does not advance once the answer is revealed", async () => {
  const session = await mountSession({ extend: addBc4 });
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  const controller = () => session.atoms.get(practiceMoveControllerFamily(session.tabId));
  await act(async () => controller()?.submitMove("Ba6"));
  expect(session.getLatest().practiceState.phase).toBe("retry");
  await act(async () => session.getLatest().showMove());
  expect(session.getLatest().practiceState.phase).toBe("revealed");
  await act(async () => controller()?.submitMove("Bc4"));
  expect(session.getLatest().practiceState.phase).toBe("revealed");
  expect(session.tree.getState().position).toEqual([0, 0, 0, 0]);
});

test("a second reply is rated like the answer and the session continues from it", async () => {
  const session = await mountSession({ extend: addBc4 });
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  const controller = session.atoms.get(practiceMoveControllerFamily(session.tabId));
  await act(async () => controller?.submitMove("Bc4"));

  expect(session.getLatest().unrated).toBeNull();
  expect(session.getLatest().practiceState).toMatchObject({ phase: "correct", answer: "Bc4" });
  expect(session.getLatest().sessionStats.correct).toBe(1);
  // The session stands on the move played, not on the card's answer.
  expect(session.tree.getState().position).toEqual([0, 0, 0, 0, 1]);
  expect(getNodeAtPath(session.tree.getState().root, [0, 0, 0, 0, 1]).san).toBe("Bc4");
  // Rated like the answer (automatic grading).
  expect(session.setDeck).toHaveBeenCalledWith(expect.objectContaining({ type: "rating" }));
});

test("the moves played to the card and the right answer sound; jumps back and a wrong move do not", async () => {
  const session = await mountSession({
    extend: (tree) => {
      tree.getState().goToMove([]);
      tree.getState().makeMoves({ payload: ["e4", "d5", "exd5", "Qxd5", "Nc3"] });
      tree.getState().setHeaders({ ...tree.getState().headers, start: [0] });
    },
    positions: (cards) =>
      cards
        .filter(({ answer }) => answer === "Nc3")
        .map((position) => ({
          ...position,
          card: { ...position.card, reps: 1, due: new Date(Date.now() - 1_000) },
        })),
  });
  // The first card replays from the practice start, 1. e4: the cursor first jumps back to it.
  session.tree.getState().goToMove([0, 0, 0]);
  const playSound = vi.spyOn(sound, "playSound").mockImplementation(() => undefined);

  await act(async () => session.getLatest().startPractice());
  expect(session.tree.getState().position).toEqual([0]);
  expect(playSound).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS);
  });
  expect(session.tree.getState().position).toEqual([0, 1]);
  // Leaving the line during the replay: the next step jumps back to 1. e4 and plays 1... d5 again.
  session.tree.getState().goToMove([0, 0]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  const quiet = [false, false];
  const capture = [true, false];
  // 1... d5, again 1... d5, 2. exd5 Qxd5
  expect(playSound.mock.calls).toEqual([quiet, quiet, capture, capture]);

  const controller = session.atoms.get(practiceMoveControllerFamily(session.tabId));
  await act(async () => controller?.submitMove("d4"));
  expect(session.getLatest().practiceState.phase).toBe("retry");
  expect(playSound).toHaveBeenCalledTimes(4);

  await act(async () => controller?.submitMove("Nc3"));
  expect(session.getLatest().practiceState.phase).toBe("correct");
  expect(playSound.mock.calls.slice(4)).toEqual([quiet]);

  await act(async () => session.getLatest().goBackToPosition());
  expect(session.tree.getState().position).toEqual([0, 1, 0, 0]);
  expect(playSound).toHaveBeenCalledTimes(5);
});

test("a reply marked as a mistake is refused and rated; while learning only the answer advances", async () => {
  const marked = await mountSession({
    extend: (tree) => {
      addBc4(tree);
      tree.getState().goToMove([0, 0, 0, 0, 1]);
      tree.getState().setAnnotation("?!");
    },
  });
  await act(async () => marked.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(marked.getLatest().practiceState.phase).toBe("waiting");
  await act(async () =>
    marked.atoms.get(practiceMoveControllerFamily(marked.tabId))?.submitMove("Bc4"),
  );
  expect(marked.getLatest().practiceState.phase).toBe("retry");
  expect(marked.getLatest().mistake).toBe(true);
  expect(marked.getLatest().unrated).toBeNull();
  expect(marked.getLatest().sessionStats.incorrect).toBe(1);
  expect(marked.tree.getState().position).toEqual([0, 0, 0, 0]);
  // Rated like a wrong move (automatic grading), and Show move clears the mistake line.
  expect(marked.setDeck).toHaveBeenCalledWith(expect.objectContaining({ type: "rating" }));
  await act(async () => marked.getLatest().showMove());
  expect(marked.getLatest().mistake).toBe(false);
  // Revealed: the mistake move does nothing, and no mistake line comes back.
  expect(marked.getLatest().practiceState.phase).toBe("revealed");
  await act(async () =>
    marked.atoms.get(practiceMoveControllerFamily(marked.tabId))?.submitMove("Bc4"),
  );
  expect(marked.getLatest().practiceState.phase).toBe("revealed");
  expect(marked.getLatest().mistake).toBe(false);
  mounted = false;
  await act(async () => root.unmount());
  root = createRoot(host);
  mounted = true;

  // A new card is learned first: only its answer advances, a second reply does not.
  const learning = await mountSession({
    extend: addBc4,
    positions: (cards) =>
      cards
        .filter(({ answer }) => answer === "Bb5")
        .map((position) => ({ ...position, card: createEmptyCard() })),
  });
  await act(async () => learning.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(learning.getLatest().practiceState.phase).toBe("learning");
  await act(async () =>
    learning.atoms.get(practiceMoveControllerFamily(learning.tabId))?.submitMove("Bc4"),
  );
  expect(learning.getLatest().practiceState.phase).toBe("learning");
  expect(learning.tree.getState().position).toEqual([0, 0, 0, 0]);
});

test("a move held only in another branch keeps the alternative hint and rates nothing", async () => {
  const session = await mountSession({
    extend: (tree) => {
      // 1. Nf3 Nc6 2. e4 e5 3. d4 reaches the card's position (after 2... Nc6) in another branch.
      tree.getState().goToMove([]);
      tree.getState().makeMoves({ payload: ["Nf3", "Nc6", "e4", "e5", "d4"] });
      // 3. Bc4?! at the card's own node: a move marked as a mistake.
      addBc4(tree);
      tree.getState().setAnnotation("?!");
    },
  });
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  const submit = (san: string) =>
    session.atoms.get(practiceMoveControllerFamily(session.tabId))?.submitMove(san);
  await act(async () => submit("d4"));
  expect(session.getLatest().unrated).toBe("alternative");
  expect(session.getLatest().mistake).toBe(false);
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  expect(session.getLatest().sessionStats).toMatchObject({ correct: 0, incorrect: 0 });
  // After the mistake line, the alternative hint replaces it.
  await act(async () => submit("Bc4"));
  expect(session.getLatest().practiceState.phase).toBe("retry");
  expect(session.getLatest().mistake).toBe(true);
  await act(async () => submit("d4"));
  expect(session.getLatest().unrated).toBe("alternative");
  expect(session.getLatest().mistake).toBe(false);
});

test("a first reply marked as a mistake is never taught: the card teaches the next reply", async () => {
  const session = await mountSession({
    extend: (tree) => {
      tree.getState().goToMove([0, 0, 0, 0, 0]);
      tree.getState().setAnnotation("?");
      tree.getState().setComment("Refuted");
      addBc4(tree);
      tree.getState().goToMove([0, 0, 0, 0, 1]);
      tree.getState().setComment("Plays Bc4");
    },
    positions: (cards) =>
      cards
        .filter(({ answer }) => answer === "Bc4")
        .map((position) => ({ ...position, card: createEmptyCard() })),
  });
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("learning");
  expect(session.getLatest().liveCard?.answer).toBe("Bc4");
  expect(session.getLatest().answerComment).toBe("Plays Bc4");
  const controller = () => session.atoms.get(practiceMoveControllerFamily(session.tabId));
  await act(async () => controller()?.submitMove("Bb5"));
  expect(session.getLatest().practiceState.phase).toBe("learning");
  expect(session.getLatest().mistake).toBe(false);
  expect(session.tree.getState().position).toEqual([0, 0, 0, 0]);
  await act(async () => controller()?.submitMove("Bc4"));
  expect(session.getLatest().practiceState.phase).not.toBe("learning");
  expect(session.tree.getState().position).toEqual([0, 0, 0, 0, 1]);
});

test("a part session offers only the part's cards and keeps the cursor inside the part", async () => {
  const due = (position: Position): Position => ({
    ...position,
    card: { ...position.card, reps: 1, due: new Date(Date.now() - 1_000) },
  });
  const session = await mountSession({
    extend: (tree) => {
      tree.getState().goToMove([]);
      tree.getState().makeMoves({ payload: ["d4", "d5", "c4"] });
    },
    positions: (cards) => cards.map(due),
  });
  const root = session.tree.getState().root;
  const part = partCardKeys(root, "white", [], [0]);
  expect(part.size).toBe(2);
  await act(async () => session.getLatest().startPractice(part));
  const queued = [
    session.getLatest().practiceState.positionKey,
    ...session.getLatest().sessionStats.remainingPositionKeys,
  ];
  expect(new Set(queued)).toEqual(part);
  expect(queued).not.toContain(getBoardState(root.children[1].children[0].fen));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  expect(session.tree.getState().position[0]).toBe(0);

  // The full action keeps the part too.
  await act(async () => session.getLatest().endPracticeSession());
  await act(async () => session.getLatest().startFullPractice(part));
  expect(
    new Set([
      session.getLatest().practiceState.positionKey,
      ...session.getLatest().sessionStats.remainingPositionKeys,
    ]),
  ).toEqual(part);
});

// ---- f-20261212-03: practice sessions stored for the Coach ----

/** Starts Practice and waits until the card is asked. */
async function startAndWait(session: Awaited<ReturnType<typeof mountSession>>) {
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("waiting");
}

function submit(session: Awaited<ReturnType<typeof mountSession>>, san: string) {
  return act(async () =>
    session.atoms.get(practiceMoveControllerFamily(session.tabId))?.submitMove(san),
  );
}

test.each([
  [false, "Ruy Lopez.pgn, chapter 1, due and new cards"],
  [true, "Ruy Lopez.pgn, chapter 1, due and new cards, one part"],
])(
  "a session over the tab's cards is stored as one part only when a part was focused (%s)",
  async (part, subject) => {
    const session = await mountSession();
    const cards = new Set(session.deck.positions.map((position) => getBoardState(position.fen)));
    await act(async () => session.getLatest().startPractice(cards, part));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
    });
    await submit(session, "Ba6");
    await act(async () => session.getLatest().endPracticeSession("stop"));
    expect(recording.append.mock.calls[0][0]).toMatchObject({ subject });
  },
);

test("a wrong answer, a retry and the shown solution are stored as one attempt from the card's position", async () => {
  const session = await mountSession();
  const card = session.deck.positions[0];
  await act(async () => session.getLatest().startPractice());
  while (session.getLatest().practiceState.phase === "replaying") {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS);
    });
  }
  const shownAt = Date.now();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500);
  });
  const responseMs = Date.now() - shownAt;
  expect(responseMs).toBeGreaterThanOrEqual(1500);
  await submit(session, "Ba6");
  expect(session.getLatest().practiceState.phase).toBe("retry");
  // The retry: a second wrong move, after which Practice shows the answer.
  await submit(session, "Bd3");
  expect(session.getLatest().practiceState.phase).toBe("revealed");
  await submit(session, "Bb5");
  expect(recording.append).not.toHaveBeenCalled();
  await act(async () => session.getLatest().endPracticeSession("stop"));

  expect(recording.append).toHaveBeenCalledTimes(1);
  const [start, attempt] = recording.append.mock.calls[0];
  expect(start).toEqual({
    id: expect.any(String),
    surface: "practice",
    subject: "Ruy Lopez.pgn, chapter 1, due and new cards",
  });
  expect(attempt).toMatchObject({
    exercise: `file-a#0#${getBoardState(card.fen)}`,
    fen: card.fen,
    result: "wrong",
    expected: "Bb5",
    moves: ["Ba6", "Bd3", "Bb5"],
    retries: 1,
    hint: false,
    solutionShown: true,
    responseMs,
  });
  // The stored position is the card's, not the board after the answer.
  expect(attempt.fen).not.toBe(session.tree.getState().currentNode().fen);
  expect(recording.end).toHaveBeenCalledWith(start.id);
  expect(session.atoms.get(practiceCompletedSummaryFamily(session.tabId))?.sessionId).toBe(
    start.id,
  );
});

test("a Black-to-move card is stored with its own position and side to move", async () => {
  const session = await mountSession({
    orientation: "black",
    positions: (cards) =>
      cards
        .filter(({ answer }) => answer === "Nc6")
        .map((card) => ({ ...card, card: { ...card.card, reps: 1, due: new Date(0) } })),
  });
  const card = session.deck.positions[0];
  expect(card.fen.split(" ")[1]).toBe("b");
  await startAndWait(session);
  await submit(session, "Nc6");
  await act(async () => session.getLatest().endPracticeSession("stop"));
  const attempt = recording.append.mock.calls[0][1];
  expect(attempt).toMatchObject({
    fen: card.fen,
    result: "right",
    expected: "Nc6",
    moves: ["Nc6"],
  });
});

/** A Black repertoire with 1. e4 e5 and 1. e4 c5, asked after 1. e4 by a run that names `answers`. */
async function mountDefenceRun(reps: number, answers?: string[]) {
  const session = await mountSession({
    syncedWithTreeAndScope: true,
    orientation: "black",
    extend: (tree) => {
      tree.getState().goToMove([0]);
      tree.getState().makeMove({ payload: "c5" });
    },
    positions: (cards) =>
      cards
        .filter(({ answer }) => answer === "e5")
        .map((card) => ({ ...card, card: { ...card.card, reps, due: new Date(0) } })),
  });
  const key = getBoardState(session.deck.positions[0].fen);
  await act(async () => {
    session.atoms.set(practiceRunRequestFamily(session.tabId), {
      runId: "run-defence",
      segmentId: "seg-1",
      positionKeys: [key],
      deadline: Date.now() + 60_000,
      ...(answers ? { answers: new Map([[key, answers]]) } : {}),
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  return session;
}

test("a preparation's run teaches the chosen defence, not the first one in the tree", async () => {
  const session = await mountDefenceRun(0, ["c5"]);
  expect(session.getLatest().practiceState.phase).toBe("learning");
  expect(session.getLatest().liveCard?.answer).toBe("c5");
  expect(session.atoms.get(practiceMoveControllerFamily(session.tabId))?.hintSan).toBe("c5");
  await submit(session, "e5");
  expect(session.getLatest().practiceState.phase).toBe("learning");
  await submit(session, "c5");
  expect(session.tree.getState().currentNode().san).toBe("c5");
});

test("in a preparation's run the defence not chosen is hinted, and Show move shows the chosen one", async () => {
  const session = await mountDefenceRun(1, ["c5"]);
  await submit(session, "e5");
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  expect(session.getLatest().unrated).toBe("alternative");
  expect(session.getLatest().sessionStats.incorrect).toBe(0);
  expect(session.setDeck).not.toHaveBeenCalled();
  await submit(session, "a6");
  expect(session.getLatest().practiceState.phase).toBe("retry");
  await act(async () => session.getLatest().showMove());
  expect(session.getLatest().practiceState).toMatchObject({ phase: "revealed", answer: "c5" });
  await submit(session, "c5");
  expect(session.tree.getState().currentNode().san).toBe("c5");
});

test("the whole session stays in the branch that holds the chosen reply", async () => {
  const session = await mountSession({
    syncedWithTreeAndScope: true,
    // 1. Nf3 Nc6 2. e4 e5 comes to the position of 3. Bb5, too, and goes on with 3. Bc4.
    extend: (tree) => {
      tree.getState().goToMove([]);
      tree.getState().makeMoves({ payload: ["Nf3", "Nc6", "e4", "e5", "Bc4"] });
    },
  });
  const key = getBoardState(session.deck.positions[0].fen);
  const start = (runId: string) =>
    act(async () => {
      session.atoms.set(practiceRunRequestFamily(session.tabId), {
        runId,
        segmentId: "seg-1",
        positionKeys: [key],
        deadline: Date.now() + 60_000,
        answers: new Map([[key, ["Bc4"]]]),
      });
    });
  const branch = [1, 0, 0, 0];
  await start("run-branch");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.tree.getState().position).toEqual(branch);
  await act(async () => session.tree.getState().goToMove([]));
  await act(async () => session.getLatest().goBackToPosition());
  expect(session.tree.getState().position).toEqual(branch);

  // A shown answer outlives a new deck and is what Space plays.
  await submit(session, "Ba6");
  await act(async () => session.getLatest().showMove());
  await session.replaceDeck([...session.deck.positions]);
  expect(session.getLatest().practiceState).toMatchObject({ phase: "revealed", answer: "Bc4" });
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }),
    );
  });
  expect(session.tree.getState().position).toEqual([...branch, 0]);
  await act(async () => session.getLatest().endPracticeSession("stop"));
  expect(recording.append.mock.calls[0][1]).toMatchObject({
    expected: "Bc4",
    moves: ["Ba6", "Bc4"],
  });
});

test("a run that names no replies teaches the first one and accepts every other", async () => {
  const fresh = await mountDefenceRun(0);
  expect(fresh.getLatest().liveCard?.answer).toBe("e5");
});

test("a run that names no replies counts the second defence as right", async () => {
  const session = await mountDefenceRun(1);
  await submit(session, "c5");
  expect(session.getLatest().unrated).toBeNull();
  expect(session.setDeck).toHaveBeenCalledTimes(1);
});

test("a timed run's segment writes to the run's session and ends nothing of it", async () => {
  const session = await mountSession({ syncedWithTreeAndScope: true });
  const key = getBoardState(session.deck.positions[0].fen);
  await act(async () => {
    session.atoms.set(practiceRunRequestFamily(session.tabId), {
      runId: "run-coach",
      segmentId: "seg-1",
      positionKeys: [key],
      deadline: Date.now() + 60_000,
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  await submit(session, "Bb5");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(session.atoms.get(practiceSessionEndAtom)?.reason).toBe("queue-exhausted");
  expect(recording.append).toHaveBeenCalledTimes(1);
  expect(recording.append.mock.calls[0][0]).toMatchObject({
    id: "run-coach",
    subject: "Timed run over the repertoire's chapters",
  });
  expect(recording.end).not.toHaveBeenCalled();
  expect(recording.auto).not.toHaveBeenCalled();
  expect(
    session.atoms.get(practiceCompletedSummaryFamily(session.tabId))?.sessionId ?? null,
  ).toBeNull();
});

test.each([
  ["stop", true],
  ["queue-exhausted", true],
  ["tab-left", false],
  ["identity-change", false],
  ["unwritable", false],
] as const)(
  "a session ending by %s asks for the Coach's feedback on its own: %s",
  async (reason, asked) => {
    const session = await mountSession();
    await startAndWait(session);
    await submit(session, "Bb5");
    if (reason === "stop") {
      await act(async () => session.getLatest().endPracticeSession("stop"));
    } else if (reason === "queue-exhausted") {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
    } else if (reason === "tab-left") {
      // The harness has no second tab to switch to; the hook reports this reason when one is chosen.
      await act(async () => session.getLatest().endPracticeSession("tab-left"));
    } else if (reason === "identity-change") {
      await session.renderTab(false);
    } else {
      await session.setDeckStatus("write-blocked");
    }
    // Read from the atom: leaving the panel unmounts the hook.
    expect(session.atoms.get(practiceStateFamily(session.tabId)).phase).toBe("idle");
    const sessionId = recording.append.mock.calls[0]?.[0].id;
    expect(sessionId).toEqual(expect.any(String));
    // Every way out ends the stored session; only a finite end asks the Coach.
    expect(recording.end).toHaveBeenCalledWith(sessionId);
    const askedFor = recording.auto.mock.calls.map(([atoms, tabId, id, board]) => [
      atoms === session.atoms,
      tabId,
      id,
      typeof board,
    ]);
    expect(askedFor).toEqual(asked ? [[true, session.tabId, sessionId, "function"]] : []);
  },
);

test("the Show move button after one wrong move is stored as the solution shown, without a retry", async () => {
  const session = await mountSession();
  await startAndWait(session);
  await submit(session, "Ba6");
  await act(async () => session.getLatest().showMove());
  expect(session.getLatest().practiceState.phase).toBe("revealed");
  await submit(session, "Bb5");
  await act(async () => session.getLatest().endPracticeSession("stop"));
  expect(recording.append.mock.calls[0][1]).toMatchObject({
    result: "wrong",
    moves: ["Ba6", "Bb5"],
    retries: 0,
    solutionShown: true,
  });
});

/** A deck of the due cards with these answers, among 3. Bb5 and, after 1. d4, 2. c4 and 3. Nc3. */
const dueCards = (...answers: string[]) => ({
  extend: (tree: TreeStore) => {
    tree.getState().goToMove([]);
    tree.getState().makeMoves({ payload: ["d4", "d5", "c4", "e6", "Nc3"] });
  },
  positions: (cards: Position[]) =>
    cards
      .filter(({ answer }) => answers.includes(answer))
      .map((card) => ({ ...card, card: { ...card.card, reps: 1, due: new Date(0) } })),
});

test("every card presentation is stored when it ends, not only the last one", async () => {
  const session = await mountSession(dueCards("Bb5", "c4"));
  await startAndWait(session);
  const first = session.getLatest().liveCard!.answer;
  await submit(session, first);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 40);
  });
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  const second = session.getLatest().liveCard!.answer;
  expect(second).not.toBe(first);
  // The first card was stored when the next one was presented.
  expect(recording.append).toHaveBeenCalledTimes(1);
  expect(recording.append.mock.calls[0][1]).toMatchObject({ result: "right", expected: first });
  await submit(session, second);
  await act(async () => session.getLatest().endPracticeSession("stop"));
  expect(recording.append.mock.calls.map(([, attempt]) => attempt.expected)).toEqual([
    first,
    second,
  ]);
  expect(new Set(recording.append.mock.calls.map(([start]) => start.id)).size).toBe(1);
});

// ---- f-20261229-22: a quiz left open overnight ----

/** Answers the card asked and lets the next one be asked, or the quiz end. */
async function answerCard(session: Awaited<ReturnType<typeof mountSession>>) {
  await submit(session, session.getLatest().liveCard!.answer);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 40);
  });
}

test("a quiz continued the next day is stored as another session, and the first one is ended once", async () => {
  vi.setSystemTime(new Date(2026, 9, 19, 21, 0));
  const session = await mountSession(dueCards("Bb5", "c4"));
  await startAndWait(session);
  await answerCard(session);
  vi.setSystemTime(new Date(2026, 9, 20, 18, 0));
  await answerCard(session);

  const [monday, tuesday] = recording.append.mock.calls.map(([start]) => start);
  expect(recording.append).toHaveBeenCalledTimes(2);
  expect(tuesday).toEqual({ ...monday, id: expect.any(String) });
  expect(tuesday.id).not.toBe(monday.id);
  expect(recording.end.mock.calls).toEqual([[monday.id], [tuesday.id]]);
  // Monday's session ends before Tuesday's card is stored.
  expect(recording.end.mock.invocationCallOrder[0]).toBeLessThan(
    recording.append.mock.invocationCallOrder[1],
  );
  expect(recording.pending.size).toBe(0);
  // The quiz itself went on: its figures cover both days, the feedback the last one.
  expect(session.getLatest().completedSummary).toMatchObject({
    correct: 2,
    sessionId: tuesday.id,
  });
  expect(recording.auto.mock.calls.map(([, , id]) => id)).toEqual([tuesday.id]);
});

test("the next day's session gets its open card when it is ended from elsewhere", async () => {
  vi.setSystemTime(new Date(2026, 9, 19, 21, 0));
  const session = await mountSession(dueCards("Bb5", "c4", "Nc3"));
  await startAndWait(session);
  await answerCard(session);
  vi.setSystemTime(new Date(2026, 9, 20, 18, 0));
  await answerCard(session);
  const tuesday = recording.append.mock.calls[1][0].id;
  expect([...recording.pending.keys()]).toEqual([tuesday]);
  await submit(session, session.getLatest().liveCard!.answer);
  recording.pending.get(tuesday)?.();
  expect(recording.append.mock.calls.map(([start]) => start.id).slice(1)).toEqual([
    tuesday,
    tuesday,
  ]);
});

test("an evening past midnight stays one stored session, each pause measured from the card before", async () => {
  vi.setSystemTime(new Date(2026, 9, 19, 23, 58));
  const session = await mountSession(dueCards("Bb5", "c4", "Nc3"));
  await startAndWait(session);
  await answerCard(session);
  vi.setSystemTime(new Date(2026, 9, 20, 0, 3));
  await answerCard(session);
  vi.setSystemTime(new Date(2026, 9, 20, 0, 10));
  await answerCard(session);
  const ids = recording.append.mock.calls.map(([start]) => start.id);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(1);
  expect(recording.end.mock.calls).toEqual([[ids[0]]]);
});

test("a card answered in the evening and left the next day stays with the evening", async () => {
  vi.setSystemTime(new Date(2026, 9, 19, 21, 0));
  const session = await mountSession(dueCards("Bb5", "c4"));
  session.atoms.set(practiceGradingAtom, "manual");
  await startAndWait(session);
  const answeredAt = Date.now();
  await submit(session, session.getLatest().liveCard!.answer);
  vi.setSystemTime(new Date(2026, 9, 20, 18, 0));
  // Rating the card is what leaves it.
  await act(async () => session.getLatest().handleQualityRating(3));
  expect(recording.append.mock.calls[0][1]).toMatchObject({ at: answeredAt });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 40);
  });
  await submit(session, session.getLatest().liveCard!.answer);
  await act(async () => session.getLatest().endPracticeSession("stop"));
  const [monday, tuesday] = recording.append.mock.calls.map(([start]) => start.id);
  expect(tuesday).not.toBe(monday);
  expect(recording.end.mock.calls).toEqual([[monday], [tuesday]]);
});

test("a new card that was only shown is stored at the time it was shown", async () => {
  vi.setSystemTime(new Date(2026, 9, 19, 21, 0));
  const session = await mountSession({
    positions: (cards) =>
      cards
        .filter(({ answer }) => answer === "Bb5")
        .map((card) => ({ ...card, card: createEmptyCard(new Date(0)) })),
  });
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("learning");
  const shownBy = Date.now();
  vi.setSystemTime(new Date(2026, 9, 20, 18, 0));
  await act(async () => session.getLatest().endPracticeSession("stop"));
  const { at, result } = recording.append.mock.calls[0][1];
  expect(result).toBe("introduced");
  expect(at).toBeGreaterThanOrEqual(new Date(2026, 9, 19, 21, 0).getTime());
  expect(at).toBeLessThanOrEqual(shownBy);
});

test("a shown answer is what the player did last in a card", async () => {
  vi.setSystemTime(new Date(2026, 9, 19, 21, 0));
  const session = await mountSession();
  await startAndWait(session);
  await submit(session, "Ba6");
  const shownAt = new Date(2026, 9, 20, 18, 0);
  vi.setSystemTime(shownAt);
  await act(async () => session.getLatest().showMove());
  vi.setSystemTime(new Date(2026, 9, 20, 18, 5));
  await act(async () => session.getLatest().endPracticeSession("stop"));
  expect(recording.append.mock.calls[0][1]).toMatchObject({ at: shownAt.getTime() });
});

test("a timed run keeps its session on another day", async () => {
  vi.setSystemTime(new Date(2026, 9, 19, 21, 0));
  const session = await mountSession({ ...dueCards("Bb5", "c4"), syncedWithTreeAndScope: true });
  await act(async () => {
    session.atoms.set(practiceRunRequestFamily(session.tabId), {
      runId: "run-night",
      segmentId: "seg-1",
      positionKeys: session.deck.positions.map(({ fen }) => getBoardState(fen)),
      deadline: new Date(2026, 9, 21).getTime(),
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  await answerCard(session);
  vi.setSystemTime(new Date(2026, 9, 20, 18, 0));
  await answerCard(session);
  expect(recording.append.mock.calls.map(([start]) => start.id)).toEqual([
    "run-night",
    "run-night",
  ]);
  expect(recording.end).not.toHaveBeenCalled();
});

test("a new card shown first is stored as introduced, and nothing is stored before it was shown", async () => {
  const unseen = (cards: Position[]) =>
    cards
      .filter(({ answer }) => answer === "Bb5")
      .map((card) => ({ ...card, card: createEmptyCard(new Date(0)) }));
  const early = await mountSession({ positions: unseen });
  await act(async () => early.getLatest().startPractice());
  // Stopped while the line is still being played into the card.
  await act(async () => early.getLatest().endPracticeSession("stop"));
  expect(recording.append).not.toHaveBeenCalled();

  mounted = false;
  await act(async () => root.unmount());
  root = createRoot(host);
  mounted = true;
  recording.append.mockClear();
  const session = await mountSession({ positions: unseen });
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("learning");
  await submit(session, "Bb5");
  await act(async () => session.getLatest().endPracticeSession("stop"));
  expect(recording.append.mock.calls[0][1]).toMatchObject({
    result: "introduced",
    expected: "Bb5",
    moves: ["Bb5"],
  });
});

test("starting again stores the open card and ends the open session before the new one", async () => {
  const session = await mountSession();
  await startAndWait(session);
  await submit(session, "Ba6");
  await act(async () => session.getLatest().startFullPractice());
  expect(recording.append).toHaveBeenCalledTimes(1);
  const firstId = recording.append.mock.calls[0][0].id;
  expect(recording.append.mock.calls[0][1]).toMatchObject({ moves: ["Ba6"], result: "wrong" });
  expect(recording.end).toHaveBeenCalledWith(firstId);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  await submit(session, "Bb5");
  await act(async () => session.getLatest().endPracticeSession("stop"));
  expect(recording.append.mock.calls[1][0].id).not.toBe(firstId);
});

test("a timed run ended from outside gets the segment's open card before its end", async () => {
  const session = await mountSession({ syncedWithTreeAndScope: true });
  const key = getBoardState(session.deck.positions[0].fen);
  await act(async () => {
    session.atoms.set(practiceRunRequestFamily(session.tabId), {
      runId: "run-left",
      segmentId: "seg-1",
      positionKeys: [key],
      deadline: Date.now() + 60_000,
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  await submit(session, "Ba6");
  // The run's end (leaving the tab) asks the session's owner before ending.
  recording.pending.get("run-left")?.();
  expect(recording.append).toHaveBeenCalledTimes(1);
  expect(recording.append.mock.calls[0]).toEqual([
    expect.objectContaining({ id: "run-left" }),
    expect.objectContaining({ moves: ["Ba6"], result: "wrong" }),
  ]);
  // The segment's own end later stores nothing twice.
  await act(async () => session.getLatest().endPracticeSession("tab-left"));
  expect(recording.append).toHaveBeenCalledTimes(1);
  expect(recording.pending.has("run-left")).toBe(false);
});

// ---- f-20261225-08: a timed run's figures, and summaries that outlive their session ----

const OLD_RUN_SUMMARY = {
  positions: 12,
  correct: 10,
  incorrect: 2,
  elapsedMs: 60_000,
  sessionId: "run-old",
};

async function startRunSegment(session: Awaited<ReturnType<typeof mountSession>>) {
  await act(async () => {
    session.atoms.set(practiceRunRequestFamily(session.tabId), {
      runId: "run-1",
      segmentId: "seg-1",
      positionKeys: [getBoardState(session.deck.positions[0].fen)],
      deadline: Date.now() + 60_000,
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
}

test.each([
  ["Bb5", 1, 0],
  ["Ba6", 0, 1],
] as const)(
  "a segment's answer %s is there for the run at once and stays after the session ended",
  async (san, correct, incorrect) => {
    const session = await mountSession({ syncedWithTreeAndScope: true });
    session.atoms.set(practiceRunSummaryFamily(session.tabId), OLD_RUN_SUMMARY);
    await startRunSegment(session);
    expect(session.atoms.get(practiceRunSummaryFamily(session.tabId))).toBeNull();
    expect(session.atoms.get(practiceSegmentProgressAtom)).toBeNull();
    await submit(session, san);
    const progress = { runId: "run-1", segmentId: "seg-1", correct, incorrect };
    expect(session.atoms.get(practiceSegmentProgressAtom)).toEqual(progress);
    await session.renderTab(false);
    expect(session.atoms.get(practiceSegmentProgressAtom)).toEqual(progress);
  },
);

test("an ordinary session clears an old run's summary and leaves no figures for a run", async () => {
  const session = await mountSession();
  session.atoms.set(practiceRunSummaryFamily(session.tabId), OLD_RUN_SUMMARY);
  await startAndWait(session);
  expect(session.atoms.get(practiceRunSummaryFamily(session.tabId))).toBeNull();
  await submit(session, "Bb5");
  expect(session.atoms.get(practiceSegmentProgressAtom)).toBeNull();
});

test("the summary belongs to its chapter, and so does the card in progress when the tab leaves it", async () => {
  const session = await mountSession();
  await startAndWait(session);
  await submit(session, "Bb5");
  await session.showChapter(1);
  expect(recording.append.mock.calls[0][1].exercise).toBe(
    `file-a#0#${getBoardState(session.deck.positions[0].fen)}`,
  );
  expect(session.getLatest().practiceState.phase).toBe("idle");
  expect(session.getLatest().completedSummary).toBeNull();
  await session.showChapter(0, "file-b");
  expect(session.getLatest().completedSummary).toBeNull();
  await session.showChapter(0);
  expect(session.getLatest().completedSummary).toMatchObject({ correct: 1, incorrect: 0 });
});

// ---- f-20261225-10: what a card hides comes back as the player had it ----

test.each([
  ["Stop", true],
  ["Stop", false],
  ["leaving the panel", true],
  ["a second start and Stop", true],
] as const)(
  "%s puts moves, comments and the evaluation bar back, the player's opposite of the defaults: %s",
  async (end, opposite) => {
    const session = await mountSession();
    const { atoms, tabId } = session;
    const view = () => ({
      invisible: atoms.get(invisibleFamily(tabId)),
      comments: atoms.get(showCommentsFamily(tabId)),
      evalBar: atoms.get(evalOpenFamily(tabId)),
    });
    atoms.set(invisibleFamily(tabId), opposite);
    atoms.set(showCommentsFamily(tabId), !opposite);
    atoms.set(evalOpenFamily(tabId), !opposite);
    const before = view();
    await startAndWait(session);
    expect(view()).toEqual({ invisible: true, comments: false, evalBar: false });
    if (end === "leaving the panel") {
      await session.renderTab(false);
    } else {
      if (end !== "Stop") {
        // The switches work inside a session; its end still restores what was there before it.
        await act(async () => atoms.set(evalOpenFamily(tabId), true));
        await startAndWait(session);
      }
      await act(async () => session.getLatest().endPracticeSession("stop"));
    }
    expect(view()).toEqual(before);
  },
);

test("a paused reply says so and rates nothing, and the card stays", async () => {
  const session = await mountSession({
    extend: (tree) => {
      addBc4(tree);
      tree.getState().setTrainingPaused([0, 0, 0, 0, 1], true);
    },
  });
  await act(async () => session.getLatest().startPractice());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PRACTICE_REPLAY_STEP_MS * 20);
  });
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  await act(async () =>
    session.atoms.get(practiceMoveControllerFamily(session.tabId))?.submitMove("Bc4"),
  );
  expect(session.getLatest().unrated).toBe("paused");
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  expect(session.getLatest().sessionStats).toMatchObject({ correct: 0, incorrect: 0 });
  expect(session.setDeck).not.toHaveBeenCalledWith(expect.objectContaining({ type: "rating" }));
});
