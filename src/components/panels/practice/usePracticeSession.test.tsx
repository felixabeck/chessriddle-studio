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
  practiceGradingAtom,
  practiceMoveControllerFamily,
  practiceNewPerSessionAtom,
  practiceRunRequestFamily,
  practiceSessionEndAtom,
  practiceStateFamily,
  tabsAtom,
} from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { defaultTree, getBoardState, getNodeAtPath } from "@/utils/treeReducer";
import type { Position } from "@/utils/practicePosition";
import { partCardKeys } from "@/utils/repertoireCounts";
import { PRACTICE_REPLAY_STEP_MS } from "./session";
import type { UseDeckSyncResult } from "./useDeckSync";
import { usePracticeSession } from "./usePracticeSession";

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
}) {
  const tree = createTreeStore(undefined, defaultTree());
  tree.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] });
  tree.getState().setHeaders({ ...tree.getState().headers, orientation: "white", start: [] });
  options?.extend?.(tree);
  tree.getState().goToMove([]);

  // Keep only the deeper card (after 1. e4 e5 2. Nf3 Nc6) so replay takes multiple timed steps.
  const allCards = buildFromTree(tree.getState().root, "white", []);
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
      deckIdentity: { file: "file-a", game: 0 },
      currentTabId: tabId,
      currentTabTreeKey: "tree-a",
      clearSyncMessageTimer,
      syncedWithTreeAndScope: options?.syncedWithTreeAndScope ?? false,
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
    /** A new deck snapshot, as a rating written by `setDeck` produces. */
    async replaceDeck(positions: Position[]) {
      deck = { ...deck, positions, revision: deck.revision + 1 };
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

  expect(session.getLatest().alternative).toBe(false);
  expect(session.getLatest().practiceState).toMatchObject({ phase: "correct", answer: "Bc4" });
  expect(session.getLatest().sessionStats.correct).toBe(1);
  // The session stands on the move played, not on the card's answer.
  expect(session.tree.getState().position).toEqual([0, 0, 0, 0, 1]);
  expect(getNodeAtPath(session.tree.getState().root, [0, 0, 0, 0, 1]).san).toBe("Bc4");
  // Rated like the answer (automatic grading).
  expect(session.setDeck).toHaveBeenCalledWith(expect.objectContaining({ type: "rating" }));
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
  expect(marked.getLatest().alternative).toBe(false);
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
  expect(session.getLatest().alternative).toBe(true);
  expect(session.getLatest().mistake).toBe(false);
  expect(session.getLatest().practiceState.phase).toBe("waiting");
  expect(session.getLatest().sessionStats).toMatchObject({ correct: 0, incorrect: 0 });
  // After the mistake line, the alternative hint replaces it.
  await act(async () => submit("Bc4"));
  expect(session.getLatest().practiceState.phase).toBe("retry");
  expect(session.getLatest().mistake).toBe(true);
  await act(async () => submit("d4"));
  expect(session.getLatest().alternative).toBe(true);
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
